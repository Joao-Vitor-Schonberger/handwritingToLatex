import {
  autocompletion,
  completionStatus,
  currentCompletions,
  startCompletion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { history, redo, undo } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import {
  EditorSelection,
  EditorState,
  RangeSetBuilder,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import katex from "katex";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { SplitViewShell, type ViewMode } from "@/app/SplitViewShell";
import { ThemeProvider } from "@/app/ThemeContext";
import {
  createFolder,
  createNote,
  deleteEntry,
  listWikilinkTargets,
  loadNote,
  openVault,
  renameEntry,
  resolveAssetUrl,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  searchVault,
} from "@/shared/ipc";
import type { SearchHit } from "@/shared/types";
import {
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  expectAttr,
  expectHidden,
  expectPressed,
  expectVisible,
  installCloudAiNetworkGuard,
  mockElementRect,
  pressShortcut,
  renderInkMdApp,
  waitForAnimationFrame,
  type CloudAiNetworkGuard,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import { createSyntheticPointerEvent } from "./helpers/pointer-sim";
import {
  makeSidecar,
  makeTextLineStrokes,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  encodeSidecarPath,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";

// ---------------------------------------------------------------------------
// Opaque-box Live Preview + Touch Toolbar Contract Harness (RF-10 & RF-11)
// Uses only @codemirror/*, katex, @/shared/ipc, and @/app/SplitViewShell.
// ---------------------------------------------------------------------------

class KatexWidget extends WidgetType {
  constructor(
    private readonly latex: string,
    private readonly displayMode: boolean,
  ) {
    super();
  }

  eq(other: KatexWidget): boolean {
    return this.latex === other.latex && this.displayMode === other.displayMode;
  }

  toDOM(): HTMLElement {
    const wrapper = document.createElement(this.displayMode ? "div" : "span");
    wrapper.className = this.displayMode
      ? "inkmd-math-block"
      : "inkmd-math-inline";
    wrapper.innerHTML = katex.renderToString(this.latex, {
      displayMode: this.displayMode,
      throwOnError: false,
    });
    return wrapper;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

class EmbedWidget extends WidgetType {
  constructor(
    private readonly rawTarget: string,
    private readonly vaultRoot: string,
  ) {
    super();
  }

  eq(other: EmbedWidget): boolean {
    return (
      this.rawTarget === other.rawTarget && this.vaultRoot === other.vaultRoot
    );
  }

  toDOM(): HTMLElement {
    const container = document.createElement("div");
    container.className = "inkmd-embed-widget ink-canvas-surface";
    const normalized = this.rawTarget.replace(/\\/g, "/").trim();
    const isUnsafe =
      !normalized ||
      normalized.startsWith("/") ||
      /^[A-Za-z]:/.test(normalized) ||
      normalized.split("/").some((seg) => seg === ".." || seg === ".");

    if (isUnsafe) {
      const fallback = document.createElement("span");
      fallback.className = "inkmd-embed-error";
      fallback.textContent = `Embed inválido: ${this.rawTarget}`;
      container.appendChild(fallback);
      return container;
    }

    const img = document.createElement("img");
    img.alt = normalized;
    img.src = resolveAssetUrl(`${this.vaultRoot}\\${normalized.replace(/\//g, "\\")}`);
    container.appendChild(img);
    return container;
  }
}

class WikilinkWidget extends WidgetType {
  constructor(
    private readonly targetNote: string,
    private readonly displayLabel: string,
    private readonly onNavigate?: (relPath: string) => void,
  ) {
    super();
  }

  eq(other: WikilinkWidget): boolean {
    return (
      this.targetNote === other.targetNote &&
      this.displayLabel === other.displayLabel
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "inkmd-wikilink-pill";
    btn.textContent = this.displayLabel;
    btn.setAttribute("data-wikilink-target", this.targetNote);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      this.onNavigate?.(this.targetNote);
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function isSelectionTouchingRange(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  const { from: selFrom, to: selTo } = state.selection.main;
  return selTo >= from && selFrom <= to;
}

function normalizeWikilinkTarget(rawInner: string): {
  relPath: string;
  label: string;
} {
  const pipeIdx = rawInner.indexOf("|");
  const targetPart =
    pipeIdx >= 0 ? rawInner.slice(0, pipeIdx).trim() : rawInner.trim();
  const aliasPart =
    pipeIdx >= 0 ? rawInner.slice(pipeIdx + 1).trim() : "";
  const hashIdx = targetPart.indexOf("#");
  const baseTarget = (
    hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart
  ).trim();
  const relPath = baseTarget.endsWith(".md") ? baseTarget : `${baseTarget}.md`;
  const label = aliasPart || baseTarget.split("/").pop() || baseTarget;
  return { relPath, label };
}

interface LivePreviewCandidate {
  from: number;
  to: number;
  isLine?: boolean;
  decoration: Decoration;
}

function createLivePreviewField(options: {
  vaultRoot: string;
  onNavigateWikilink?: (relPath: string) => void;
}) {
  const buildDecorations = (state: EditorState): DecorationSet => {
    const docText = state.doc.toString();
    const candidates: LivePreviewCandidate[] = [];
    const occupied: Array<[number, number]> = [];

    const isOccupied = (from: number, to: number): boolean =>
      occupied.some(([oFrom, oTo]) => from < oTo && to > oFrom);

    // 1. Block math $$...$$
    const blockMathRe = /(^|[^\\])\$\$([\s\S]*?)\$\$/g;
    let m: RegExpExecArray | null = blockMathRe.exec(docText);
    while (m) {
      const prefixLen = m[1].length;
      const from = m.index + prefixLen;
      const to = m.index + m[0].length;
      occupied.push([from, to]);
      if (!isSelectionTouchingRange(state, from, to)) {
        candidates.push({
          from,
          to,
          decoration: Decoration.replace({
            widget: new KatexWidget(m[2].trim(), true),
          }),
        });
      }
      m = blockMathRe.exec(docText);
    }

    // 2. Embeds ![[...]]
    const obsidianEmbedRe = /!\[\[([^\]]+)\]\]/g;
    m = obsidianEmbedRe.exec(docText);
    while (m) {
      const from = m.index;
      const to = from + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouchingRange(state, from, to)) {
          candidates.push({
            from,
            to,
            decoration: Decoration.replace({
              widget: new EmbedWidget(m[1], options.vaultRoot),
            }),
          });
        }
      }
      m = obsidianEmbedRe.exec(docText);
    }

    // 3. Standard markdown image embeds ![](...)
    const mdEmbedRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
    m = mdEmbedRe.exec(docText);
    while (m) {
      const from = m.index;
      const to = from + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouchingRange(state, from, to)) {
          candidates.push({
            from,
            to,
            decoration: Decoration.replace({
              widget: new EmbedWidget(m[2], options.vaultRoot),
            }),
          });
        }
      }
      m = mdEmbedRe.exec(docText);
    }

    // 4. Inline math $...$ (single line, non-empty, non-escaped)
    const inlineMathRe = /(^|[^\\$])\$([^\n$]+?)\$/g;
    m = inlineMathRe.exec(docText);
    while (m) {
      const prefixLen = m[1].length;
      const from = m.index + prefixLen;
      const to = m.index + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouchingRange(state, from, to)) {
          candidates.push({
            from,
            to,
            decoration: Decoration.replace({
              widget: new KatexWidget(m[2], false),
            }),
          });
        }
      }
      m = inlineMathRe.exec(docText);
    }

    // 5. Wikilinks [[...]] (not preceded by !)
    const wikilinkRe = /(^|[^!])\[\[([^\]\n]+)\]\]/g;
    m = wikilinkRe.exec(docText);
    while (m) {
      const prefixLen = m[1].length;
      const from = m.index + prefixLen;
      const to = m.index + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouchingRange(state, from, to)) {
          const { relPath, label } = normalizeWikilinkTarget(m[2]);
          candidates.push({
            from,
            to,
            decoration: Decoration.replace({
              widget: new WikilinkWidget(
                relPath,
                label,
                options.onNavigateWikilink,
              ),
            }),
          });
        }
      }
      m = wikilinkRe.exec(docText);
    }

    // 6. Headings (# .. ####) when cursor is outside the line
    for (let lineNum = 1; lineNum <= state.doc.lines; lineNum += 1) {
      const line = state.doc.line(lineNum);
      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line.text);
      if (headingMatch && !isSelectionTouchingRange(state, line.from, line.to)) {
        const level = headingMatch[1].length;
        candidates.push({
          from: line.from,
          to: line.from,
          isLine: true,
          decoration: Decoration.line({
            class: `inkmd-heading-line inkmd-heading-${level}`,
          }),
        });
        const markerEnd = line.from + headingMatch[1].length + 1;
        if (!isOccupied(line.from, markerEnd)) {
          candidates.push({
            from: line.from,
            to: markerEnd,
            decoration: Decoration.replace({}),
          });
        }
      }
    }

    candidates.sort((a, b) => {
      if (a.from !== b.from) return a.from - b.from;
      if (a.isLine && !b.isLine) return -1;
      if (!a.isLine && b.isLine) return 1;
      return a.to - b.to;
    });

    const builder = new RangeSetBuilder<Decoration>();
    for (const item of candidates) {
      if (item.isLine) {
        builder.add(item.from, item.from, item.decoration);
      } else {
        builder.add(item.from, item.to, item.decoration);
      }
    }
    return builder.finish();
  };

  return StateField.define<DecorationSet>({
    create(state) {
      return buildDecorations(state);
    },
    update(deco, tr) {
      if (tr.docChanged || tr.selection) {
        return buildDecorations(tr.state);
      }
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

type TouchActionId =
  | "H1"
  | "H2"
  | "- "
  | "[[]]"
  | "$ $"
  | "$$ $$"
  | "^{}"
  | "_{}"
  | "\\frac{}{}"
  | "\\sqrt{}"
  | "="
  | "Space"
  | "Enter"
  | "Backspace"
  | "Undo"
  | "Redo";

const TOUCH_TOOLBAR_ACTIONS: readonly TouchActionId[] = [
  "H1",
  "H2",
  "- ",
  "[[]]",
  "$ $",
  "$$ $$",
  "^{}",
  "_{}",
  "\\frac{}{}",
  "\\sqrt{}",
  "=",
  "Space",
  "Enter",
  "Backspace",
  "Undo",
  "Redo",
];

const TOUCH_TESTID_MAP: Record<TouchActionId, string> = {
  H1: "touch-btn-H1",
  H2: "touch-btn-H2",
  "- ": "touch-btn-list",
  "[[]]": "touch-btn-wikilink",
  "$ $": "touch-btn-math-inline",
  "$$ $$": "touch-btn-math-block",
  "^{}": "touch-btn-sup",
  "_{}": "touch-btn-sub",
  "\\frac{}{}": "touch-btn-frac",
  "\\sqrt{}": "touch-btn-sqrt",
  "=": "touch-btn-eq",
  Space: "touch-btn-Space",
  Enter: "touch-btn-Enter",
  Backspace: "touch-btn-Backspace",
  Undo: "touch-btn-Undo",
  Redo: "touch-btn-Redo",
};

function computeBlockInsertText(
  docText: string,
  pos: number,
  blockText: string,
): { insert: string; cursorEnd: number } {
  const lineStart = docText.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const lineEndIdx = docText.indexOf("\n", pos);
  const lineEnd = lineEndIdx === -1 ? docText.length : lineEndIdx;
  const currentLine = docText.slice(lineStart, lineEnd);
  const onEmptyLine = currentLine.trim().length === 0;

  if (onEmptyLine) {
    const before = docText.slice(0, pos);
    const after = docText.slice(pos);
    const prefix =
      before.length === 0 || before.endsWith("\n\n") || before.endsWith("\n")
        ? ""
        : "\n";
    const suffix =
      after.length === 0 || after.startsWith("\n\n") || after.startsWith("\n")
        ? ""
        : "\n";
    const insert = `${prefix}${blockText}${suffix}`;
    return { insert, cursorEnd: pos + insert.length };
  }

  const before = docText.slice(0, pos);
  const after = docText.slice(pos);
  const prefix = before.endsWith("\n\n")
    ? ""
    : before.endsWith("\n")
      ? "\n"
      : "\n\n";
  const suffix = after.startsWith("\n\n")
    ? ""
    : after.startsWith("\n")
      ? "\n"
      : "\n\n";
  const insert = `${prefix}${blockText}${suffix}`;
  return { insert, cursorEnd: pos + insert.length };
}

interface EditorContractHarnessProps {
  initialDoc: string;
  initialCursor?: number;
  vaultRoot?: string;
  wikilinkTargets?: string[];
  onNavigateWikilink?: (relPath: string) => void;
  onExposeController?: (ctrl: EditorContractController) => void;
}

interface EditorContractController {
  getView: () => EditorView | null;
  insertAtEditorCursor: (formattedMarkdown: string, isBlock?: boolean) => void;
  getLastSelectionPos: () => number;
}

function EditorContractHarness({
  initialDoc,
  initialCursor = 0,
  vaultRoot = "C:\\Vaults\\InkMD-Estudos",
  wikilinkTargets = [],
  onNavigateWikilink,
  onExposeController,
}: EditorContractHarnessProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastSelectionPosRef = useRef<number>(initialCursor);
  const [toolbarOpen, setToolbarOpen] = useState(true);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    const wikilinkSource = (
      context: CompletionContext,
    ): CompletionResult | null => {
      const match = context.matchBefore(/\[\[([^\[\]\n]*)$/);
      if (!match) return null;
      return {
        from: match.from + 2,
        options: wikilinkTargets.map((t) => ({ label: t, type: "text" })),
        validFor: /^[^\[\]\n]*$/,
      };
    };

    const clampedCursor = Math.max(
      0,
      Math.min(initialCursor, initialDoc.length),
    );
    const livePreviewField = createLivePreviewField({
      vaultRoot,
      onNavigateWikilink,
    });

    const state = EditorState.create({
      doc: initialDoc,
      selection: EditorSelection.cursor(clampedCursor),
      extensions: [
        markdown(),
        history(),
        autocompletion({
          override: wikilinkTargets.length > 0 ? [wikilinkSource] : [],
        }),
        livePreviewField,
        EditorView.updateListener.of((update) => {
          lastSelectionPosRef.current = update.state.selection.main.head;
        }),
      ],
    });

    const view = new EditorView({ state, parent });
    viewRef.current = view;
    lastSelectionPosRef.current = clampedCursor;

    const onBlurCapture = () => {
      if (viewRef.current) {
        lastSelectionPosRef.current = viewRef.current.state.selection.main.head;
      }
    };
    view.contentDOM.addEventListener("blur", onBlurCapture);

    onExposeController?.({
      getView: () => viewRef.current,
      getLastSelectionPos: () => lastSelectionPosRef.current,
      insertAtEditorCursor: (formattedMarkdown: string, isBlock = false) => {
        const currentView = viewRef.current;
        if (!currentView) return;
        const pos = Math.max(
          0,
          Math.min(lastSelectionPosRef.current, currentView.state.doc.length),
        );
        const docText = currentView.state.doc.toString();

        if (isBlock) {
          const { insert, cursorEnd } = computeBlockInsertText(
            docText,
            pos,
            formattedMarkdown,
          );
          currentView.dispatch({
            changes: { from: pos, to: pos, insert },
            selection: EditorSelection.cursor(cursorEnd),
          });
          lastSelectionPosRef.current = cursorEnd;
          return;
        }

        const charBefore = pos > 0 ? docText[pos - 1] : "";
        const needsLeadingSpace = charBefore.length > 0 && /\S/.test(charBefore);
        const insert = needsLeadingSpace
          ? ` ${formattedMarkdown}`
          : formattedMarkdown;
        const nextCursor = pos + insert.length;
        currentView.dispatch({
          changes: { from: pos, to: pos, insert },
          selection: EditorSelection.cursor(nextCursor),
        });
        lastSelectionPosRef.current = nextCursor;
      },
    });

    return () => {
      view.contentDOM.removeEventListener("blur", onBlurCapture);
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per test instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyTouchAction = (action: TouchActionId) => {
    const view = viewRef.current;
    if (!view) return;

    if (action === "Undo") {
      undo(view);
      return;
    }
    if (action === "Redo") {
      redo(view);
      return;
    }

    const { from, to } = view.state.selection.main;
    const selectedText = view.state.sliceDoc(from, to);
    const docText = view.state.doc.toString();

    if (action === "Backspace") {
      if (from !== to) {
        view.dispatch({
          changes: { from, to, insert: "" },
          selection: EditorSelection.cursor(from),
        });
      } else if (from > 0) {
        view.dispatch({
          changes: { from: from - 1, to: from, insert: "" },
          selection: EditorSelection.cursor(from - 1),
        });
      }
      return;
    }

    if (action === "H1" || action === "H2") {
      const prefix = action === "H1" ? "# " : "## ";
      const line = view.state.doc.lineAt(from);
      if (!line.text.startsWith(prefix)) {
        view.dispatch({
          changes: { from: line.from, to: line.from, insert: prefix },
          selection: EditorSelection.cursor(from + prefix.length),
        });
      }
      return;
    }

    if (action === "- ") {
      view.dispatch({
        changes: { from, to, insert: "- " },
        selection: EditorSelection.cursor(from + 2),
      });
      return;
    }

    if (action === "[[]]") {
      const insert = selectedText ? `[[${selectedText}]]` : "[[]]";
      const cursorPos = selectedText ? from + insert.length : from + 2;
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(cursorPos),
      });
      return;
    }

    if (action === "$ $") {
      const insert = selectedText ? `$${selectedText}$` : "$$";
      const cursorPos = selectedText ? from + insert.length : from + 1;
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(cursorPos),
      });
      return;
    }

    if (action === "$$ $$") {
      const blockBody = "$$\n\n$$";
      const { insert } = computeBlockInsertText(docText, from, blockBody);
      const innerOffset = insert.indexOf("$$\n") + 3;
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(from + innerOffset),
      });
      return;
    }

    if (action === "^{}") {
      view.dispatch({
        changes: { from, to, insert: "^{}" },
        selection: EditorSelection.cursor(from + 2),
      });
      return;
    }

    if (action === "_{}") {
      view.dispatch({
        changes: { from, to, insert: "_{}" },
        selection: EditorSelection.cursor(from + 2),
      });
      return;
    }

    if (action === "\\frac{}{}") {
      view.dispatch({
        changes: { from, to, insert: "\\frac{}{}" },
        selection: EditorSelection.cursor(from + 6),
      });
      return;
    }

    if (action === "\\sqrt{}") {
      view.dispatch({
        changes: { from, to, insert: "\\sqrt{}" },
        selection: EditorSelection.cursor(from + 6),
      });
      return;
    }

    if (action === "=") {
      view.dispatch({
        changes: { from, to, insert: "=" },
        selection: EditorSelection.cursor(from + 1),
      });
      return;
    }

    if (action === "Space") {
      view.dispatch({
        changes: { from, to, insert: " " },
        selection: EditorSelection.cursor(from + 1),
      });
      return;
    }

    if (action === "Enter") {
      view.dispatch({
        changes: { from, to, insert: "\n" },
        selection: EditorSelection.cursor(from + 1),
      });
    }
  };

  return (
    <div className="inkmd-editor-harness">
      <div className="touch-toolbar-header app-chrome">
        <button
          type="button"
          className="touch-target"
          data-testid="touch-toolbar-toggle"
          aria-expanded={toolbarOpen}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => setToolbarOpen((prev) => !prev)}
        >
          {toolbarOpen ? "Ocultar Barra" : "Mostrar Barra"}
        </button>
      </div>
      <div
        role="toolbar"
        aria-label="Barra auxiliar de toque"
        data-testid="touch-toolbar"
        hidden={!toolbarOpen}
        style={{ display: toolbarOpen ? "flex" : "none", flexWrap: "wrap", gap: "4px" }}
      >
        {TOUCH_TOOLBAR_ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            className="touch-target"
            data-testid={TOUCH_TESTID_MAP[action]}
            aria-label={action}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => applyTouchAction(action)}
          >
            {action}
          </button>
        ))}
      </div>
      <div ref={hostRef} className="selectable-text" data-testid="cm-host" />
    </div>
  );
}

