import { syntaxTree } from "@codemirror/language";
import {
  Compartment,
  Facet,
  StateField,
  type Extension,
  type Range,
  type SelectionRange,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { resolveAssetUrl } from "../../../shared/ipc";
import { renderKatexHtml } from "../latexValidation";

export interface LivePreviewConfig {
  noteRelPath: string;
  vaultRootPath?: string | null;
  onNavigateWikilink?: (target: string) => void;
  resolveEmbedSrc?: (rawTarget: string, noteRelPath: string) => string;
  readSvgContent?: (
    resolvedSrc: string,
    rawTarget: string,
  ) => Promise<string | null>;
}

export interface LivePreviewConfigRef {
  current: LivePreviewConfig;
}

const DEFAULT_CONFIG_REF: LivePreviewConfigRef = {
  current: { noteRelPath: "" },
};

export const livePreviewConfigFacet = Facet.define<
  LivePreviewConfigRef,
  LivePreviewConfigRef
>({
  combine: (values) => values[values.length - 1] ?? DEFAULT_CONFIG_REF,
});

export const livePreviewConfigCompartment = new Compartment();

interface OccupiedRange {
  from: number;
  to: number;
}

function isRangeActive(
  selectionRanges: readonly SelectionRange[],
  from: number,
  to: number,
): boolean {
  return selectionRanges.some((r) => r.from <= to && r.to >= from);
}

function overlapsAny(
  ranges: readonly OccupiedRange[],
  from: number,
  to: number,
): boolean {
  return ranges.some((r) => r.from < to && r.to > from);
}

function focusRangeInEditor(view: EditorView, pos: number): void {
  const clamped = Math.max(0, Math.min(view.state.doc.length, pos));
  view.dispatch({
    selection: { anchor: clamped },
  });
  view.focus();
}

/**
 * Resolves a Markdown/Obsidian embed target relative to `noteRelPath`'s parent
 * directory inside `vaultRootPath`, blocking `..` traversal outside vault root.
 */
export function resolveVaultAssetPath(
  rawTarget: string,
  noteRelPath: string,
  vaultRootPath?: string | null,
): string | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return null;
  }
  const withoutPipe = /^data:/i.test(trimmed)
    ? trimmed
    : (trimmed.split("|")[0]?.trim() ?? "");
  if (!withoutPipe) {
    return null;
  }
  const withoutHash = withoutPipe.split("#")[0]?.trim() ?? "";
  if (!withoutHash) {
    return null;
  }

  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    decoded = withoutHash;
  }

  const lower = decoded.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:")) {
    return null;
  }
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:") ||
    lower.startsWith("asset:") ||
    lower.startsWith("blob:")
  ) {
    return decoded;
  }

  const normTarget = decoded.replace(/\\/g, "/");
  const normNote = noteRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const noteDir = normNote.includes("/")
    ? normNote.slice(0, normNote.lastIndexOf("/"))
    : "";

  const baseSegments = noteDir ? noteDir.split("/").filter(Boolean) : [];
  const targetSegments = normTarget.split("/").filter(Boolean);

  // Absolute-looking vault path starting with "/" starts at vault root
  const resolvedSegments = normTarget.startsWith("/") ? [] : [...baseSegments];

  for (const seg of targetSegments) {
    if (seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (resolvedSegments.length === 0) {
        // Traversal outside vault root is blocked.
        return null;
      }
      resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(seg);
  }

  if (resolvedSegments.length === 0) {
    return null;
  }

  const relInVault = resolvedSegments.join("/");
  if (vaultRootPath && vaultRootPath.trim()) {
    const cleanRoot = vaultRootPath.replace(/\\/g, "/").replace(/\/+$/, "");
    return resolveAssetUrl(`${cleanRoot}/${relInVault}`);
  }
  return resolveAssetUrl(relInVault);
}

const FORBIDDEN_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "style",
  "animate",
  "set",
  "animatetransform",
  "animatemotion",
  "handler",
  "listener",
  "base",
  "meta",
  "link",
  "audio",
  "video",
]);

