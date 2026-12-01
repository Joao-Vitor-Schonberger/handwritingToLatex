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
import { fireEvent, render, screen } from "@testing-library/react";
import katex from "katex";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import {
  EMPTY_MARKDOWN_NOTE,
  MALFORMED_SIDECAR_JSON,
  PATH_TRAVERSAL_VECTORS,
  UNBALANCED_LATEX_SAMPLES,
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  expectAttr,
  expectPressed,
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
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";

// ---------------------------------------------------------------------------
// Opaque-box Editor + Touch Toolbar Contract Harness (local to Tier 2 file)
// ---------------------------------------------------------------------------

class KatexBoundaryWidget extends WidgetType {
  constructor(
    private readonly latex: string,
    private readonly displayMode: boolean,
  ) {
    super();
  }

  eq(other: KatexBoundaryWidget): boolean {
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
}

class EmbedBoundaryWidget extends WidgetType {
  constructor(
    private readonly rawTarget: string,
    private readonly vaultRoot: string,
  ) {
    super();
  }

  eq(other: EmbedBoundaryWidget): boolean {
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
      fallback.textContent = "Caminho de embed bloqueado";
      container.appendChild(fallback);
      return container;
    }

    const img = document.createElement("img");
    img.alt = normalized;
    img.src = resolveAssetUrl(`${this.vaultRoot}\\${normalized.replace(/\//g, "\\")}`);
    img.addEventListener("error", () => {
      const errSpan = document.createElement("span");
      errSpan.className = "inkmd-embed-missing";
      errSpan.textContent = `Imagem não encontrada: ${normalized}`;
      container.replaceChildren(errSpan);
    });
    container.appendChild(img);
    return container;
  }
}

class WikilinkBoundaryWidget extends WidgetType {
  constructor(
    private readonly targetNote: string,
    private readonly displayLabel: string,
    private readonly onNavigate?: (relPath: string) => void,
  ) {
    super();
  }

  eq(other: WikilinkBoundaryWidget): boolean {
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

function isSelectionTouching(
  state: EditorState,
  from: number,
  to: number,
): boolean {
  const { from: selFrom, to: selTo } = state.selection.main;
  return selTo >= from && selFrom <= to;
}

function resolveWikilinkTarget(rawInner: string): {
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

function createBoundaryLivePreviewField(options: {
  vaultRoot: string;
  onNavigateWikilink?: (relPath: string) => void;
}) {
  const buildDecorations = (state: EditorState): DecorationSet => {
    const docText = state.doc.toString();
    const candidates: Array<{ from: number; to: number; deco: Decoration }> = [];
    const occupied: Array<[number, number]> = [];
    const isOccupied = (from: number, to: number) =>
      occupied.some(([oFrom, oTo]) => from < oTo && to > oFrom);

    // Block math $$...$$
    const blockRe = /(^|[^\\])\$\$([\s\S]*?)\$\$/g;
    let m: RegExpExecArray | null = blockRe.exec(docText);
    while (m) {
      const from = m.index + m[1].length;
      const to = m.index + m[0].length;
      occupied.push([from, to]);
      if (!isSelectionTouching(state, from, to)) {
        candidates.push({
          from,
          to,
          deco: Decoration.replace({
            widget: new KatexBoundaryWidget(m[2].trim(), true),
          }),
        });
      }
      m = blockRe.exec(docText);
    }

    // Embeds ![[...]]
    const embedRe = /!\[\[([^\]]+)\]\]/g;
    m = embedRe.exec(docText);
    while (m) {
      const from = m.index;
      const to = from + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouching(state, from, to)) {
          candidates.push({
            from,
            to,
            deco: Decoration.replace({
              widget: new EmbedBoundaryWidget(m[1], options.vaultRoot),
            }),
          });
        }
      }
      m = embedRe.exec(docText);
    }

    // Inline math $...$ (single line, skips \$ escapes)
    const inlineRe = /(^|[^\\$])\$([^\n$]+?)\$/g;
    m = inlineRe.exec(docText);
    while (m) {
      const from = m.index + m[1].length;
      const to = m.index + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouching(state, from, to)) {
          candidates.push({
            from,
            to,
            deco: Decoration.replace({
              widget: new KatexBoundaryWidget(m[2], false),
            }),
          });
        }
      }
      m = inlineRe.exec(docText);
    }

    // Wikilinks [[...]]
    const wikiRe = /(^|[^!])\[\[([^\]\n]+)\]\]/g;
    m = wikiRe.exec(docText);
    while (m) {
      const from = m.index + m[1].length;
      const to = m.index + m[0].length;
      if (!isOccupied(from, to)) {
        occupied.push([from, to]);
        if (!isSelectionTouching(state, from, to)) {
          const { relPath, label } = resolveWikilinkTarget(m[2]);
          candidates.push({
            from,
            to,
            deco: Decoration.replace({
              widget: new WikilinkBoundaryWidget(
                relPath,
                label,
                options.onNavigateWikilink,
              ),
            }),
          });
        }
      }
      m = wikiRe.exec(docText);
    }

    candidates.sort((a, b) => a.from - b.from || a.to - b.to);
    const builder = new RangeSetBuilder<Decoration>();
    for (const item of candidates) {
      builder.add(item.from, item.to, item.deco);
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

type BoundaryTouchAction =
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

const BOUNDARY_TOUCH_ACTIONS: readonly BoundaryTouchAction[] = [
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

function computeBoundaryBlockInsert(
  docText: string,
  pos: number,
  blockText: string,
): { insert: string; cursorEnd: number } {
  const lineStart = docText.lastIndexOf("\n", Math.max(0, pos - 1)) + 1;
  const lineEndIdx = docText.indexOf("\n", pos);
  const lineEnd = lineEndIdx === -1 ? docText.length : lineEndIdx;
  const onEmptyLine = docText.slice(lineStart, lineEnd).trim().length === 0;
  const before = docText.slice(0, pos);
  const after = docText.slice(pos);

  if (onEmptyLine) {
    const prefix =
      before.length === 0 || before.endsWith("\n") ? "" : "\n";
    const suffix =
      after.length === 0 || after.startsWith("\n") ? "" : "\n";
    const insert = `${prefix}${blockText}${suffix}`;
    return { insert, cursorEnd: pos + insert.length };
  }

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

interface BoundaryEditorController {
  getView: () => EditorView | null;
  insertBlockAtCursor: (blockMarkdown: string) => void;
}

function BoundaryEditorHarness({
  initialDoc,
  initialCursor = 0,
  vaultRoot = "C:\\Vaults\\InkMD-Estudos",
  onNavigateWikilink,
  onExposeController,
}: {
  initialDoc: string;
  initialCursor?: number;
  vaultRoot?: string;
  onNavigateWikilink?: (relPath: string) => void;
  onExposeController?: (ctrl: BoundaryEditorController) => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;

    const clamped = Math.max(0, Math.min(initialCursor, initialDoc.length));
    const view = new EditorView({
      state: EditorState.create({
        doc: initialDoc,
        selection: EditorSelection.cursor(clamped),
        extensions: [
          markdown(),
          history(),
          createBoundaryLivePreviewField({ vaultRoot, onNavigateWikilink }),
        ],
      }),
      parent,
    });
    viewRef.current = view;

    onExposeController?.({
      getView: () => viewRef.current,
      insertBlockAtCursor: (blockMarkdown: string) => {
        const currentView = viewRef.current;
        if (!currentView) return;
        const pos = currentView.state.selection.main.head;
        const { insert, cursorEnd } = computeBoundaryBlockInsert(
          currentView.state.doc.toString(),
          pos,
          blockMarkdown,
        );
        currentView.dispatch({
          changes: { from: pos, to: pos, insert },
          selection: EditorSelection.cursor(cursorEnd),
        });
      },
    });

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAction = (action: BoundaryTouchAction) => {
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
    const selected = view.state.sliceDoc(from, to);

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

    if (action === "[[]]") {
      const insert = selected ? `[[${selected}]]` : "[[]]";
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(
          selected ? from + insert.length : from + 2,
        ),
      });
      return;
    }

    if (action === "$ $") {
      const insert = selected ? `$${selected}$` : "$$";
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(
          selected ? from + insert.length : from + 1,
        ),
      });
      return;
    }

    if (action === "$$ $$") {
      const { insert, cursorEnd } = computeBoundaryBlockInsert(
        view.state.doc.toString(),
        from,
        "$$\n\n$$",
      );
      view.dispatch({
        changes: { from, to, insert },
        selection: EditorSelection.cursor(cursorEnd),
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

    const simpleMap: Partial<Record<BoundaryTouchAction, string>> = {
      H1: "# ",
      H2: "## ",
      "- ": "- ",
      "^{}": "^{}",
      "_{}": "_{}",
      "\\sqrt{}": "\\sqrt{}",
      "=": "=",
      Space: " ",
      Enter: "\n",
    };
    const snippet = simpleMap[action] ?? "";
    view.dispatch({
      changes: { from, to, insert: snippet },
      selection: EditorSelection.cursor(from + snippet.length),
    });
  };

  return (
    <div className="inkmd-editor-harness">
      <div
        role="toolbar"
        aria-label="Barra auxiliar de toque"
        data-testid="touch-toolbar"
      >
        {BOUNDARY_TOUCH_ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            className="touch-target"
            data-testid={`touch-btn-${action}`}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => handleAction(action)}
          >
            {action}
          </button>
        ))}
      </div>
      <div ref={hostRef} className="selectable-text" data-testid="cm-host" />
    </div>
  );
}