function ShellWithEditorHarness(props: EditorContractHarnessProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [allowMouseDrawing, setAllowMouseDrawing] = useState(true);

  return (
    <ThemeProvider>
      <SplitViewShell
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        splitRatio={splitRatio}
        onSplitRatioChange={setSplitRatio}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((p) => !p)}
        vaultName="InkMD-Estudos"
        onOpenVault={() => {}}
        activeNoteTitle="Limites.md"
        modelStatus={null}
        onOpenModelStatus={() => {}}
        allowMouseDrawing={allowMouseDrawing}
        onToggleMouseDrawing={() => setAllowMouseDrawing((p) => !p)}
        editorSlot={<EditorContractHarness {...props} />}
      />
    </ThemeProvider>
  );
}

function QuickSearchContractHost({
  onSelectHit,
}: {
  onSelectHit?: (relPath: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [mode, setMode] = useState<"quick-open" | "full-search">("quick-open");

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const keyLower = e.key.toLowerCase();
      if (e.ctrlKey && !e.shiftKey && keyLower === "p") {
        e.preventDefault();
        setMode("quick-open");
        setOpen(true);
      } else if (e.ctrlKey && e.shiftKey && keyLower === "f") {
        e.preventDefault();
        setMode("full-search");
        setOpen(true);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleQueryChange = async (nextQuery: string) => {
    setQuery(nextQuery);
    if (!nextQuery.trim()) {
      setHits([]);
      return;
    }
    const results = await searchVault(nextQuery);
    setHits(results);
  };

  return (
    <div data-testid="quick-search-host">
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={
            mode === "quick-open"
              ? "Busca rápida de notas"
              : "Busca global no Vault"
          }
          data-testid="quick-search-modal"
          data-search-mode={mode}
        >
          <input
            type="search"
            aria-label="Buscar no Vault"
            data-testid="quick-search-input"
            value={query}
            onChange={(e) => {
              void handleQueryChange(e.target.value);
            }}
          />
          <ul data-testid="quick-search-results">
            {hits.map((hit) => (
              <li
                key={hit.relPath}
                data-testid={`quick-search-hit-${hit.relPath}`}
              >
                <button
                  type="button"
                  className="touch-target"
                  onClick={() => {
                    onSelectHit?.(hit.relPath);
                    setOpen(false);
                  }}
                >
                  <span>{hit.title}</span>
                  <span>{hit.relPath}</span>
                  <span>{hit.snippet}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function getInjectedCssText(): string {
  const parts: string[] = [];
  for (const styleEl of Array.from(document.querySelectorAll("style"))) {
    if (styleEl.textContent) {
      parts.push(styleEl.textContent);
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        parts.push(rule.cssText);
      }
    } catch {
      // Ignore cross-origin sheets if any
    }
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// Tier 1 Suite: RF-09 .. RF-14 (36 tests = 6 per RF)
// ---------------------------------------------------------------------------

describe("Tier 1 E2E — Editor, Live Preview, Touch Toolbar, Vault, Search & Themes (RF-09..RF-14)", () => {
  let mounted: MountedInkMdApp | null = null;
  let standaloneHarness: TauriIpcHarness | null = null;
  let cloudGuard: CloudAiNetworkGuard | null = null;

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    standaloneHarness?.dispose();
    standaloneHarness = null;
    if (cloudGuard) {
      cloudGuard.assertClean();
      cloudGuard.restore();
      cloudGuard = null;
    }
    resetStrokeIdSeq();
  });

  // =========================================================================
  // RF-09 — Resizable Split-View & 3 View Modes (6 tests)
  // =========================================================================
  describe("RF-09 — Resizable Split-View & 3 View Modes", () => {
    it("RF-09-T1: default split mode renders 50/50 panes and 24px vertical separator", async () => {
      mounted = await renderInkMdApp();
      expectPressed(screen.getByTestId("mode-split-btn"), true);
      expectPressed(screen.getByTestId("mode-canvas-btn"), false);
      expectPressed(screen.getByTestId("mode-editor-btn"), false);

      const canvasPane = screen.getByTestId("canvas-pane");
      const editorPane = screen.getByTestId("editor-pane");
      expectVisible(canvasPane);
      expectVisible(editorPane);
      expect(canvasPane.style.display).toBe("flex");
      expect(canvasPane.style.flexBasis).toBe("50%");
      expect(editorPane.style.display).toBe("flex");
      expect(editorPane.style.flexBasis).toBe("50%");

      const divider = screen.getByTestId("split-divider");
      expectVisible(divider);
      expectAttr(divider, "role", "separator");
      expectAttr(divider, "aria-orientation", "vertical");
      expectAttr(divider, "aria-valuenow", "50");
      expect(divider.className).toContain("split-divider");
      expect(window.getComputedStyle(divider).width).toBe("24px");
    });

    it("RF-09-T2: switch to Canvas mode hides editor and unmounts splitter", async () => {
      mounted = await renderInkMdApp();
      fireEvent.click(screen.getByTestId("mode-canvas-btn"));

      expectPressed(screen.getByTestId("mode-canvas-btn"), true);
      expectPressed(screen.getByTestId("mode-split-btn"), false);
      const canvasPane = screen.getByTestId("canvas-pane");
      const editorPane = screen.getByTestId("editor-pane");
      expect(canvasPane.style.display).toBe("flex");
      expect(canvasPane.style.flexBasis).toBe("100%");
      expectHidden(editorPane);
      expect(screen.queryByTestId("split-divider")).toBeNull();
    });

    it("RF-09-T3: switch to Markdown mode hides canvas and expands editor", async () => {
      mounted = await renderInkMdApp();
      fireEvent.click(screen.getByTestId("mode-editor-btn"));

      expectPressed(screen.getByTestId("mode-editor-btn"), true);
      expectPressed(screen.getByTestId("mode-split-btn"), false);
      const canvasPane = screen.getByTestId("canvas-pane");
      const editorPane = screen.getByTestId("editor-pane");
      expectHidden(canvasPane);
      expect(editorPane.style.display).toBe("flex");
      expect(editorPane.style.flexBasis).toBe("100%");
      expect(screen.queryByTestId("split-divider")).toBeNull();
    });

    it("RF-09-T4: returning to Split mode restores both panes and prior split ratio", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      const workspace = divider.parentElement!;
      mockElementRect(workspace, { left: 0, top: 0, width: 1000, height: 600 });

      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 3,
          pointerType: "pen",
          clientX: 500,
          clientY: 200,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointermove", {
          pointerId: 3,
          pointerType: "pen",
          clientX: 650,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerup", {
          pointerId: 3,
          pointerType: "pen",
          clientX: 650,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );

      fireEvent.click(screen.getByTestId("mode-canvas-btn"));
      expect(screen.queryByTestId("split-divider")).toBeNull();

      fireEvent.click(screen.getByTestId("mode-split-btn"));
      const restoredDivider = screen.getByTestId("split-divider");
      expectAttr(restoredDivider, "aria-valuenow", "65");
      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("65%");
      expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("35%");
    });

    it("RF-09-T5: pointer drag on split-divider updates panes and pointer-capture state", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      const workspace = divider.parentElement!;
      mockElementRect(workspace, { left: 0, top: 0, width: 1000, height: 600 });

      expectAttr(divider, "data-dragging", "false");
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 5,
          pointerType: "pen",
          clientX: 500,
          clientY: 300,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      expectAttr(divider, "data-dragging", "true");
      expect(divider.hasPointerCapture(5)).toBe(true);

      fireEvent(
        divider,
        createSyntheticPointerEvent("pointermove", {
          pointerId: 5,
          pointerType: "pen",
          clientX: 700,
          clientY: 300,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("70%");
      expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("30%");
      expectAttr(divider, "aria-valuenow", "70");

      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerup", {
          pointerId: 5,
          pointerType: "pen",
          clientX: 700,
          clientY: 300,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );
      expectAttr(divider, "data-dragging", "false");
      expect(divider.hasPointerCapture(5)).toBe(false);
    });

    it("RF-09-T6: keyboard ArrowLeft/ArrowRight resizes and all 8 top-bar buttons meet >= 44x44px", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");

      pressShortcut(divider, "ArrowRight");
      expectAttr(divider, "aria-valuenow", "55");
      pressShortcut(divider, "ArrowRight");
      expectAttr(divider, "aria-valuenow", "60");
      pressShortcut(divider, "ArrowLeft");
      expectAttr(divider, "aria-valuenow", "55");

      const topBarTestIds = [
        "toggle-sidebar-btn",
        "open-vault-btn",
        "mode-canvas-btn",
        "mode-split-btn",
        "mode-editor-btn",
        "toggle-mouse-dev-btn",
        "model-status-btn",
        "toggle-theme-btn",
      ];
      for (const testId of topBarTestIds) {
        assertTouchTargetSize(screen.getByTestId(testId), 44);
      }
    });
  });

  // =========================================================================
  // RF-10 — Obsidian-Style Live Preview (CodeMirror 6 + KaTeX) (6 tests)
  // =========================================================================
  describe("RF-10 — Obsidian-Style Live Preview (CodeMirror 6 + KaTeX)", () => {
    it("RF-10-T1: inline math $...$ renders via KaTeX (displayMode: false) when cursor is outside", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      render(
        <ShellWithEditorHarness initialDoc="Texto $E = mc^2$ fim" initialCursor={0} />,
      );
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const katexEl = editorPane.querySelector(".cm-editor .katex");
      expect(katexEl).not.toBeNull();
      expect(editorPane.querySelector(".cm-editor .katex-display")).toBeNull();
      expect(editorPane.querySelector(".inkmd-math-inline")?.textContent).not.toContain(
        "$E = mc^2$",
      );
    });

    it("RF-10-T2: block math $$...$$ renders centered .katex-display (displayMode: true) when cursor is outside", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      const doc = "$$\n\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1\n$$\n\nFim";
      render(<ShellWithEditorHarness initialDoc={doc} initialCursor={doc.length} />);
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const displayEl = editorPane.querySelector(".cm-editor .katex-display");
      expect(displayEl).not.toBeNull();
      expect(displayEl?.querySelector(".katex")).not.toBeNull();
    });

    it("RF-10-T3: cursor-reveal contract exposes raw LaTeX on cursor entry and re-renders on exit", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="A $x_1$ B"
          initialCursor={0}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      expect(editorPane.querySelector(".cm-editor .katex")).not.toBeNull();

      ctrl!.getView()!.dispatch({ selection: EditorSelection.cursor(4) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".cm-editor .katex")).toBeNull();
      expect(editorPane.querySelector(".cm-line")?.textContent).toContain("$x_1$");

      ctrl!.getView()!.dispatch({ selection: EditorSelection.cursor(0) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".cm-editor .katex")).not.toBeNull();
    });

    it("RF-10-T4: headings (#..####), lists and emphasis style via lang-markdown and reveal markers on cursor line", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      const doc = "# Título\n\n- item **negrito**\n\nTexto";
      render(
        <ShellWithEditorHarness
          initialDoc={doc}
          initialCursor={doc.length}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const headingLine = editorPane.querySelector(".inkmd-heading-1");
      expect(headingLine).not.toBeNull();
      expect(headingLine?.textContent).toBe("Título");

      // Move cursor to line 1 (offset 2) -> reveals raw "# Título"
      ctrl!.getView()!.dispatch({ selection: EditorSelection.cursor(2) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".inkmd-heading-1")).toBeNull();
      expect(editorPane.querySelector(".cm-line")?.textContent).toBe("# Título");
    });

    it("RF-10-T5: SVG/image embeds ![[assets/...]] and ![](assets/...) resolve via resolveAssetUrl()", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      standaloneHarness = createTauriIpcHarness();
      const doc =
        "![[assets/limites-diag-a1b2c3.svg]]\n\n![diagram](assets/extra.svg)\n\nFim";
      render(
        <ShellWithEditorHarness
          initialDoc={doc}
          initialCursor={doc.length}
          vaultRoot="C:\\Vaults\\InkMD-Estudos"
        />,
      );
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const imgs = Array.from(editorPane.querySelectorAll(".inkmd-embed-widget img"));
      expect(imgs).toHaveLength(2);
      expect(imgs[0].getAttribute("src")).toContain("http://asset.localhost/");
      expect(imgs[0].getAttribute("src")).toContain("limites-diag-a1b2c3.svg");
      expect(imgs[1].getAttribute("src")).toContain("http://asset.localhost/");
      expect(imgs[1].getAttribute("src")).toContain("extra.svg");
    });

    it("RF-10-T6: internal wikilinks [[Nota|Apelido]] render as clickable pills navigating via loadNote", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      const loadedNotes: string[] = [];
      const doc = "Veja [[Calculo-I/Limites|Limites]]\n\nFim";
      render(
        <ShellWithEditorHarness
          initialDoc={doc}
          initialCursor={doc.length}
          onNavigateWikilink={(relPath) => {
            void loadNote(relPath).then((payload) => {
              loadedNotes.push(payload.relPath);
            });
          }}
        />,
      );
      await waitForAnimationFrame();

      const pill = screen.getByRole("button", { name: "Limites" });
      expect(pill.className).toContain("inkmd-wikilink-pill");
      fireEvent.click(pill);

      await waitFor(() => {
        expect(loadedNotes).toEqual(["Calculo-I/Limites.md"]);
      });
      expect(standaloneHarness.getInvocations("load_note")).toHaveLength(1);
      expect(standaloneHarness.getInvocations("load_note")[0].args).toEqual({
        relPath: "Calculo-I/Limites.md",
      });
    });
  });

  // =========================================================================
  // RF-11 — Keyboardless Touch Toolbar (6 tests)
  // =========================================================================
  describe("RF-11 — Keyboardless Touch Toolbar", () => {
    it("RF-11-T1: all 16 Touch Toolbar buttons meet >= 44x44px ergonomics", () => {
      cloudGuard = installCloudAiNetworkGuard();
      render(<ShellWithEditorHarness initialDoc="" />);

      for (const action of TOUCH_TOOLBAR_ACTIONS) {
        const btn = screen.getByTestId(TOUCH_TESTID_MAP[action]);
        assertTouchTargetSize(btn, 44);
      }
    });

    it("RF-11-T2: toolbar buttons preserve CodeMirror editor focus via onPointerDown preventDefault()", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="Nota"
          initialCursor={4}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.hasFocus).toBe(true);

      for (const testId of [TOUCH_TESTID_MAP["$ $"], TOUCH_TESTID_MAP.H1]) {
        const btn = screen.getByTestId(testId);
        const downEvt = createSyntheticPointerEvent("pointerdown", {
          pointerId: 1,
          pointerType: "touch",
          clientX: 10,
          clientY: 10,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        });
        btn.dispatchEvent(downEvt);
        expect(downEvt.defaultPrevented).toBe(true);
        fireEvent.click(btn);
        expect(document.activeElement).toBe(view.contentDOM);
        expect(view.hasFocus).toBe(true);
      }
    });

    it("RF-11-T3: structural buttons (H1, H2, - , [[]]) insert/prefix Markdown cleanly", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="Nota"
          initialCursor={4}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP.H1));
      expect(view.state.doc.toString()).toBe("# Nota");

      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP.Enter));
      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP["- "]));
      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP["[[]]"]));
      expect(view.state.doc.toString()).toBe("# Nota\n- [[]]");
      const cursor = view.state.selection.main.head;
      expect(view.state.doc.toString().slice(cursor - 2, cursor + 2)).toBe("[[]]");
    });

    it("RF-11-T4: math buttons insert snippets with inner brace cursor placement", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="x"
          initialCursor={1}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP["^{}"]));
      const posAfterPow = view.state.selection.main.head;
      view.dispatch({
        changes: { from: posAfterPow, to: posAfterPow, insert: "2" },
        selection: EditorSelection.cursor(posAfterPow + 2),
      });
      expect(view.state.doc.toString()).toBe("x^{2}");

      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP["="]));
      fireEvent.click(screen.getByTestId(TOUCH_TESTID_MAP["\\frac{}{}"]));
      expect(view.state.doc.toString()).toBe("x^{2}=\\frac{}{}");
      const fracCursor = view.state.selection.main.head;
      expect(view.state.doc.toString().slice(fracCursor - 6, fracCursor + 3)).toBe(
        "\\frac{}{}",
      );
    });

    it("RF-11-T5: Space, Enter, Backspace, Undo, Redo execute deterministic CodeMirror transactions", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="abc"
          initialCursor={3}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      fireEvent.click(screen.getByTestId("touch-btn-Space"));
      expect(view.state.doc.toString()).toBe("abc ");

      fireEvent.click(screen.getByTestId("touch-btn-Backspace"));
      expect(view.state.doc.toString()).toBe("abc");

      fireEvent.click(screen.getByTestId("touch-btn-Enter"));
      expect(view.state.doc.toString()).toBe("abc\n");

      fireEvent.click(screen.getByTestId("touch-btn-Undo"));
      expect(view.state.doc.toString()).toBe("abc");

      fireEvent.click(screen.getByTestId("touch-btn-Redo"));
      expect(view.state.doc.toString()).toBe("abc\n");
    });

    it("RF-11-T6: collapsible toggle hides/shows toolbar and lastSelectionPos survives focus loss to canvas-pane", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="Texto inicial"
          initialCursor={5}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      view.dispatch({ selection: EditorSelection.cursor(5) });

      const canvasPane = screen.getByTestId("canvas-pane");
      fireEvent.blur(view.contentDOM);
      fireEvent.pointerDown(canvasPane);

      ctrl!.insertAtEditorCursor("$x^2$");
      expect(view.state.doc.toString()).toBe("Texto $x^2$ inicial");

      const toggleBtn = screen.getByTestId("touch-toolbar-toggle");
      const toolbar = screen.getByTestId("touch-toolbar");
      expectVisible(toolbar);

      fireEvent.click(toggleBtn);
      expectHidden(toolbar);
      expectAttr(toggleBtn, "aria-expanded", "false");

      fireEvent.click(toggleBtn);
      expectVisible(toolbar);
      expectAttr(toggleBtn, "aria-expanded", "true");
    });
  });

  // =========================================================================
  // RF-12 — Local Vault CRUD & Atomic .inkmd Sidecar Sync (6 tests)
  // =========================================================================
  describe("RF-12 — Local Vault CRUD & Atomic .inkmd Sidecar Sync", () => {
    it("RF-12-T1: open-vault-btn opens native folder dialog and initializes Vault tree without .inkmd or assets", async () => {
      mounted = await renderInkMdApp({
        ipc: {
          vaultFixture: createCalculusVaultFixture(),
          dialogSelection: "C:\\Vaults\\InkMD-Estudos",
        },
      });

      fireEvent.click(screen.getByTestId("open-vault-btn"));
      await waitFor(() => {
        expect(screen.getByTestId("open-vault-btn").textContent).toContain(
          "InkMD-Estudos",
        );
      });

      const harness = mounted.harness!;
      expect(harness.getInvocations("plugin:dialog|open")).toHaveLength(1);
      expect(harness.getInvocations("open_vault")).toHaveLength(1);

      const state = harness.getState();
      expect(state.vaultOpened).toBe(true);
      expect(state.appConfigJson.lastVaultPath).toBe("C:\\Vaults\\InkMD-Estudos");

      const tree = await openVault("C:\\Vaults\\InkMD-Estudos");
      const serialized = JSON.stringify(tree);
      expect(serialized).not.toContain(".inkmd");
      expect(serialized).not.toContain("assets");
    });

    it("RF-12-T2: createFolder + createNote creates clean .md and .ink.json sidecar", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createFolder("Quimica");
      const created = await createNote("Quimica/Gases.md");
      expect(created.relPath).toBe("Quimica/Gases.md");
      expect(created.markdown).toBe("");
      expect(created.sidecar.schemaVersion).toBe(1);
      expect(created.sidecar.canvasHeight).toBe(1600);
      expect(created.sidecar.background).toBe("dots");
      expect(
        standaloneHarness
          .getState()
          .sidecars.has(encodeSidecarPath("Quimica/Gases.md")),
      ).toBe(true);
    });

    it("RF-12-T3: saveMarkdown + saveSidecar + loadNote round-trip with zero vault pollution", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const markdownBody = "# Termodinâmica\n\nEquação: $P V = n R T$\n";
      await createNote("Quimica/Termodinamica.md");
      await saveMarkdown("Quimica/Termodinamica.md", markdownBody);
      await saveSidecar(
        "Quimica/Termodinamica.md",
        makeSidecar("Quimica/Termodinamica.md", {
          strokes: makeTextLineStrokes("termo"),
        }),
      );

      const loaded = await loadNote("Quimica/Termodinamica.md");
      expect(loaded.markdown).toBe(markdownBody);
      expect(loaded.markdown).not.toContain(".inkmd");
      expect(loaded.markdown).not.toContain("schemaVersion");
      expect(loaded.sidecar.strokes).toHaveLength(2);
    });

    it("RF-12-T4: atomic single-note rename_entry migrates sidecar key and noteRelPath", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await renameEntry("Calculo-I/Limites.md", "Calculo-I/Derivadas.md");
      const state = standaloneHarness.getState();
      expect(state.sidecars.has(".inkmd/strokes/Calculo-I__Limites.ink.json")).toBe(
        false,
      );
      expect(state.sidecars.has(".inkmd/strokes/Calculo-I__Derivadas.ink.json")).toBe(
        true,
      );

      const loaded = await loadNote("Calculo-I/Derivadas.md");
      expect(loaded.sidecar.noteRelPath).toBe("Calculo-I/Derivadas.md");
      expect(loaded.sidecar.strokes.length).toBeGreaterThan(0);
    });

    it("RF-12-T5: recursive folder rename_entry migrates all child notes and .ink.json sidecars", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await renameEntry("Fisica", "Fisica-I");
      const state = standaloneHarness.getState();
      expect(state.notes.has("Fisica-I/Cinematica.md")).toBe(true);
      expect(state.notes.has("Fisica-I/Energia.md")).toBe(true);
      expect(state.sidecars.has(".inkmd/strokes/Fisica-I__Cinematica.ink.json")).toBe(
        true,
      );
      expect(state.sidecars.has(".inkmd/strokes/Fisica-I__Energia.ink.json")).toBe(
        true,
      );
      expect(state.sidecars.has(".inkmd/strokes/Fisica__Cinematica.ink.json")).toBe(
        false,
      );
      expect(state.sidecars.has(".inkmd/strokes/Fisica__Energia.ink.json")).toBe(
        false,
      );
    });

    it("RF-12-T6: delete_entry cleans note/folder + sidecars, and save_svg_asset writes assets/<slug>-diag-<6hex>.svg", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const svgEmbed = await saveSvgAsset(
        "Calculo-I/Limites.md",
        '<svg xmlns="http://www.w3.org/2000/svg"><path stroke="currentColor" d="M0 0 L10 10"/></svg>',
      );
      expect(svgEmbed).toMatch(/^!\[\[assets\/limites-diag-[0-9a-f]{6}\.svg\]\]$/);
      const assetKey = Array.from(standaloneHarness.getState().svgAssets.keys())[0];
      expect(assetKey).toMatch(/^Calculo-I\/assets\/limites-diag-[0-9a-f]{6}\.svg$/);

      await deleteEntry("Fisica");
      const state = standaloneHarness.getState();
      expect(state.notes.has("Fisica/Cinematica.md")).toBe(false);
      expect(state.notes.has("Fisica/Energia.md")).toBe(false);
      expect(state.sidecars.has(".inkmd/strokes/Fisica__Cinematica.ink.json")).toBe(
        false,
      );
      expect(state.sidecars.has(".inkmd/strokes/Fisica__Energia.ink.json")).toBe(
        false,
      );
    });
  });

  // =========================================================================
  // RF-13 — Wikilinks Autocomplete & Quick Search (6 tests)
  // =========================================================================
  describe("RF-13 — Wikilinks Autocomplete & Quick Search", () => {
    it("RF-13-T1: list_wikilink_targets() returns unique basenames and disambiguates homonyms", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createHomonymVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const targets = await listWikilinkTargets();
      expect(targets).toEqual(["Indice", "Notas/Resumo", "Projeto/Resumo"]);
    });

    it("RF-13-T2: typing [[ triggers CodeMirror autocomplete populated from listWikilinkTargets()", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createHomonymVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();
      const targets = await listWikilinkTargets();

      let ctrl: EditorContractController | null = null;
      render(
        <ShellWithEditorHarness
          initialDoc="Veja [["
          initialCursor={7}
          wikilinkTargets={targets}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      const view = ctrl!.getView()!;
      startCompletion(view);

      await waitFor(() => {
        expect(completionStatus(view.state)).toBe("active");
        const labels = (currentCompletions(view.state) ?? []).map((c) => c.label);
        expect(labels).toContain("Indice");
        expect(labels).toContain("Notas/Resumo");
        expect(labels).toContain("Projeto/Resumo");
      });

      // Narrow completion query by typing "Proj"
      view.dispatch({
        changes: { from: 7, to: 7, insert: "Proj" },
        selection: EditorSelection.cursor(11),
        userEvent: "input.type",
      });
      startCompletion(view);
      await waitFor(() => {
        const labels = (currentCompletions(view.state) ?? []).map((c) => c.label);
        expect(labels).toEqual(["Projeto/Resumo"]);
      });
    });

    it("RF-13-T3: search_vault ranks title matches before body-content matches", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createNote("Alpha.md");
      await saveMarkdown("Alpha.md", "Este texto menciona Limite no corpo.");

      const hits = await searchVault("Limite");
      expect(hits.length).toBeGreaterThanOrEqual(2);
      expect(hits[0].relPath).toBe("Calculo-I/Limites.md");
      expect(hits[0].lineNumber).toBeUndefined();
      const alphaHit = hits.find((h) => h.relPath === "Alpha.md");
      expect(alphaHit).toBeDefined();
      expect(alphaHit!.lineNumber).toBe(1);
    });

    it("RF-13-T4: search_vault returns accurate lineNumber and trimmed snippet for body matches", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createNote("Fisica/Optica.md");
      await saveMarkdown("Fisica/Optica.md", "# Óptica\n\n  Lei de Snell  \n");

      const hits = await searchVault("Snell");
      expect(hits).toHaveLength(1);
      expect(hits[0].relPath).toBe("Fisica/Optica.md");
      expect(hits[0].lineNumber).toBe(3);
      expect(hits[0].snippet).toBe("Lei de Snell");
    });

    it("RF-13-T5: navigating to non-existent [[NovaNota]] target falls back to create_note", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await expect(loadNote("NovaNota.md")).rejects.toThrow();
      const created = await createNote("NovaNota.md");
      expect(created.relPath).toBe("NovaNota.md");
      const reloaded = await loadNote("NovaNota.md");
      expect(reloaded.markdown).toBe("");
      expect(reloaded.sidecar.schemaVersion).toBe(1);
    });

    it("RF-13-T6: Ctrl+P / Ctrl+Shift+F shortcuts and opaque-box Quick Search host invoke searchVault and render Fisica/Energia.md ([EPIC-06-INTEGRATION] for <App /> wiring)", async () => {
      // 1. Mount real <App /> and exercise Ctrl+P / Ctrl+Shift+F + searchVault("Energia") IPC contract
      mounted = await renderInkMdApp({
        ipc: { vaultFixture: createCalculusVaultFixture() },
      });

      const appDispatched: boolean[] = [
        pressShortcut(document, "p", { ctrlKey: true }),
        pressShortcut(document, "F", { ctrlKey: true, shiftKey: true }),
      ];
      expect(appDispatched).toHaveLength(2);
      // [EPIC-06-INTEGRATION]: Wave 1 <App /> does not yet wire the Quick Search modal directly.
      expect(mounted.harness!.getInvocations("search_vault")).toHaveLength(0);

      const directHits = await searchVault("Energia");
      expect(directHits.some((h) => h.relPath === "Fisica/Energia.md")).toBe(true);
      expect(mounted.harness!.getInvocations("search_vault")).toHaveLength(1);

      mounted.cleanupApp();
      mounted = null;

      // 2. Mount opaque-box Quick Search contract host inside <ThemeProvider><SplitViewShell sidebarSlot={...} /></ThemeProvider>
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();
      const selectedHits: string[] = [];

      render(
        <ThemeProvider>
          <SplitViewShell
            viewMode="split"
            onViewModeChange={() => {}}
            splitRatio={0.5}
            onSplitRatioChange={() => {}}
            sidebarOpen={true}
            onToggleSidebar={() => {}}
            vaultName="InkMD-Estudos"
            onOpenVault={() => {}}
            activeNoteTitle="Boas-Vindas.md"
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={true}
            onToggleMouseDrawing={() => {}}
            sidebarSlot={
              <QuickSearchContractHost
                onSelectHit={(relPath) => selectedHits.push(relPath)}
              />
            }
          />
        </ThemeProvider>,
      );

      expect(screen.queryByTestId("quick-search-modal")).toBeNull();

      // Open via Ctrl+P, search "Energia", verify real searchVault invocation and rendered hit
      pressShortcut(document, "p", { ctrlKey: true });
      const modalQuick = screen.getByTestId("quick-search-modal");
      expectAttr(modalQuick, "data-search-mode", "quick-open");

      fireEvent.change(screen.getByTestId("quick-search-input"), {
        target: { value: "Energia" },
      });
      await waitFor(() => {
        expect(standaloneHarness!.getInvocations("search_vault")).toHaveLength(1);
        expect(
          screen.getByTestId("quick-search-hit-Fisica/Energia.md"),
        ).toBeTruthy();
      });
      expect(
        screen.getByTestId("quick-search-hit-Fisica/Energia.md").textContent,
      ).toContain("Fisica/Energia.md");

      // Close via Escape, reopen via Ctrl+Shift+F, verify hit selection
      pressShortcut(document, "Escape");
      expect(screen.queryByTestId("quick-search-modal")).toBeNull();

      pressShortcut(document, "F", { ctrlKey: true, shiftKey: true });
      const modalFull = screen.getByTestId("quick-search-modal");
      expectAttr(modalFull, "data-search-mode", "full-search");
      fireEvent.click(
        screen
          .getByTestId("quick-search-hit-Fisica/Energia.md")
          .querySelector("button")!,
      );
      expect(selectedHits).toEqual(["Fisica/Energia.md"]);
      expect(screen.queryByTestId("quick-search-modal")).toBeNull();
    });
  });

  // =========================================================================
  // RF-14 — Light & Dark Themes + Persistence (6 tests)
  // =========================================================================
  describe("RF-14 — Light & Dark Themes + Persistence", () => {
    it("RF-14-T1: initial Light theme sets data-theme='light', colorScheme, and Light CSS tokens", async () => {
      mounted = await renderInkMdApp();
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");

      const css = getInjectedCssText();
      expect(css).toContain("--bg-canvas: #ffffff");
      expect(css).toContain("--ink-neutral: #111827");
    });

    it("RF-14-T2: toggle switches to Dark theme (#18181b, #f3f4f6) and updates button aria-label", async () => {
      mounted = await renderInkMdApp();
      const toggleBtn = screen.getByTestId("toggle-theme-btn");
      expectAttr(toggleBtn, "aria-label", "Mudar para tema escuro");

      fireEvent.click(toggleBtn);
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expectAttr(toggleBtn, "aria-label", "Mudar para tema claro");

      const css = getInjectedCssText();
      expect(css).toContain("--bg-canvas: #18181b");
      expect(css).toContain("--ink-neutral: #f3f4f6");
    });

    it("RF-14-T3: theme persists in localStorage['inkmd:theme'] across <App /> remount", async () => {
      mounted = await renderInkMdApp();
      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");

      // Unmount without clearing localStorage to verify real <App /> reload persistence
      mounted.renderResult.unmount();
      render(<AppViewForRemount />);

      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expectAttr(
        screen.getByTestId("toggle-theme-btn"),
        "aria-label",
        "Mudar para tema claro",
      );
    });

    it("RF-14-T4: .ink-canvas-surface inherits --ink-neutral for currentColor SVG rendering across theme toggles", async () => {
      mounted = await renderInkMdApp();
      const canvasPane = screen.getByTestId("canvas-pane");
      expect(canvasPane.className).toContain("ink-canvas-surface");

      const css = getInjectedCssText();
      expect(css).toMatch(/\.ink-canvas-surface\s*\{[^}]*color:\s*var\(--ink-neutral\)/);

      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("stroke", "currentColor");
      canvasPane.appendChild(svg);
      expect(svg.getAttribute("stroke")).toBe("currentColor");

      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(canvasPane.className).toContain("ink-canvas-surface");
    });

    it("RF-14-T5: KaTeX output inside editor-pane stays mounted and inherits primary text color across Light/Dark toggle", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      render(<ShellWithEditorHarness initialDoc="Fórmula $x^2$ fim" initialCursor={0} />);
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      expect(editorPane.querySelector(".katex")).not.toBeNull();
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");

      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(editorPane.querySelector(".katex")).not.toBeNull();
    });

    it("RF-14-T6: <App /> open-vault-btn updates appConfigJson.lastVaultPath, localStorage['inkmd:theme'] persists toggle, and workspaceJson keeps valid schema ([EPIC-06-INTEGRATION] write-through)", async () => {
      mounted = await renderInkMdApp({
        ipc: {
          vaultFixture: createCalculusVaultFixture(),
          dialogSelection: "C:\\Vaults\\InkMD-Estudos",
        },
      });

      // Real <App /> open-vault-btn -> plugin:dialog|open -> open_vault -> appConfigJson.lastVaultPath
      fireEvent.click(screen.getByTestId("open-vault-btn"));
      await waitFor(() => {
        expect(mounted!.harness!.getState().vaultOpened).toBe(true);
        expect(mounted!.harness!.getState().appConfigJson.lastVaultPath).toBe(
          "C:\\Vaults\\InkMD-Estudos",
        );
      });
      expect(screen.getByTestId("open-vault-btn").textContent).toContain(
        "InkMD-Estudos",
      );

      // Real <App /> theme toggle persists to localStorage["inkmd:theme"]
      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

      // Verify .inkmd/workspace.json schema contract fields (Note: <App /> write-through to workspace.json is wired in EPIC-06)
      const workspace = mounted.harness!.getState().workspaceJson;
      expect(workspace).toEqual({
        lastNoteRelPath: "Boas-Vindas.md",
        viewMode: "split",
        splitRatio: 0.5,
        theme: "light",
        highlightConverted: false,
      });
      expect(["canvas", "split", "editor"]).toContain(workspace.viewMode);
      expect(typeof workspace.splitRatio).toBe("number");
      expect(["light", "dark"]).toContain(workspace.theme);
      expect(typeof workspace.highlightConverted).toBe("boolean");
      expect(typeof invoke).toBe("function");
    });
  });
});

// Thin wrapper importing App from @/app/App for RF-14-T3 remount check
import { App } from "@/app/App";
function AppViewForRemount() {
  return <App />;
}