const URI_ATTR_NAMES = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
]);

function decodeDefensiveEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

function isSafeSvgUri(rawValue: string): boolean {
  let candidate = rawValue;
  for (let pass = 0; pass < 2; pass += 1) {
    candidate = decodeDefensiveEntities(candidate);
    try {
      candidate = decodeURIComponent(candidate);
    } catch {
      // Keep partially decoded value if percent-encoding is malformed
    }
  }

  let compact = "";
  for (let i = 0; i < candidate.length; i += 1) {
    const code = candidate.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      continue;
    }
    compact += candidate[i];
  }
  const lower = compact.toLowerCase();

  if (!lower || lower.startsWith("#")) {
    return true;
  }
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:")
  ) {
    return false;
  }

  // Allow safe http/https URLs or relative paths without a scheme.
  // Any other scheme (e.g. file:, filesystem:, about:, custom:) is rejected.
  const schemeMatch = lower.match(/^([a-z][a-z0-9+.-]*):/);
  if (schemeMatch) {
    const scheme = schemeMatch[1];
    return scheme === "http" || scheme === "https";
  }

  return true;
}

function stripUnsafeSvgChildNodes(root: Element): void {
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const child of Array.from(current.childNodes)) {
      if (
        child.nodeType === 4 || // CDATA_SECTION_NODE
        child.nodeType === 7 || // PROCESSING_INSTRUCTION_NODE
        child.nodeType === 8 // COMMENT_NODE
      ) {
        current.removeChild(child);
      } else if (child.nodeType === 1) {
        stack.push(child);
      }
    }
  }
}

/**
 * Strips potentially unsafe elements and event handlers from inline SVG markup.
 * Returns `null` on malformed XML or missing `<svg>` root so callers fall back
 * safely to `<img>`.
 */
export function sanitizeSvgMarkup(rawSvg: string): string | null {
  const trimmed = rawSvg.trim();
  if (!/<svg[\s>/]/i.test(trimmed) || typeof DOMParser === "undefined") {
    return null;
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(trimmed, "image/svg+xml");
    const svgEl = doc.documentElement;
    if (!svgEl) {
      return null;
    }

    const rootTag = (svgEl.localName || svgEl.tagName || "").toLowerCase();
    if (rootTag !== "svg") {
      return null;
    }
    if (
      svgEl.namespaceURI !== null &&
      svgEl.namespaceURI !== "http://www.w3.org/2000/svg"
    ) {
      return null;
    }

    const allDocElements = Array.from(doc.getElementsByTagName("*"));
    if (
      doc.getElementsByTagName("parsererror").length > 0 ||
      allDocElements.some(
        (el) => (el.localName || el.tagName || "").toLowerCase() === "parsererror",
      )
    ) {
      return null;
    }

    // Remove forbidden tags and non-SVG namespace elements case-insensitively
    for (const el of Array.from(svgEl.getElementsByTagName("*"))) {
      if (!el.isConnected && !el.parentNode) {
        continue;
      }
      const tag = (el.localName || el.tagName || "").toLowerCase();
      const ns = el.namespaceURI;
      if (
        FORBIDDEN_SVG_TAGS.has(tag) ||
        (ns !== null && ns !== "http://www.w3.org/2000/svg")
      ) {
        el.parentNode?.removeChild(el);
      }
    }

    // Remove comments, CDATA sections, and processing instructions
    stripUnsafeSvgChildNodes(svgEl);

    // Sanitize attributes on root <svg> and all surviving descendants
    const survivingElements = [svgEl, ...Array.from(svgEl.getElementsByTagName("*"))];
    for (const el of survivingElements) {
      for (const attr of Array.from(el.attributes)) {
        const attrName = attr.name.trim().toLowerCase();
        const attrLocal = (attr.localName || attr.name).trim().toLowerCase();
        if (attrName.startsWith("on") || attrName === "srcdoc") {
          el.removeAttribute(attr.name);
          continue;
        }
        if (URI_ATTR_NAMES.has(attrName) || attrLocal === "href") {
          if (!isSafeSvgUri(attr.value)) {
            el.removeAttribute(attr.name);
          }
          continue;
        }
        if (attrName === "style") {
          const compactStyle = attr.value
            .replace(/[\s\u0000-\u001f]+/g, "")
            .toLowerCase();
          if (
            compactStyle.includes("javascript:") ||
            compactStyle.includes("vbscript:") ||
            compactStyle.includes("expression(") ||
            compactStyle.includes("data:")
          ) {
            el.removeAttribute(attr.name);
          }
        }
      }
    }

    if (typeof svgEl.outerHTML === "string") {
      return svgEl.outerHTML;
    }
    if (typeof XMLSerializer !== "undefined") {
      return new XMLSerializer().serializeToString(svgEl);
    }
    return null;
  } catch {
    return null;
  }
}