function BoundaryShellWithEditor({
  initialViewMode = "split",
  initialSplitRatio = 0.5,
  initialDoc = "",
  initialCursor = 0,
  onNavigateWikilink,
  onExposeController,
}: {
  initialViewMode?: ViewMode;
  initialSplitRatio?: number;
  initialDoc?: string;
  initialCursor?: number;
  onNavigateWikilink?: (relPath: string) => void;
  onExposeController?: (ctrl: BoundaryEditorController) => void;
}) {
  const [viewMode, setViewMode] = useState<ViewMode>(initialViewMode);
  const [splitRatio, setSplitRatio] = useState<number>(initialSplitRatio);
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
        editorSlot={
          <BoundaryEditorHarness
            initialDoc={initialDoc}
            initialCursor={initialCursor}
            onNavigateWikilink={onNavigateWikilink}
            onExposeController={onExposeController}
          />
        }
      />
    </ThemeProvider>
  );
}

// ---------------------------------------------------------------------------
// Tier 2 Suite: Boundary & Corner Cases (36 tests = 6 per RF)
// ---------------------------------------------------------------------------

describe("Tier 2 E2E Boundaries — Editor, Live Preview, Touch Toolbar, Vault, Search & Themes (RF-09..RF-14)", () => {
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
    vi.restoreAllMocks();
    resetStrokeIdSeq();
  });

  // =========================================================================
  // RF-09 Boundaries (6 tests)
  // =========================================================================
  describe("RF-09 Boundaries", () => {
    it("RF-09-B1: splitter drag far left clamps strictly to 0.2 (20% / 80%)", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      mockElementRect(divider.parentElement!, {
        left: 0,
        top: 0,
        width: 1000,
        height: 600,
      });

      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 1,
          pointerType: "pen",
          clientX: 500,
          clientY: 200,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointermove", {
          pointerId: 1,
          pointerType: "pen",
          clientX: -100,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerup", {
          pointerId: 1,
          pointerType: "pen",
          clientX: 0,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );

      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("20%");
      expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("80%");
      expectAttr(divider, "aria-valuenow", "20");
    });

    it("RF-09-B2: splitter drag far right clamps strictly to 0.8 (80% / 20%)", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      mockElementRect(divider.parentElement!, {
        left: 0,
        top: 0,
        width: 1000,
        height: 600,
      });

      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 2,
          pointerType: "pen",
          clientX: 500,
          clientY: 200,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointermove", {
          pointerId: 2,
          pointerType: "pen",
          clientX: 1500,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerup", {
          pointerId: 2,
          pointerType: "pen",
          clientX: 1000,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );

      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("80%");
      expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("20%");
      expectAttr(divider, "aria-valuenow", "80");
    });

    it("RF-09-B3: keyboard ArrowLeft at 20% and ArrowRight at 80% never breach [20, 80] bounds", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");

      for (let i = 0; i < 10; i += 1) {
        pressShortcut(divider, "ArrowLeft");
      }
      expectAttr(divider, "aria-valuenow", "20");

      for (let i = 0; i < 20; i += 1) {
        pressShortcut(divider, "ArrowRight");
      }
      expectAttr(divider, "aria-valuenow", "80");
    });

    it("RF-09-B4: dragging splitter when workspace width === 0 safely no-ops without NaN% or Infinity%", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      mockElementRect(divider.parentElement!, {
        left: 0,
        top: 0,
        width: 0,
        height: 600,
      });

      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 4,
          pointerType: "pen",
          clientX: 100,
          clientY: 200,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointermove", {
          pointerId: 4,
          pointerType: "pen",
          clientX: 300,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerup", {
          pointerId: 4,
          pointerType: "pen",
          clientX: 300,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );

      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("50%");
      expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("50%");
      expectAttr(divider, "aria-valuenow", "50");
    });

    it("RF-09-B5: mismatched pointerId is ignored and pointercancel clears data-dragging and releases capture", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      mockElementRect(divider.parentElement!, {
        left: 0,
        top: 0,
        width: 1000,
        height: 600,
      });

      fireEvent(
        divider,
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 7,
          pointerType: "pen",
          clientX: 500,
          clientY: 200,
          pressure: 0.5,
          button: 0,
          buttons: 1,
          isPrimary: true,
        }),
      );
      expectAttr(divider, "data-dragging", "true");
      expect(divider.hasPointerCapture(7)).toBe(true);

      // Mismatched pointerId 99 must be ignored
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointermove", {
          pointerId: 99,
          pointerType: "pen",
          clientX: 780,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      expectAttr(divider, "aria-valuenow", "50");

      // pointercancel on active pointerId 7 resets dragging & releases capture
      fireEvent(
        divider,
        createSyntheticPointerEvent("pointercancel", {
          pointerId: 7,
          pointerType: "pen",
          clientX: 500,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );
      expectAttr(divider, "data-dragging", "false");
      expect(divider.hasPointerCapture(7)).toBe(false);
    });

    it("RF-09-B6: rapid view mode switches preserve custom clamped ratio (0.72) and sidebar collapsed state", async () => {
      mounted = await renderInkMdApp();
      const divider = screen.getByTestId("split-divider");
      mockElementRect(divider.parentElement!, {
        left: 0,
        top: 0,
        width: 1000,
        height: 600,
      });

      // Collapse sidebar
      fireEvent.click(screen.getByTestId("toggle-sidebar-btn"));
      expect(screen.queryByTestId("vault-sidebar")).toBeNull();

      // Drag to 72%
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerdown", {
          pointerId: 8,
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
          pointerId: 8,
          pointerType: "pen",
          clientX: 720,
          clientY: 200,
          pressure: 0.5,
          button: -1,
          buttons: 1,
          isPrimary: true,
        }),
      );
      divider.dispatchEvent(
        createSyntheticPointerEvent("pointerup", {
          pointerId: 8,
          pointerType: "pen",
          clientX: 720,
          clientY: 200,
          pressure: 0,
          button: 0,
          buttons: 0,
          isPrimary: true,
        }),
      );

      // Rapid switches: split -> canvas -> editor -> split
      fireEvent.click(screen.getByTestId("mode-canvas-btn"));
      fireEvent.click(screen.getByTestId("mode-editor-btn"));
      fireEvent.click(screen.getByTestId("mode-split-btn"));

      expect(screen.queryByTestId("vault-sidebar")).toBeNull();
      expectAttr(screen.getByTestId("split-divider"), "aria-valuenow", "72");
      expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("72%");
    });
  });

  // =========================================================================
  // RF-10 Boundaries (6 tests)
  // =========================================================================
  describe("RF-10 Boundaries", () => {
    it("RF-10-B1: empty note mounts CodeMirror 6 with 1 empty line and zero errors/widgets", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      render(
        <BoundaryShellWithEditor
          initialDoc={EMPTY_MARKDOWN_NOTE.markdown}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      await waitForAnimationFrame();

      const view = ctrl!.getView()!;
      expect(view.state.doc.lines).toBe(1);
      expect(view.state.doc.toString()).toBe("");
      const editorPane = screen.getByTestId("editor-pane");
      expect(editorPane.querySelectorAll(".katex, .katex-error")).toHaveLength(0);
    });

    it("RF-10-B2: malformed/unbalanced LaTeX samples render .katex-error via throwOnError: false without crashing", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      const doc = `${UNBALANCED_LATEX_SAMPLES[0]
        .replace(/^/, "$")
        .replace(/$/, "$")}\n\n$${UNBALANCED_LATEX_SAMPLES[3]}$$\n\nFim`;
      render(<BoundaryShellWithEditor initialDoc={doc} initialCursor={doc.length} />);
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const katexErrors = editorPane.querySelectorAll(".katex-error");
      expect(katexErrors.length).toBeGreaterThanOrEqual(2);
    });

    it("RF-10-B3: escaped currency (\\$100) is untouched while cursor inside $a$ reveals only $a$ and leaves $b$ rendered", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      const doc = "Preço \\$100, $a$ $b$ fim";
      render(
        <BoundaryShellWithEditor
          initialDoc={doc}
          initialCursor={0}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      // Initially both $a$ and $b$ render via KaTeX, and \$100 does not
      expect(editorPane.querySelectorAll(".katex")).toHaveLength(2);

      const aPos = doc.indexOf("$a$") + 1;
      ctrl!.getView()!.dispatch({ selection: EditorSelection.cursor(aPos) });
      await waitForAnimationFrame();

      expect(editorPane.querySelectorAll(".katex")).toHaveLength(1);
      expect(editorPane.querySelector(".cm-line")?.textContent).toContain("\\$100");
      expect(editorPane.querySelector(".cm-line")?.textContent).toContain("$a$");
    });

    it("RF-10-B4: unclosed single $ on line 1 does not corrupt subsequent lines or block math $$y^2$$", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      const doc = "Custo $50\nProxima linha\n$$y^2$$\nFim";
      render(<BoundaryShellWithEditor initialDoc={doc} initialCursor={doc.length} />);
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      const displayMath = editorPane.querySelectorAll(".katex-display");
      expect(displayMath).toHaveLength(1);
      expect(editorPane.querySelector(".cm-line")?.textContent).toContain("Custo $50");
    });

    it("RF-10-B5: exact range boundary offsets (from-1, from, to, to+1) verify strict [from, to] cursor-reveal inclusivity", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      const doc = "X $y$ Z";
      const from = doc.indexOf("$y$"); // 2
      const to = from + "$y$".length; // 5

      render(
        <BoundaryShellWithEditor
          initialDoc={doc}
          initialCursor={0}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );
      await waitForAnimationFrame();

      const view = ctrl!.getView()!;
      const editorPane = screen.getByTestId("editor-pane");

      // from - 1 => outside => rendered
      view.dispatch({ selection: EditorSelection.cursor(from - 1) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".katex")).not.toBeNull();

      // from => inclusive => revealed
      view.dispatch({ selection: EditorSelection.cursor(from) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".katex")).toBeNull();

      // to => inclusive => revealed
      view.dispatch({ selection: EditorSelection.cursor(to) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".katex")).toBeNull();

      // to + 1 => outside => rendered
      view.dispatch({ selection: EditorSelection.cursor(to + 1) });
      await waitForAnimationFrame();
      expect(editorPane.querySelector(".katex")).not.toBeNull();
    });

    it("RF-10-B6: broken and traversal SVG embeds render fallback DOM without crashing or leaking unsafe paths", async () => {
      cloudGuard = installCloudAiNetworkGuard();
      standaloneHarness = createTauriIpcHarness();
      const doc = "![[assets/missing.svg]]\n![[../../outside.svg]]\nFim";
      render(<BoundaryShellWithEditor initialDoc={doc} initialCursor={doc.length} />);
      await waitForAnimationFrame();

      const editorPane = screen.getByTestId("editor-pane");
      // Traversal path never creates an <img>
      const errorFallback = editorPane.querySelector(".inkmd-embed-error");
      expect(errorFallback).not.toBeNull();
      expect(errorFallback?.textContent).toContain("bloqueado");

      // Missing asset img handles error event gracefully with fallback message
      const imgs = editorPane.querySelectorAll(".inkmd-embed-widget img");
      expect(imgs).toHaveLength(1);
      expect(imgs[0].getAttribute("src")).not.toContain("outside.svg");
      fireEvent.error(imgs[0]);
      expect(editorPane.querySelector(".inkmd-embed-missing")?.textContent).toContain(
        "assets/missing.svg",
      );
    });
  });

  // =========================================================================
  // RF-11 Boundaries (6 tests)
  // =========================================================================
  describe("RF-11 Boundaries", () => {
    it("RF-11-B1: Backspace on empty doc (offset 0) is a safe no-op and preserves .cm-content focus", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      render(
        <BoundaryShellWithEditor
          initialDoc=""
          initialCursor={0}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      fireEvent.click(screen.getByTestId("touch-btn-Backspace"));
      expect(view.state.doc.toString()).toBe("");
      expect(view.state.selection.main.head).toBe(0);
      expect(document.activeElement).toBe(view.contentDOM);
    });

    it("RF-11-B2: Undo / Redo with empty history stack is a safe no-op", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      render(
        <BoundaryShellWithEditor
          initialDoc="Inicial"
          initialCursor={7}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      fireEvent.click(screen.getByTestId("touch-btn-Undo"));
      expect(view.state.doc.toString()).toBe("Inicial");
      fireEvent.click(screen.getByTestId("touch-btn-Redo"));
      expect(view.state.doc.toString()).toBe("Inicial");
    });

    it("RF-11-B3: non-empty selection wrapped with $ $ or [[]] preserves accented UTF-8 characters", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      const doc = "Equação x + y fim";
      render(
        <BoundaryShellWithEditor
          initialDoc={doc}
          initialCursor={0}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      const exprStart = doc.indexOf("x + y");
      view.dispatch({
        selection: EditorSelection.range(exprStart, exprStart + 5),
      });
      fireEvent.click(screen.getByTestId("touch-btn-$ $"));
      expect(view.state.doc.toString()).toBe("Equação $x + y$ fim");

      view.dispatch({
        selection: EditorSelection.range(0, 7), // "Equação"
      });
      fireEvent.click(screen.getByTestId("touch-btn-[[]]"));
      expect(view.state.doc.toString()).toBe("[[Equação]] $x + y$ fim");
    });

    it("RF-11-B4: all Touch Toolbar buttons remain >= 44x44px across Split (20% and 50%) and Markdown (100%) modes", () => {
      cloudGuard = installCloudAiNetworkGuard();
      const { rerender } = render(
        <BoundaryShellWithEditor initialViewMode="split" initialSplitRatio={0.2} />,
      );

      const checkAllButtons = () => {
        const buttons = screen
          .getByTestId("touch-toolbar")
          .querySelectorAll("button");
        expect(buttons).toHaveLength(16);
        for (const btn of Array.from(buttons)) {
          assertTouchTargetSize(btn, 44);
        }
      };

      checkAllButtons();
      fireEvent.click(screen.getByTestId("mode-editor-btn"));
      expectPressed(screen.getByTestId("mode-editor-btn"), true);
      checkAllButtons();

      rerender(
        <BoundaryShellWithEditor initialViewMode="split" initialSplitRatio={0.5} />,
      );
      checkAllButtons();
    });

    it("RF-11-B5: block insertion mid-line auto-pads \\n\\n, whereas empty-line insertion avoids triple/quadruple blank lines", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      render(
        <BoundaryShellWithEditor
          initialDoc="abc def"
          initialCursor={3}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      ctrl!.insertBlockAtCursor("![[assets/diag.svg]]");
      expect(view.state.doc.toString()).toBe(
        "abc\n\n![[assets/diag.svg]]\n\n def",
      );

      // Now place cursor on an already-empty line
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "topo\n\nbase" },
        selection: EditorSelection.cursor(5),
      });
      ctrl!.insertBlockAtCursor("$$\nx^2\n$$");
      const result = view.state.doc.toString();
      expect(result).toBe("topo\n$$\nx^2\n$$\nbase");
      expect(result).not.toContain("\n\n\n");
    });

    it("RF-11-B6: Undo after Touch Toolbar snippet insertion (\\frac{}{}) atomically reverts snippet and keeps focus", () => {
      cloudGuard = installCloudAiNetworkGuard();
      let ctrl: BoundaryEditorController | null = null;
      render(
        <BoundaryShellWithEditor
          initialDoc="y = "
          initialCursor={4}
          onExposeController={(c) => {
            ctrl = c;
          }}
        />,
      );

      const view = ctrl!.getView()!;
      view.focus();
      fireEvent.click(screen.getByTestId("touch-btn-\\frac{}{}"));
      expect(view.state.doc.toString()).toBe("y = \\frac{}{}");

      fireEvent.click(screen.getByTestId("touch-btn-Undo"));
      expect(view.state.doc.toString()).toBe("y = ");
      expect(document.activeElement).toBe(view.contentDOM);
    });
  });

  // =========================================================================
  // RF-12 Boundaries (6 tests)
  // =========================================================================
  describe("RF-12 Boundaries", () => {
    it("RF-12-B1: rejects all PATH_TRAVERSAL_VECTORS + URL-encoded & double-encoded vectors across all path-taking IPC commands", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const allVectors = [
        ...PATH_TRAVERSAL_VECTORS,
        "%2e%2e/secrets.md",
        "..%2fsecrets.md",
        "%2e/note.md",
        "a%5C..%5Cb.md",
        "%252e%252e/secrets.md",
        "bad\0.md",
      ];

      for (const bad of allVectors) {
        await expect(loadNote(bad)).rejects.toThrow();
        await expect(saveMarkdown(bad, "# x")).rejects.toThrow();
        await expect(saveSidecar(bad, makeSidecar("Boas-Vindas.md"))).rejects.toThrow();
        await expect(createNote(bad)).rejects.toThrow();
        await expect(createFolder(bad)).rejects.toThrow();
        await expect(renameEntry(bad, "Safe.md")).rejects.toThrow();
        await expect(renameEntry("Boas-Vindas.md", bad)).rejects.toThrow();
        await expect(deleteEntry(bad)).rejects.toThrow();
        await expect(saveSvgAsset(bad, "<svg/>")).rejects.toThrow();
      }
    });

    it("RF-12-B2: corrupt .ink.json (MALFORMED_SIDECAR_JSON) causes load_note to reject while leaving .md untouched", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const beforeMarkdown = standaloneHarness
        .getState()
        .notes.get("Boas-Vindas.md")?.markdown;
      standaloneHarness.injectCorruptSidecar(
        "Boas-Vindas.md",
        MALFORMED_SIDECAR_JSON,
      );

      await expect(loadNote("Boas-Vindas.md")).rejects.toThrow();
      expect(
        standaloneHarness.getState().notes.get("Boas-Vindas.md")?.markdown,
      ).toBe(beforeMarkdown);
    });

    it("RF-12-B3: path collisions & folder self-nesting reject and leave prior notes & sidecars untouched", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createHomonymVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await expect(createNote("Notas")).rejects.toThrow(/Colisão/);
      await expect(createFolder("Notas/Resumo.md")).rejects.toThrow(/Colisão/);
      await expect(renameEntry("Notas", "Notas/Sub")).rejects.toThrow(
        /dentro de si mesma/,
      );
      await expect(renameEntry("Notas", "Notas")).rejects.toThrow(
        /dentro de si mesma/,
      );
      await expect(renameEntry("Notas", "Projeto")).rejects.toThrow(
        /Destino já existe/,
      );

      const state = standaloneHarness.getState();
      expect(state.notes.has("Notas/Resumo.md")).toBe(true);
      expect(state.notes.has("Projeto/Resumo.md")).toBe(true);
      expect(state.sidecars.has(".inkmd/strokes/Notas__Resumo.ink.json")).toBe(
        true,
      );
    });

    it("RF-12-B4: deeply nested note A/B/C/D/E/Deep.md encodes sidecar and survives rename_entry + delete_entry", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createNote("A/B/C/D/E/Deep.md");
      await saveSidecar(
        "A/B/C/D/E/Deep.md",
        makeSidecar("A/B/C/D/E/Deep.md", {
          strokes: makeTextLineStrokes("deep"),
        }),
      );
      expect(
        standaloneHarness
          .getState()
          .sidecars.has(".inkmd/strokes/A__B__C__D__E__Deep.ink.json"),
      ).toBe(true);

      await renameEntry("A/B/C/D/E/Deep.md", "A/B/C/D/E/RenamedDeep.md");
      expect(
        standaloneHarness
          .getState()
          .sidecars.has(".inkmd/strokes/A__B__C__D__E__Deep.ink.json"),
      ).toBe(false);
      expect(
        standaloneHarness
          .getState()
          .sidecars.has(".inkmd/strokes/A__B__C__D__E__RenamedDeep.ink.json"),
      ).toBe(true);

      await deleteEntry("A/B/C/D/E/RenamedDeep.md");
      expect(
        standaloneHarness
          .getState()
          .sidecars.has(".inkmd/strokes/A__B__C__D__E__RenamedDeep.ink.json"),
      ).toBe(false);
    });

    it("RF-12-B5: empty/whitespace save_svg_asset and snake_case IPC arguments are rejected", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await expect(saveSvgAsset("Boas-Vindas.md", "")).rejects.toThrow();
      await expect(saveSvgAsset("Boas-Vindas.md", "   \n  ")).rejects.toThrow();

      await expect(
        invoke("load_note", { rel_path: "Boas-Vindas.md" }),
      ).rejects.toThrow(/snake_case/);
      await expect(
        invoke("rename_entry", {
          old_rel_path: "Boas-Vindas.md",
          new_rel_path: "Outro.md",
        }),
      ).rejects.toThrow(/snake_case/);
      await expect(
        invoke("save_svg_asset", {
          note_rel_path: "Boas-Vindas.md",
          svg_content: "<svg/>",
        }),
      ).rejects.toThrow(/snake_case/);
    });

    it("RF-12-B6: fault injection on save_markdown rejects cleanly without corrupting previous markdown, and retry succeeds", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const original = (await loadNote("Boas-Vindas.md")).markdown;
      standaloneHarness.setFault("save_markdown", "EIO: disk full");
      await expect(saveMarkdown("Boas-Vindas.md", "# Corrupted")).rejects.toThrow(
        "EIO: disk full",
      );
      expect((await loadNote("Boas-Vindas.md")).markdown).toBe(original);

      standaloneHarness.setFault("save_markdown", null);
      await saveMarkdown("Boas-Vindas.md", "# Atualizado");
      expect((await loadNote("Boas-Vindas.md")).markdown).toBe("# Atualizado");
    });
  });

  // =========================================================================
  // RF-13 Boundaries (6 tests)
  // =========================================================================
  describe("RF-13 Boundaries", () => {
    it("RF-13-B1: search_vault empty/whitespace and non-matching queries return []", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      expect(await searchVault("")).toEqual([]);
      expect(await searchVault("   \t\n  ")).toEqual([]);
      expect(await searchVault("TermoTotalmenteInexistenteXYZ")).toEqual([]);
    });

    it("RF-13-B2: vault with 65 matching notes caps search_vault strictly at 50 hits with title-first ranking", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      for (let i = 1; i <= 60; i += 1) {
        const rel = `Lote/Nota-${String(i).padStart(2, "0")}.md`;
        await createNote(rel);
        await saveMarkdown(rel, `Linha com marcador alvo-unico #${i}`);
      }
      for (let j = 1; j <= 5; j += 1) {
        const rel = `Lote/Titulo-alvo-unico-${j}.md`;
        await createNote(rel);
        await saveMarkdown(rel, "Conteúdo genérico");
      }

      const hits = await searchVault("alvo-unico");
      expect(hits).toHaveLength(50);
      // Title hits appear first without lineNumber
      for (let idx = 0; idx < 5; idx += 1) {
        expect(hits[idx].title).toContain("Titulo-alvo-unico");
        expect(hits[idx].lineNumber).toBeUndefined();
      }
    });

    it("RF-13-B3: literal regex-metacharacter queries (C++, $E = mc^2$, [1], \\frac) match safely", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createNote("Special.md");
      await saveMarkdown(
        "Special.md",
        "Linguagem C++ e $E = mc^2$ ref [1] e \\frac{1}{2}",
      );

      for (const query of ["C++", "$E = mc^2$", "[1]", "\\frac"]) {
        const hits = await searchVault(query);
        expect(hits.some((h) => h.relPath === "Special.md")).toBe(true);
      }
    });

    it("RF-13-B4: wikilink target with heading and alias ([[Calculo-I/Limites#Definição|Limite]]) resolves base note path", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      const navigated: string[] = [];
      const doc = "Veja [[Calculo-I/Limites#Definição|Limite]]\n\nFim";
      render(
        <BoundaryShellWithEditor
          initialDoc={doc}
          initialCursor={doc.length}
          onNavigateWikilink={(relPath) => {
            navigated.push(relPath);
          }}
        />,
      );
      await waitForAnimationFrame();

      const pill = screen.getByRole("button", { name: "Limite" });
      fireEvent.click(pill);
      expect(navigated).toEqual(["Calculo-I/Limites.md"]);

      const loaded = await loadNote(navigated[0]);
      expect(loaded.relPath).toBe("Calculo-I/Limites.md");
    });

    it("RF-13-B5: dynamic homonym resolution updates list_wikilink_targets() after deleting duplicate basename", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createHomonymVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      expect(await listWikilinkTargets()).toEqual([
        "Indice",
        "Notas/Resumo",
        "Projeto/Resumo",
      ]);

      await deleteEntry("Projeto/Resumo.md");
      expect(await listWikilinkTargets()).toEqual(["Indice", "Resumo"]);
    });

    it("RF-13-B6: note containing query on 5 different lines emits only 1 SearchHit with the first matching lineNumber", async () => {
      standaloneHarness = createTauriIpcHarness({
        vaultFixture: createCalculusVaultFixture(),
      });
      cloudGuard = installCloudAiNetworkGuard();

      await createNote("MultiLinha.md");
      await saveMarkdown(
        "MultiLinha.md",
        [
          "# Título Neutro",
          "Linha dois",
          "Primeira ocorrência de Vetor",
          "Segunda ocorrência de Vetor",
          "Terceira ocorrência de Vetor",
          "Quarta ocorrência de Vetor",
          "Quinta ocorrência de Vetor",
        ].join("\n"),
      );

      const hits = await searchVault("Vetor");
      expect(hits).toHaveLength(1);
      expect(hits[0].relPath).toBe("MultiLinha.md");
      expect(hits[0].lineNumber).toBe(3);
      expect(hits[0].snippet).toBe("Primeira ocorrência de Vetor");
    });
  });

  // =========================================================================
  // RF-14 Boundaries (6 tests)
  // =========================================================================
  describe("RF-14 Boundaries", () => {
    it("RF-14-B1: invalid localStorage['inkmd:theme'] values safely fall back to 'light'", async () => {
      for (const invalidVal of ["sepia", "", "DARK"]) {
        mounted = await renderInkMdApp();
        mounted.renderResult.unmount();
        window.localStorage.setItem("inkmd:theme", invalidVal);
        const res = render(
          <ThemeProvider>
            <span data-testid="probe">ok</span>
          </ThemeProvider>,
        );
        expect(document.documentElement.getAttribute("data-theme")).toBe("light");
        res.unmount();
        mounted.cleanupApp();
        mounted = null;
      }
    });

    it("RF-14-B2: throwing localStorage does not crash ThemeProvider or prevent toggling", () => {
      cloudGuard = installCloudAiNetworkGuard();
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Blocked", "SecurityError");
      });

      render(<BoundaryShellWithEditor />);
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");

      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    });

    it("RF-14-B3: whitespace openVault throws without overwriting appConfigJson, and canceled dialog leaves vaultOpened === false", async () => {
      mounted = await renderInkMdApp({
        ipc: {
          vaultFixture: createCalculusVaultFixture(),
          dialogSelection: null,
        },
      });

      fireEvent.click(screen.getByTestId("open-vault-btn"));
      await new Promise((r) => setTimeout(r, 20));
      expect(mounted.harness!.getState().vaultOpened).toBe(false);
      expect(mounted.harness!.getState().appConfigJson.lastVaultPath).toBeNull();

      await openVault("C:\\Vaults\\InkMD-Estudos");
      await expect(openVault("   ")).rejects.toThrow();
      expect(mounted.harness!.getState().appConfigJson.lastVaultPath).toBe(
        "C:\\Vaults\\InkMD-Estudos",
      );
    });

    it("RF-14-B4: ThemeProvider precedence & DOM outputs hold under conflicting OS matchMedia preference, while matchMedia tracks theme consistency", async () => {
      // 1. Conflicting OS preference: OS reports dark, but localStorage is unset -> ThemeProvider defaults to 'light'
      const matchMediaSpy = vi
        .spyOn(window, "matchMedia")
        .mockImplementation((query: string) => ({
          matches: query.includes("prefers-color-scheme: dark"),
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
          addEventListener: () => {},
          removeEventListener: () => {},
          dispatchEvent: () => false,
        }));

      mounted = await renderInkMdApp();
      expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(
        true,
      );
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");
      expect(window.localStorage.getItem("inkmd:theme")).toBe("light");
      expectAttr(
        screen.getByTestId("toggle-theme-btn"),
        "aria-label",
        "Mudar para tema escuro",
      );

      // 2. Toggling updates DOM, localStorage, and aria-label even when OS matchMedia conflicts (reports light)
      matchMediaSpy.mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }));
      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(
        false,
      );
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");
      expectAttr(
        screen.getByTestId("toggle-theme-btn"),
        "aria-label",
        "Mudar para tema claro",
      );

      // 3. Explicit ThemeProvider initialTheme prop overrides conflicting localStorage ('dark') and OS matchMedia (false)
      mounted.renderResult.unmount();
      const overrideRes = render(
        <ThemeProvider initialTheme="light">
          <span data-testid="theme-override-probe">ok</span>
        </ThemeProvider>,
      );
      expect(document.documentElement.getAttribute("data-theme")).toBe("light");
      expect(document.documentElement.style.colorScheme).toBe("light");
      expect(window.localStorage.getItem("inkmd:theme")).toBe("light");
      overrideRes.unmount();

      // 4. Restore default matchMedia polyfill and verify consistency across toggle
      matchMediaSpy.mockRestore();
      mounted.cleanupApp();
      mounted = await renderInkMdApp();
      expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(
        false,
      );
      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(
        true,
      );
    });

    it("RF-14-B5: user-select isolation remains enforced across theme toggles (.app-chrome none vs .cm-editor/.selectable-text text)", () => {
      cloudGuard = installCloudAiNetworkGuard();
      render(<BoundaryShellWithEditor initialDoc="Texto selecionável" />);

      const header = document.querySelector(".app-topbar")!;
      const editorHost = screen.getByTestId("cm-host");
      expect(header.className).toContain("app-chrome");
      expect(editorHost.className).toContain("selectable-text");
      expect(window.getComputedStyle(header).userSelect).toBe("none");
      expect(window.getComputedStyle(editorHost).userSelect).toBe("text");

      fireEvent.click(screen.getByTestId("toggle-theme-btn"));
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(window.getComputedStyle(header).userSelect).toBe("none");
      expect(window.getComputedStyle(editorHost).userSelect).toBe("text");
    });

    it("RF-14-B6: rapid 5x theme toggle sequence leaves data-theme, colorScheme, localStorage, and aria-label consistent", async () => {
      mounted = await renderInkMdApp();
      const btn = screen.getByTestId("toggle-theme-btn");

      for (let i = 0; i < 5; i += 1) {
        fireEvent.click(btn);
      }

      // 5 toggles from light -> dark
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");
      expectAttr(btn, "aria-label", "Mudar para tema claro");
    });
  });
});