function decodeSvgDataUrl(dataUrl: string): string | null {
  const match = dataUrl.match(/^data:image\/svg\+xml(?:;charset=[^;,]+)?(;base64)?,(.*)$/i);
  if (!match) {
    return null;
  }
  const isBase64 = Boolean(match[1]);
  const payload = match[2] ?? "";
  try {
    if (isBase64) {
      return typeof atob === "function" ? atob(payload) : null;
    }
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly from: number,
    readonly to: number,
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.displayMode === this.displayMode &&
      other.from === this.from &&
      other.to === this.to
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement(this.displayMode ? "div" : "span");
    wrapper.className = this.displayMode
      ? "inkmd-math-block"
      : "inkmd-math-inline";
    wrapper.setAttribute("data-latex", this.tex);
    wrapper.setAttribute("role", "button");
    wrapper.setAttribute("tabindex", "-1");
    wrapper.setAttribute(
      "aria-label",
      `Editar fórmula LaTeX: ${this.tex.slice(0, 60)}`,
    );

    const { html, hasError, error } = renderKatexHtml(this.tex, this.displayMode);
    if (hasError) {
      wrapper.classList.add("inkmd-math-error");
      const errorMsg = error ?? "Erro de sintaxe LaTeX.";
      wrapper.title = errorMsg;
      wrapper.setAttribute(
        "aria-label",
        `Erro de sintaxe LaTeX (${errorMsg}): ${this.tex.slice(0, 60)}`,
      );
    }
    wrapper.innerHTML = html;

    wrapper.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetOffset = this.displayMode ? this.from + 2 : this.from + 1;
      focusRangeInEditor(view, Math.min(this.to, targetOffset));
    });

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class WikilinkWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly label: string,
    readonly onNavigate?: (target: string) => void,
  ) {
    super();
  }

  eq(other: WikilinkWidget): boolean {
    return other.target === this.target && other.label === this.label;
  }

  toDOM(): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "inkmd-wikilink-pill";
    btn.textContent = this.label;
    btn.setAttribute("data-wikilink-target", this.target);
    btn.title = `Abrir nota: ${this.target}`;

    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onNavigate?.(this.target);
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class EmbedWidget extends WidgetType {
  constructor(
    readonly rawTarget: string,
    readonly resolvedSrc: string | null,
    readonly alt: string,
    readonly widthPx: number | null,
    readonly from: number,
    readonly to: number,
    readonly readSvgContent?: (
      resolvedSrc: string,
      rawTarget: string,
    ) => Promise<string | null>,
  ) {
    super();
  }

  eq(other: EmbedWidget): boolean {
    return (
      other.rawTarget === this.rawTarget &&
      other.resolvedSrc === this.resolvedSrc &&
      other.alt === this.alt &&
      other.widthPx === this.widthPx &&
      other.from === this.from &&
      other.to === this.to
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const container = document.createElement("div");
    container.className = "inkmd-embed-container";
    container.setAttribute("data-embed-target", this.rawTarget);

    container.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      focusRangeInEditor(view, Math.min(this.to, this.from + 3));
    });

    if (!this.resolvedSrc) {
      const badge = document.createElement("span");
      badge.className = "inkmd-embed-error";
      badge.textContent = `Caminho inválido: ${this.rawTarget}`;
      container.appendChild(badge);
      return container;
    }

    const img = document.createElement("img");
    img.className = "inkmd-embed-img";
    img.src = this.resolvedSrc;
    img.alt = this.alt || this.rawTarget;
    if (this.widthPx && this.widthPx > 0) {
      img.style.maxWidth = `${this.widthPx}px`;
    }
    container.appendChild(img);

    const isSvgTarget =
      /\.svg($|[?#])/i.test(this.rawTarget) ||
      this.resolvedSrc.toLowerCase().startsWith("data:image/svg+xml");

    if (isSvgTarget) {
      void this.tryUpgradeToInlineSvg(container, img, this.resolvedSrc);
    }

    return container;
  }

  private async tryUpgradeToInlineSvg(
    container: HTMLElement,
    fallbackImg: HTMLImageElement,
    src: string,
  ): Promise<void> {
    let rawSvg: string | null = null;
    try {
      if (this.readSvgContent) {
        rawSvg = await this.readSvgContent(src, this.rawTarget);
      } else if (src.toLowerCase().startsWith("data:image/svg+xml")) {
        rawSvg = decodeSvgDataUrl(src);
      } else if (typeof fetch === "function") {
        const res = await fetch(src);
        if (res.ok) {
          rawSvg = await res.text();
        }
      }
    } catch {
      rawSvg = null;
    }

    if (!rawSvg || !container.isConnected) {
      return;
    }

    const sanitized = sanitizeSvgMarkup(rawSvg);
    if (!sanitized) {
      return;
    }

    const svgHolder = document.createElement("div");
    svgHolder.className = "inkmd-embed-svg";
    svgHolder.style.color = "var(--ink-neutral)";
    if (this.widthPx && this.widthPx > 0) {
      svgHolder.style.maxWidth = `${this.widthPx}px`;
    }
    svgHolder.innerHTML = sanitized;

    if (fallbackImg.parentElement === container) {
      container.replaceChild(svgHolder, fallbackImg);
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function collectCodeRanges(
  docText: string,
  state: EditorView["state"],
): { fencedLineRanges: OccupiedRange[]; inlineCodeRanges: OccupiedRange[] } {
  const fencedLineRanges: OccupiedRange[] = [];
  const inlineCodeRanges: OccupiedRange[] = [];
  const doc = state.doc;

  let inFence = false;
  let fenceMarker = "";
  let fenceStart = 0;

  for (let lineNo = 1; lineNo <= doc.lines; lineNo += 1) {
    const line = doc.line(lineNo);
    const trimmed = line.text.trimStart();
    const fenceMatch = trimmed.match(/^(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
        fenceStart = line.from;
      } else if (marker === fenceMarker) {
        fencedLineRanges.push({ from: fenceStart, to: line.to });
        inFence = false;
        fenceMarker = "";
      }
    }
  }
  if (inFence) {
    fencedLineRanges.push({ from: fenceStart, to: doc.length });
  }

  // Inline code spans via regex outside fenced blocks
  const inlineCodeRegex = /`+([^`\n]+?)`+/g;
  let match: RegExpExecArray | null;
  while ((match = inlineCodeRegex.exec(docText)) !== null) {
    const from = match.index;
    const to = from + match[0].length;
    if (!overlapsAny(fencedLineRanges, from, to)) {
      inlineCodeRanges.push({ from, to });
    }
  }

  return { fencedLineRanges, inlineCodeRanges };
}

function buildLivePreviewDecorations(state: EditorView["state"]): DecorationSet {
  const configRef = state.facet(livePreviewConfigFacet);
  const config = configRef.current;
  const selectionRanges = state.selection.ranges;
  const doc = state.doc;
  const docText = doc.toString();

  const decorations: Range<Decoration>[] = [];
  const replacedRanges: OccupiedRange[] = [];

  const { fencedLineRanges, inlineCodeRanges } = collectCodeRanges(
    docText,
    state,
  );
  const excludedForInline: OccupiedRange[] = [
    ...fencedLineRanges,
    ...inlineCodeRanges,
  ];

  // 1. Block Math ($$...$$) — multi-line and single-line
  let blockStartLine: number | null = null;
  for (let lineNo = 1; lineNo <= doc.lines; lineNo += 1) {
    const line = doc.line(lineNo);
    if (overlapsAny(fencedLineRanges, line.from, line.to)) {
      continue;
    }

    const trimmed = line.text.trim();
    if (blockStartLine === null) {
      // Single-line $$ ... $$ on a standalone line (do not span across multiple $$...$$ blocks)
      const standaloneSingle = trimmed.match(/^\$\$((?:(?!\$\$).)+)\$\$$/);
      if (standaloneSingle) {
        const tex = standaloneSingle[1].trim();
        const from = line.from;
        const to = line.to;
        excludedForInline.push({ from, to });
        if (!isRangeActive(selectionRanges, from, to)) {
          replacedRanges.push({ from, to });
          decorations.push(
            Decoration.replace({
              widget: new MathWidget(tex, true, from, to),
              block: true,
            }).range(from, to),
          );
        }
        continue;
      }

      if (trimmed === "$$" || (trimmed.startsWith("$$") && !trimmed.slice(2).includes("$$"))) {
        blockStartLine = lineNo;
      } else {
        // Inline $$...$$ embedded on a line with surrounding text
        const inlineBlockRegex = /(?<!\\)\$\$([^\n]+?)(?<!\\)\$\$/g;
        let m: RegExpExecArray | null;
        while ((m = inlineBlockRegex.exec(line.text)) !== null) {
          const from = line.from + m.index;
          const to = from + m[0].length;
          if (overlapsAny(excludedForInline, from, to)) {
            continue;
          }
          excludedForInline.push({ from, to });
          if (!isRangeActive(selectionRanges, from, to)) {
            replacedRanges.push({ from, to });
            decorations.push(
              Decoration.replace({
                widget: new MathWidget(m[1].trim(), true, from, to),
                block: false,
              }).range(from, to),
            );
          }
        }
      }
    } else if (trimmed === "$$" || trimmed.endsWith("$$")) {
      const startLine = doc.line(blockStartLine);
      const from = startLine.from;
      const to = line.to;
      const rawBlock = docText.slice(from, to).trim();
      const tex = rawBlock
        .replace(/^\$\$/, "")
        .replace(/\$\$$/, "")
        .trim();

      excludedForInline.push({ from, to });
      if (!isRangeActive(selectionRanges, from, to)) {
        replacedRanges.push({ from, to });
        decorations.push(
          Decoration.replace({
            widget: new MathWidget(tex, true, from, to),
            block: true,
          }).range(from, to),
        );
      }
      blockStartLine = null;
    }
  }

  // 2. Embeds: ![[assets/file.svg]] / ![[assets/file.svg|300]] and ![alt](assets/file.svg)
  const wikiEmbedRegex = /!\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = wikiEmbedRegex.exec(docText)) !== null) {
    const from = match.index;
    const to = from + match[0].length;
    if (overlapsAny(excludedForInline, from, to)) {
      continue;
    }
    excludedForInline.push({ from, to });
    if (isRangeActive(selectionRanges, from, to)) {
      continue;
    }

    const rawTarget = match[1].trim();
    const pipeArg = match[2]?.trim() ?? "";
    const widthPx = /^\d+$/.test(pipeArg) ? Number(pipeArg) : null;
    const alt = widthPx === null && pipeArg ? pipeArg : rawTarget;
    const resolvedSrc = config.resolveEmbedSrc
      ? config.resolveEmbedSrc(rawTarget, config.noteRelPath)
      : resolveVaultAssetPath(
          rawTarget,
          config.noteRelPath,
          config.vaultRootPath,
        );

    replacedRanges.push({ from, to });
    decorations.push(
      Decoration.replace({
        widget: new EmbedWidget(
          rawTarget,
          resolvedSrc,
          alt,
          widthPx,
          from,
          to,
          config.readSvgContent,
        ),
      }).range(from, to),
    );
  }

  const mdImageRegex = /!\[([^\]\n]*)\]\(([^)\n]+)\)/g;
  while ((match = mdImageRegex.exec(docText)) !== null) {
    const from = match.index;
    const to = from + match[0].length;
    if (overlapsAny(excludedForInline, from, to)) {
      continue;
    }
    excludedForInline.push({ from, to });
    if (isRangeActive(selectionRanges, from, to)) {
      continue;
    }

    const alt = match[1] ?? "";
    const rawTarget = match[2].trim();
    const resolvedSrc = config.resolveEmbedSrc
      ? config.resolveEmbedSrc(rawTarget, config.noteRelPath)
      : resolveVaultAssetPath(
          rawTarget,
          config.noteRelPath,
          config.vaultRootPath,
        );

    replacedRanges.push({ from, to });
    decorations.push(
      Decoration.replace({
        widget: new EmbedWidget(
          rawTarget,
          resolvedSrc,
          alt || rawTarget,
          null,
          from,
          to,
          config.readSvgContent,
        ),
      }).range(from, to),
    );
  }

  // 3. Wikilinks: [[Nota]] and [[Nota|Apelido]]
  const wikilinkRegex = /\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/g;
  while ((match = wikilinkRegex.exec(docText)) !== null) {
    const from = match.index;
    const to = from + match[0].length;
    if (from > 0 && docText[from - 1] === "!") {
      continue;
    }
    if (overlapsAny(excludedForInline, from, to)) {
      continue;
    }
    excludedForInline.push({ from, to });
    if (isRangeActive(selectionRanges, from, to)) {
      continue;
    }

    const target = match[1].trim();
    const label = (match[2] ?? match[1]).trim();
    replacedRanges.push({ from, to });
    decorations.push(
      Decoration.replace({
        widget: new WikilinkWidget(target, label, config.onNavigateWikilink),
      }).range(from, to),
    );
  }

  // 4. Inline Math: $...$ (single line, ignore escaped \$ and $$ and currency "$5 e $10")
  for (let lineNo = 1; lineNo <= doc.lines; lineNo += 1) {
    const line = doc.line(lineNo);
    const text = line.text;
    let i = 0;
    while (i < text.length) {
      if (text[i] === "\\" && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (text[i] !== "$") {
        i += 1;
        continue;
      }
      if (overlapsAny(excludedForInline, line.from + i, line.from + i + 1)) {
        i += 1;
        continue;
      }
      if (text[i + 1] === "$") {
        i += 2;
        continue;
      }
      // Opening $ cannot be followed by whitespace
      if (i + 1 >= text.length || /\s/.test(text[i + 1])) {
        i += 1;
        continue;
      }

      // Find closing $
      let closeIdx = -1;
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\" && j + 1 < text.length) {
          j += 2;
          continue;
        }
        if (text[j] === "$") {
          if (overlapsAny(excludedForInline, line.from + j, line.from + j + 1)) {
            j += 1;
            continue;
          }
          if (text[j + 1] === "$") {
            j += 2;
            continue;
          }
          // Closing $ cannot be preceded by whitespace
          if (!/\s/.test(text[j - 1])) {
            closeIdx = j;
          }
          break;
        }
        j += 1;
      }

      if (closeIdx === -1) {
        i += 1;
        continue;
      }

      const from = line.from + i;
      const to = line.from + closeIdx + 1;
      const tex = text.slice(i + 1, closeIdx);
      i = closeIdx + 1;

      if (!tex || overlapsAny(excludedForInline, from, to)) {
        continue;
      }
      excludedForInline.push({ from, to });

      if (!isRangeActive(selectionRanges, from, to)) {
        replacedRanges.push({ from, to });
        decorations.push(
          Decoration.replace({
            widget: new MathWidget(tex, false, from, to),
          }).range(from, to),
        );
      }
    }
  }

  // 5. Markdown Typography & Syntax Hiding via Lezer syntaxTree
  syntaxTree(state).iterate({
    enter(node) {
      const { from, to, name } = node;

      if (
        name === "ATXHeading1" ||
        name === "ATXHeading2" ||
        name === "ATXHeading3" ||
        name === "ATXHeading4"
      ) {
        const level = name.slice(-1);
        const line = doc.lineAt(from);
        decorations.push(
          Decoration.line({ class: `cm-md-h${level}` }).range(line.from),
        );
        return;
      }

      if (name === "HeaderMark") {
        const line = doc.lineAt(from);
        if (
          !isRangeActive(selectionRanges, line.from, line.to) &&
          !overlapsAny(excludedForInline, from, Math.min(line.to, to + 1)) &&
          !overlapsAny(replacedRanges, from, Math.min(line.to, to + 1))
        ) {
          const hideTo =
            docText[to] === " " ? Math.min(line.to, to + 1) : to;
          decorations.push(Decoration.replace({}).range(from, hideTo));
        }
        return;
      }

      if (name === "StrongEmphasis") {
        if (!overlapsAny(excludedForInline, from, to)) {
          decorations.push(
            Decoration.mark({ class: "cm-md-bold" }).range(from, to),
          );
        }
        return;
      }

      if (name === "Emphasis") {
        if (!overlapsAny(excludedForInline, from, to)) {
          decorations.push(
            Decoration.mark({ class: "cm-md-italic" }).range(from, to),
          );
        }
        return;
      }

      if (name === "EmphasisMark") {
        const parent = node.node.parent;
        const pFrom = parent ? parent.from : from;
        const pTo = parent ? parent.to : to;
        if (
          !isRangeActive(selectionRanges, pFrom, pTo) &&
          !overlapsAny(excludedForInline, from, to) &&
          !overlapsAny(replacedRanges, from, to)
        ) {
          decorations.push(Decoration.replace({}).range(from, to));
        }
        return;
      }

      if (name === "InlineCode") {
        decorations.push(
          Decoration.mark({ class: "cm-md-inline-code" }).range(from, to),
        );
        return;
      }

      if (name === "CodeMark") {
        const parent = node.node.parent;
        if (parent?.name === "InlineCode") {
          if (
            !isRangeActive(selectionRanges, parent.from, parent.to) &&
            !overlapsAny(replacedRanges, from, to)
          ) {
            decorations.push(Decoration.replace({}).range(from, to));
          }
        }
        return;
      }

      if (name === "Blockquote") {
        const startLine = doc.lineAt(from).number;
        const endLine = doc.lineAt(to).number;
        for (let ln = startLine; ln <= endLine; ln += 1) {
          const line = doc.line(ln);
          decorations.push(
            Decoration.line({ class: "cm-md-blockquote-line" }).range(
              line.from,
            ),
          );
        }
        return;
      }

      if (name === "ListItem") {
        const line = doc.lineAt(from);
        decorations.push(
          Decoration.line({ class: "cm-md-list-line" }).range(line.from),
        );
        return;
      }

      if (name === "FencedCode") {
        const startLine = doc.lineAt(from).number;
        const endLine = doc.lineAt(to).number;
        for (let ln = startLine; ln <= endLine; ln += 1) {
          const line = doc.line(ln);
          decorations.push(
            Decoration.line({ class: "cm-md-code-block-line" }).range(
              line.from,
            ),
          );
        }
      }
    },
  });

  return Decoration.set(decorations, true);
}

export const livePreviewField = StateField.define<DecorationSet>({
  create(state) {
    return buildLivePreviewDecorations(state);
  },
  update(decorations, tr) {
    if (tr.docChanged || tr.selection || tr.reconfigured) {
      return buildLivePreviewDecorations(tr.state);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function createLivePreviewExtensions(
  configRef: LivePreviewConfigRef,
): Extension {
  return [
    livePreviewConfigCompartment.of(livePreviewConfigFacet.of(configRef)),
    livePreviewField,
  ];
}
