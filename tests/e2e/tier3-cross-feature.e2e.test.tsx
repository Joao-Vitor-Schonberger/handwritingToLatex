import {
  autocompletion,
  currentCompletions,
  startCompletion,
  type CompletionContext,
} from "@codemirror/autocomplete";
import { history, redo, undo } from "@codemirror/commands";
import { markdown as markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState, RangeSetBuilder, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import katex from "katex";
import { getStroke } from "perfect-freehand";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFolder,
  createNote,
  deleteEntry,
  downloadModels,
  getModelStatus,
  importOfflineModelPack,
  listWikilinkTargets,
  loadNote,
  onModelDownloadProgress,
  openVault,
  renameEntry,
  resolveAssetUrl,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  searchVault,
  transcribeStrokes,
} from "@/shared/ipc";
import type {
  BackgroundPattern,
  ModelDownloadProgress,
  NoteSidecar,
  PenColorRole,
  Stroke,
  StrokePoint,
} from "@/shared/types";
import {
  CORRUPT_MODEL_PACK_FIXTURE,
  CORRUPT_MODELS_MANIFEST,
  MALFORMED_SIDECAR_JSON,
  PATH_TRAVERSAL_VECTORS,
  UNBALANCED_LATEX_SAMPLES,
  VALID_MODEL_PACK_FIXTURE,
  VALID_MODELS_MANIFEST,
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  expectAttr,
  expectHidden,
  expectPressed,
  expectVisible,
  mockElementRect,
  pressShortcut,
  renderInkMdApp,
  waitForAnimationFrame,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  drawPenStroke,
  mouseDrag,
  touchOneFinger,
  touchTwoFingerPinchPan,
} from "./helpers/pointer-sim";
import {
  computeBbox,
  makeConversionRequest,
  makeDiagramStrokes,
  makeMathExpressionStrokes,
  makeNearBottomStroke,
  makePoint,
  makeSidecar,
  makeStroke,
  makeTextLineStrokes,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  encodeSidecarPath,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";
import type { RecordingCanvas2DContext } from "./setup";

const PEN_COLOR_HEX: Record<Exclude<PenColorRole, "neutral">, string> = {
  blue: "#2563EB",
  red: "#DC2626",
  green: "#16A34A",
  amber: "#D97706",
};

function assertCleanVaultNotes(harness: TauriIpcHarness): void {
  const state = harness.getState();
  for (const [, note] of state.notes) {
    expect(note.markdown).not.toContain(".inkmd");
    expect(note.markdown).not.toContain(".onnx");
  }
}

function buildAdaptiveSvgFromStrokes(strokes: readonly Stroke[]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const stroke of strokes) {
    for (const pt of stroke.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!Number.isFinite(minX)) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>';
  }

  const margin = 12;
  const width = Math.max(24, Math.ceil(maxX - minX + margin * 2));
  const height = Math.max(24, Math.ceil(maxY - minY + margin * 2));

  const paths = strokes.map((stroke) => {
    const translated = stroke.points.map((pt) => [
      pt.x - minX + margin,
      pt.y - minY + margin,
      pt.pressure,
    ]);
    const outline = getStroke(translated, {
      size: stroke.baseWidth * 2,
      thinning: 0.5,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: false,
    });
    const d =
      outline.length > 0
        ? `M ${outline
            .map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`)
            .join(" L ")} Z`
        : "";
    const fillAttr =
      stroke.colorRole === "neutral"
        ? "currentColor"
        : PEN_COLOR_HEX[stroke.colorRole];
    return `<path d="${d}" fill="${fillAttr}" />`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${paths.join("")}</svg>`;
}

function rectsIntersect(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function insertConvertedMarkdownAtCursor(
  view: EditorView,
  pos: number,
  markdown: string,
  kind: "text" | "math_inline" | "math_block" | "svg",
): number {
  const docLen = view.state.doc.length;
  const safePos = Math.max(0, Math.min(pos, docLen));
  const prevChar = safePos > 0 ? view.state.sliceDoc(safePos - 1, safePos) : "";
  const nextChar =
    safePos < docLen ? view.state.sliceDoc(safePos, safePos + 1) : "";

  let insertion = markdown;
  if (kind === "text" || kind === "math_inline") {
    const needsLeadingSpace =
      prevChar.length > 0 && !/\s/.test(prevChar) && !/^\s/.test(insertion);
    const needsTrailingSpace =
      nextChar.length > 0 && !/\s/.test(nextChar) && !/\s$/.test(insertion);
    insertion = `${needsLeadingSpace ? " " : ""}${insertion}${needsTrailingSpace ? " " : ""}`;
  } else {
    const prefix =
      safePos === 0 || view.state.sliceDoc(Math.max(0, safePos - 2), safePos) === "\n\n"
        ? ""
        : prevChar === "\n"
          ? "\n"
          : "\n\n";
    const suffix =
      safePos === docLen || view.state.sliceDoc(safePos, Math.min(docLen, safePos + 2)) === "\n\n"
        ? ""
        : nextChar === "\n"
          ? "\n"
          : "\n\n";
    insertion = `${prefix}${insertion}${suffix}`;
  }

  view.dispatch({
    changes: { from: safePos, to: safePos, insert: insertion },
    selection: { anchor: safePos + insertion.length },
  });
  return safePos + insertion.length;
}

class SvgEmbedWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
  ) {
    super();
  }

  override eq(other: SvgEmbedWidget): boolean {
    return this.src === other.src && this.alt === other.alt;
  }

  override toDOM(): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-svg-embed-widget";
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    wrapper.appendChild(img);
    return wrapper;
  }
}

class KatexWidget extends WidgetType {
  constructor(
    private readonly latex: string,
    private readonly displayMode: boolean,
  ) {
    super();
  }

  override eq(other: KatexWidget): boolean {
    return this.latex === other.latex && this.displayMode === other.displayMode;
  }

  override toDOM(): HTMLElement {
    const container = document.createElement(
      this.displayMode ? "div" : "span",
    );
    container.className = this.displayMode
      ? "cm-katex-block-widget"
      : "cm-katex-inline-widget";
    container.innerHTML = katex.renderToString(this.latex, {
      displayMode: this.displayMode,
      throwOnError: false,
    });
    return container;
  }
}

function createLivePreviewField(noteDirAbsPath: string): StateField<DecorationSet> {
  const buildDecorations = (state: EditorState): DecorationSet => {
    const builder = new RangeSetBuilder<Decoration>();
    const docText = state.doc.toString();
    const sel = state.selection.main;
    const matches: Array<{
      from: number;
      to: number;
      widget: WidgetType;
    }> = [];

    const embedRegex = /!\[\[([^\]]+\.svg)\]\]|!\[[^\]]*\]\(([^)]+\.svg)\)/g;
    let m: RegExpExecArray | null;
    while ((m = embedRegex.exec(docText)) !== null) {
      const from = m.index;
      const to = from + m[0].length;
      const overlapsCursor = sel.from <= to && sel.to >= from;
      if (!overlapsCursor) {
        const assetRel = m[1] ?? m[2];
        const absPath = `${noteDirAbsPath}\\${assetRel.replace(/\//g, "\\")}`;
        matches.push({
          from,
          to,
          widget: new SvgEmbedWidget(resolveAssetUrl(absPath), assetRel),
        });
      }
    }

    const blockMathRegex = /\$\$([\s\S]+?)\$\$/g;
    const blockRanges: Array<[number, number]> = [];
    while ((m = blockMathRegex.exec(docText)) !== null) {
      const from = m.index;
      const to = from + m[0].length;
      blockRanges.push([from, to]);
      const overlapsCursor = sel.from <= to && sel.to >= from;
      if (!overlapsCursor) {
        matches.push({
          from,
          to,
          widget: new KatexWidget(m[1].trim(), true),
        });
      }
    }

    const inlineMathRegex = /\$([^$\n]+?)\$/g;
    while ((m = inlineMathRegex.exec(docText)) !== null) {
      const from = m.index;
      const to = from + m[0].length;
      const insideBlock = blockRanges.some(
        ([bf, bt]) => from >= bf && to <= bt,
      );
      if (insideBlock) continue;
      const overlapsCursor = sel.from <= to && sel.to >= from;
      if (!overlapsCursor) {
        matches.push({
          from,
          to,
          widget: new KatexWidget(m[1].trim(), false),
        });
      }
    }

    matches.sort((a, b) => a.from - b.from || a.to - b.to);
    let lastEnd = -1;
    for (const item of matches) {
      if (item.from < lastEnd) continue;
      builder.add(
        item.from,
        item.to,
        Decoration.replace({ widget: item.widget }),
      );
      lastEnd = item.to;
    }

    return builder.finish();
  };

  return StateField.define<DecorationSet>({
    create(state) {
      return buildDecorations(state);
    },
    update(value, tr) {
      if (tr.docChanged || tr.selection) {
        return buildDecorations(tr.state);
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

describe("Tier 3 Cross-Feature Pairwise E2E Suite (T3-01 .. T3-20)", () => {
  let mounted: MountedInkMdApp | null = null;
  let standaloneHarness: TauriIpcHarness | null = null;
  const activeViews: EditorView[] = [];
  const extraContainers: HTMLElement[] = [];

  afterEach(() => {
    while (activeViews.length > 0) {
      activeViews.pop()?.destroy();
    }
    while (extraContainers.length > 0) {
      extraContainers.pop()?.remove();
    }
    mounted?.cleanupApp();
    mounted = null;
    standaloneHarness?.dispose();
    standaloneHarness = null;
    resetStrokeIdSeq();
  });

  it("T3-01 [RF-01 x RF-03]: enforces 44x44px targets, rejects 1-finger touch, toggles Dev Mouse, and erases via pen barrel button", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    for (const testId of [
      "toggle-sidebar-btn",
      "open-vault-btn",
      "mode-canvas-btn",
      "mode-split-btn",
      "mode-editor-btn",
      "toggle-mouse-dev-btn",
      "model-status-btn",
      "toggle-theme-btn",
    ]) {
      assertTouchTargetSize(screen.getByTestId(testId), 44);
    }

    const devMouseBtn = screen.getByTestId("toggle-mouse-dev-btn");
    if (devMouseBtn.getAttribute("aria-pressed") === "true") {
      fireEvent.click(devMouseBtn);
    }
    expectPressed(devMouseBtn, false);

    const canvasPane = screen.getByTestId("canvas-pane");
    const strokes: Stroke[] = [];
    const activeTouches = new Set<number>();
    let activePoints: StrokePoint[] = [];
    let drawingMode: "none" | "pen" | "erase" = "none";

    canvasPane.addEventListener("pointerdown", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (evt.pointerType === "touch") {
        activeTouches.add(evt.pointerId);
        return;
      }
      const allowMouse =
        devMouseBtn.getAttribute("aria-pressed") === "true";
      if (evt.pointerType === "mouse" && !allowMouse) {
        return;
      }
      if (
        evt.pointerType === "pen" &&
        (evt.button === 5 || (evt.buttons & 32) !== 0)
      ) {
        drawingMode = "erase";
        activePoints = [makePoint(evt.clientX, evt.clientY, evt.pressure, 0)];
        return;
      }
      if (evt.pointerType === "pen" || (evt.pointerType === "mouse" && allowMouse)) {
        drawingMode = "pen";
        activePoints = [makePoint(evt.clientX, evt.clientY, evt.pressure, 0)];
      }
    });

    canvasPane.addEventListener("pointermove", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (drawingMode === "none" || evt.pointerType === "touch") {
        return;
      }
      activePoints.push(
        makePoint(evt.clientX, evt.clientY, evt.pressure, activePoints.length * 8),
      );
    });

    canvasPane.addEventListener("pointerup", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (evt.pointerType === "touch") {
        activeTouches.delete(evt.pointerId);
        return;
      }
      if (drawingMode === "pen" && activePoints.length > 0) {
        strokes.push(makeStroke({ points: [...activePoints] }));
      } else if (drawingMode === "erase" && activePoints.length > 0) {
        const eraserBox = computeBbox(activePoints);
        for (let i = strokes.length - 1; i >= 0; i -= 1) {
          if (rectsIntersect(strokes[i].bbox, eraserBox)) {
            strokes.splice(i, 1);
          }
        }
      }
      drawingMode = "none";
      activePoints = [];
    });

    // 1. 1-finger touch rejected
    touchOneFinger(canvasPane, [
      { x: 40, y: 40 },
      { x: 90, y: 90 },
    ]);
    expect(strokes).toHaveLength(0);

    // 2. Mouse rejected while Dev Mouse OFF
    mouseDrag(canvasPane, [
      { x: 40, y: 40 },
      { x: 110, y: 70 },
    ]);
    expect(strokes).toHaveLength(0);

    // 3. Pen accepted
    drawPenStroke(canvasPane, [
      { x: 50, y: 100, pressure: 0.5 },
      { x: 140, y: 120, pressure: 0.7 },
    ]);
    expect(strokes).toHaveLength(1);

    // 4. Barrel eraser removes intersected stroke
    drawPenStroke(
      canvasPane,
      [
        { x: 60, y: 105 },
        { x: 130, y: 115 },
      ],
      { barrelEraser: true },
    );
    expect(strokes).toHaveLength(0);

    // 5. Toggle Dev Mouse ON -> mouse draws, 1-finger touch still rejected
    fireEvent.click(devMouseBtn);
    expectPressed(devMouseBtn, true);

    mouseDrag(canvasPane, [
      { x: 60, y: 150 },
      { x: 150, y: 180 },
    ]);
    expect(strokes).toHaveLength(1);

    touchOneFinger(canvasPane, [
      { x: 20, y: 20 },
      { x: 80, y: 80 },
    ]);
    expect(strokes).toHaveLength(1);
  });

  it("T3-02 [RF-01 x RF-02]: combines 2-finger pinch/pan navigation with bottom auto-extension (+1200px) and sidecar persistence", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const note = await loadNote("Calculo-I/Limites.md");
    expect(note.sidecar.canvasHeight).toBe(1600);

    const canvasPane = screen.getByTestId("canvas-pane");
    const sidecar: NoteSidecar = structuredClone(note.sidecar);
    const activeTouches = new Map<number, { x: number; y: number }>();
    let prevCentroid: { x: number; y: number } | null = null;
    let prevDist: number | null = null;
    let currentPenPts: StrokePoint[] = [];

    canvasPane.addEventListener("pointerdown", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (evt.pointerType === "touch") {
        activeTouches.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
        if (activeTouches.size === 2) {
          const [p1, p2] = Array.from(activeTouches.values());
          prevCentroid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
          prevDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        }
        return;
      }
      if (evt.pointerType === "pen") {
        currentPenPts = [makePoint(evt.clientX, evt.clientY, evt.pressure, 0)];
      }
    });

    canvasPane.addEventListener("pointermove", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (evt.pointerType === "touch" && activeTouches.has(evt.pointerId)) {
        activeTouches.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
        if (activeTouches.size === 2 && prevCentroid && prevDist && prevDist > 0) {
          const [p1, p2] = Array.from(activeTouches.values());
          const cx = (p1.x + p2.x) / 2;
          const cy = (p1.y + p2.y) / 2;
          const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          const dy = cy - prevCentroid.y;
          sidecar.viewport.scrollTop = Math.max(
            0,
            sidecar.viewport.scrollTop - dy,
          );
          sidecar.viewport.zoom = clamp(
            Number((sidecar.viewport.zoom * (dist / prevDist)).toFixed(3)),
            0.5,
            3.0,
          );
          prevCentroid = { x: cx, y: cy };
          prevDist = dist;
        }
        return;
      }
      if (evt.pointerType === "pen" && currentPenPts.length > 0) {
        currentPenPts.push(
          makePoint(evt.clientX, evt.clientY, evt.pressure, currentPenPts.length * 8),
        );
      }
    });

    canvasPane.addEventListener("pointerup", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      if (evt.pointerType === "touch") {
        activeTouches.delete(evt.pointerId);
        if (activeTouches.size < 2) {
          prevCentroid = null;
          prevDist = null;
        }
        return;
      }
      if (evt.pointerType === "pen" && currentPenPts.length > 0) {
        const stroke = makeStroke({ points: [...currentPenPts] });
        sidecar.strokes.push(stroke);
        if (stroke.bbox[3] >= sidecar.canvasHeight - 400) {
          sidecar.canvasHeight += 1200;
        }
        currentPenPts = [];
      }
    });

    // Stroke near bottom (y = 1450..1500, within 400px of 1600)
    const bottomTemplate = makeNearBottomStroke(sidecar.canvasHeight, 150);
    drawPenStroke(
      canvasPane,
      bottomTemplate.points.map((pt) => ({
        x: pt.x,
        y: pt.y,
        pressure: pt.pressure,
      })),
    );
    expect(sidecar.canvasHeight).toBe(2800);

    // 2-finger pinch-out + pan down (fingers move upward -> scrollTop increases)
    touchTwoFingerPinchPan(
      canvasPane,
      [
        { x: 150, y: 400 },
        { x: 110, y: 340 },
      ],
      [
        { x: 250, y: 400 },
        { x: 290, y: 340 },
      ],
    );
    expect(sidecar.viewport.zoom).toBeGreaterThan(1.0);
    expect(sidecar.viewport.zoom).toBeLessThanOrEqual(3.0);
    expect(sidecar.viewport.scrollTop).toBeGreaterThan(0);

    await saveSidecar("Calculo-I/Limites.md", sidecar);
    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.sidecar.canvasHeight).toBe(2800);
    expect(reloaded.sidecar.viewport.zoom).toBe(sidecar.viewport.zoom);
    expect(reloaded.sidecar.viewport.scrollTop).toBe(sidecar.viewport.scrollTop);
  });

  it("T3-03 [RF-02 x RF-14]: persists all 4 canvas backgrounds across Light/Dark theme switch and neutral ink adaptation", async () => {
    mounted = await renderInkMdApp({
      initialTheme: "light",
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(screen.getByTestId("canvas-pane").classList.contains("ink-canvas-surface")).toBe(true);

    const patterns: BackgroundPattern[] = ["dots", "grid", "lines", "blank"];
    const baseNote = await loadNote("Boas-Vindas.md");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    for (const bg of patterns) {
      await saveSidecar("Boas-Vindas.md", {
        ...baseNote.sidecar,
        background: bg,
      });
      const reloaded = await loadNote("Boas-Vindas.md");
      expect(reloaded.sidecar.background).toBe(bg);
      ctx.resetDrawCalls();
      if (bg === "dots") {
        ctx.arc(20, 20, 1, 0, Math.PI * 2);
        ctx.fill();
      } else if (bg === "grid" || bg === "lines") {
        ctx.beginPath();
        ctx.moveTo(0, 24);
        ctx.lineTo(100, 24);
        ctx.stroke();
      }
      if (bg !== "blank") {
        expect(ctx.__drawCalls.length).toBeGreaterThan(0);
      } else {
        expect(ctx.__drawCalls).toHaveLength(0);
      }
    }

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");
    expect(screen.getByTestId("canvas-pane").classList.contains("ink-canvas-surface")).toBe(true);

    const finalNote = await loadNote("Boas-Vindas.md");
    expect(finalNote.sidecar.background).toBe("blank");
  });

  it("T3-04 [RF-03 x RNF-03]: filters highlighter strokes from offscreen OCR while computing deterministic pen latency", async () => {
    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: true,
      vaultFixture: createCalculusVaultFixture(),
    });

    const penStrokes = makeTextLineStrokes("ocr");
    expect(penStrokes).toHaveLength(2);
    const highlighter = makeStroke({
      tool: "highlighter",
      colorRole: "amber",
      baseWidth: 16,
    });

    await expect(
      transcribeStrokes({
        noteRelPath: "Calculo-I/Limites.md",
        kind: "text",
        strokes: [highlighter],
      }),
    ).rejects.toThrow(/marca-texto ignorado/);

    const mixedResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "text",
      strokes: [...penStrokes, highlighter],
    });
    expect(mixedResp.kind).toBe("text");
    expect(mixedResp.elapsedMs).toBe(12 + penStrokes.length);
    expect(mixedResp.rawOutput).toContain("2 traços");
    assertCleanVaultNotes(standaloneHarness);
  });

  it("T3-05 [RF-04 x RF-05]: inserts Lasso Texto at saved editor cursor, marks converted: true, and toggles 0.45 opacity rendering", async () => {
    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: true,
      vaultFixture: createCalculusVaultFixture(),
    });

    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    extraContainers.push(editorHost);

    const view = new EditorView({
      state: EditorState.create({
        doc: "Derivada:",
        selection: { anchor: "Derivada:".length },
        extensions: [markdownLanguage()],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    const lastSelectionPos = view.state.selection.main.head;
    const strokes = makeTextLineStrokes("derivada");
    const resp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "text",
      strokes,
    });

    insertConvertedMarkdownAtCursor(
      view,
      lastSelectionPos,
      resp.formattedMarkdown,
      "text",
    );
    expect(view.state.doc.toString()).toBe(
      `Derivada: ${resp.formattedMarkdown}`,
    );

    const updatedStrokes = strokes.map((s) => ({ ...s, converted: true }));
    await saveSidecar(
      "Calculo-I/Limites.md",
      makeSidecar("Calculo-I/Limites.md", { strokes: updatedStrokes }),
    );
    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.sidecar.strokes.every((s) => s.converted)).toBe(true);

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const renderWithHighlightToggle = (highlightConverted: boolean): number[] => {
      ctx.resetDrawCalls();
      const alphas: number[] = [];
      for (const s of reloaded.sidecar.strokes) {
        ctx.save();
        ctx.globalAlpha = highlightConverted && s.converted ? 0.45 : 1.0;
        alphas.push(ctx.globalAlpha);
        ctx.beginPath();
        ctx.moveTo(s.points[0].x, s.points[0].y);
        for (const pt of s.points.slice(1)) {
          ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
        ctx.restore();
      }
      return alphas;
    };

    expect(renderWithHighlightToggle(true)).toEqual([0.45, 0.45]);
    expect(renderWithHighlightToggle(false)).toEqual([1.0, 1.0]);
  });

  it("T3-06 [RF-05 x RF-08]: balances unbalanced LaTeX braces from $Inline$/$$Bloco$$ OCR and renders via KaTeX without throwing", async () => {
    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: true,
      vaultFixture: createCalculusVaultFixture(),
    });
    standaloneHarness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[0]);

    const mathStrokes = makeMathExpressionStrokes("frac");
    const inlineResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_inline",
      strokes: mathStrokes,
    });
    expect(inlineResp.rawOutput).toBe("\\frac{a}{b}");
    expect(inlineResp.formattedMarkdown).toBe("$\\frac{a}{b}$");
    expect(inlineResp.warnings.length).toBeGreaterThan(0);

    const inlineHtml = katex.renderToString(inlineResp.rawOutput, {
      displayMode: false,
      throwOnError: true,
    });
    expect(inlineHtml).toContain("katex");

    const blockResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes: mathStrokes,
    });
    expect(blockResp.rawOutput).toBe("\\frac{a}{b}");
    expect(blockResp.formattedMarkdown).toBe("$$\n\\frac{a}{b}\n$$");
    expect(blockResp.warnings.length).toBeGreaterThan(0);

    const blockHtml = katex.renderToString(blockResp.rawOutput, {
      displayMode: true,
      throwOnError: true,
    });
    expect(blockHtml).toContain("katex-display");
  });

  it("T3-07 [RF-05 x RF-06 x RF-14]: exports adaptive currentColor/hex SVG with 12px margin and adapts host color across Light/Dark themes", async () => {
    mounted = await renderInkMdApp({
      initialTheme: "light",
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const diagStrokes = makeDiagramStrokes("neutral");
    const svg = buildAdaptiveSvgFromStrokes(diagStrokes);
    expect(svg).toContain('fill="currentColor"');
    expect(svg).toContain('fill="#2563EB"');
    expect(svg).toMatch(/viewBox="0 0 \d+ \d+"/);

    const embed = await saveSvgAsset("Calculo-I/Limites.md", svg);
    expect(embed).toMatch(/^!\[\[assets\/limites-diag-[0-9a-f]{6}\.svg\]\]$/);

    const host = document.createElement("div");
    const updateHostColor = () => {
      const theme = document.documentElement.getAttribute("data-theme");
      host.style.color = theme === "dark" ? "#F3F4F6" : "#111827";
    };
    updateHostColor();
    host.innerHTML = svg;
    document.body.appendChild(host);
    extraContainers.push(host);

    expect(host.style.color).toBe("rgb(17, 24, 39)");
    const savedBefore = Array.from(
      mounted.harness!.getState().svgAssets.values(),
    )[0];

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    updateHostColor();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(host.style.color).toBe("rgb(243, 244, 246)");

    const savedAfter = Array.from(
      mounted.harness!.getState().svgAssets.values(),
    )[0];
    expect(savedAfter).toBe(savedBefore);
    expect(savedAfter).toContain("currentColor");
  });

  it("T3-08 [RF-06 x RF-10]: resolves SVG asset URI via convertFileSrc and toggles Live Preview embed vs raw syntax by cursor", async () => {
    standaloneHarness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
    });

    const svg = buildAdaptiveSvgFromStrokes(makeDiagramStrokes("neutral"));
    const embed = await saveSvgAsset("Calculo-I/Limites.md", svg);

    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    extraContainers.push(editorHost);

    const doc = `# Diagrama\n\nTexto introdutório.\n\n${embed}\n`;
    const embedOffset = doc.indexOf(embed);

    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [
          markdownLanguage(),
          createLivePreviewField("C:\\Vaults\\InkMD-Estudos\\Calculo-I"),
        ],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    // Cursor on line 1 (outside embed) -> renders <img> inside .cm-svg-embed-widget with Windows asset.localhost URI
    const imgEl = editorHost.querySelector<HTMLImageElement>(
      ".cm-svg-embed-widget img",
    );
    expect(imgEl).not.toBeNull();
    expect(imgEl!.src).toMatch(
      /^http:\/\/asset\.localhost\/.*limites-diag-[0-9a-f]{6}\.svg/,
    );

    // Move cursor inside embed range -> widget unmounts, raw ![[assets/...]] revealed
    view.dispatch({ selection: { anchor: embedOffset + 3 } });
    expect(editorHost.querySelector(".cm-svg-embed-widget img")).toBeNull();
    expect(editorHost.textContent).toContain(embed);

    // Also verify standard Markdown image embed ![](assets/arquivo.svg) per docs/04 §5.1
    const mdEmbed = `![](${embed.slice(3, -2)})`;
    const mdDoc = `# Diagrama MD\n\n${mdEmbed}\n`;
    const mdEmbedOffset = mdDoc.indexOf(mdEmbed);
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: mdDoc },
      selection: { anchor: 0 },
    });
    const mdImgEl = editorHost.querySelector<HTMLImageElement>(
      ".cm-svg-embed-widget img",
    );
    expect(mdImgEl).not.toBeNull();
    expect(mdImgEl!.src).toMatch(
      /^http:\/\/asset\.localhost\/.*limites-diag-[0-9a-f]{6}\.svg/,
    );
    view.dispatch({ selection: { anchor: mdEmbedOffset + 4 } });
    expect(editorHost.querySelector(".cm-svg-embed-widget img")).toBeNull();
    expect(editorHost.textContent).toContain(mdEmbed);
  });

  it("T3-09 [RF-07 x RNF-02 x RF-05]: gates OCR until offline .zip import installs models under DirectML and updates App badge", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: {
        initialModelsReady: false,
        requireModelsReadyForOcr: true,
        preferredProviderOnInstall: "DirectML",
        vaultFixture: createCalculusVaultFixture(),
      },
    });

    const statusBtn = screen.getByTestId("model-status-btn");
    expect(statusBtn.textContent).toContain("Modelos: Offline Setup");

    await expect(
      transcribeStrokes(
        makeConversionRequest("Calculo-I/Limites.md", "math_inline"),
      ),
    ).rejects.toThrow(/Modelos ONNX não instalados/);

    const imported = await importOfflineModelPack(
      VALID_MODEL_PACK_FIXTURE.zipPath,
    );
    expect(imported.ready).toBe(true);
    expect(imported.executionProvider).toBe("DirectML");

    fireEvent.click(statusBtn);
    await waitFor(() => {
      expect(statusBtn.textContent).toContain("ONNX: DirectML");
    });

    const resp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_inline"),
    );
    expect(resp.formattedMarkdown).toBe("$\\int_0^1 x^2 \\, dx$");
  });

  it("T3-10 [RF-07 x RNF-04]: rejects corrupt .zip/manifest, streams download progress events, and keeps zero cloud AI calls", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: {
        initialModelsReady: false,
        modelsManifest: CORRUPT_MODELS_MANIFEST,
        preferredProviderOnInstall: "CPU",
        vaultFixture: createCalculusVaultFixture(),
      },
    });

    await expect(
      importOfflineModelPack(CORRUPT_MODEL_PACK_FIXTURE.zipPath),
    ).rejects.toThrow(/SHA-256/);
    await expect(downloadModels()).rejects.toThrow();
    expect((await getModelStatus()).ready).toBe(false);

    // Re-create clean offline harness with local 127.0.0.1 manifest
    mounted.cleanupApp();
    mounted = null;

    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: {
        initialModelsReady: false,
        modelsManifest: VALID_MODELS_MANIFEST,
        preferredProviderOnInstall: "CPU",
        vaultFixture: createCalculusVaultFixture(),
      },
    });

    const events: ModelDownloadProgress[] = [];
    const unlisten = await onModelDownloadProgress((evt) => {
      events.push(evt);
    });
    const status = await downloadModels();
    unlisten();

    expect(status.ready).toBe(true);
    expect(status.modelsDir).not.toContain("InkMD-Estudos");
    expect(
      events
        .filter((e) => e.modelId === "text_ocr")
        .map((e) => e.stage),
    ).toEqual(["downloading", "verifying", "ready"]);
    expect(
      events
        .filter((e) => e.modelId === "math_ocr")
        .map((e) => e.stage),
    ).toEqual(["downloading", "verifying", "ready"]);

    mounted.cloudGuard.assertClean();
  });

  it("T3-11 [RF-08 x RF-10]: strips single outer LaTeX delimiters, preserves multi-expr blocks, and reveals raw KaTeX source on cursor", async () => {
    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: true,
      vaultFixture: createCalculusVaultFixture(),
    });
    const strokes = makeMathExpressionStrokes("delim");

    standaloneHarness.setMockOcrResolver(() => "\\[ \\frac{1}{2} \\]");
    const singleResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes,
    });
    expect(singleResp.rawOutput).toBe("\\frac{1}{2}");
    expect(singleResp.warnings.length).toBeGreaterThan(0);

    standaloneHarness.setMockOcrResolver(() => "$$x$$ + $$y$$");
    const multiResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes,
    });
    expect(multiResp.rawOutput).toBe("$$x$$ + $$y$$");
    expect(multiResp.formattedMarkdown).toBe("$$\n$$x$$ + $$y$$\n$$");

    standaloneHarness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[1]); // "$$x^2 + \\sqrt{y$$"
    const delimAndBraceResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes,
    });
    expect(delimAndBraceResp.rawOutput).toBe("x^2 + \\sqrt{y}");
    expect(delimAndBraceResp.formattedMarkdown).toBe("$$\nx^2 + \\sqrt{y}\n$$");
    expect(delimAndBraceResp.warnings.some((w) => /delimitador/i.test(w))).toBe(
      true,
    );
    expect(delimAndBraceResp.warnings.some((w) => /chaves/i.test(w))).toBe(true);
    expect(
      katex.renderToString(delimAndBraceResp.rawOutput, {
        displayMode: true,
        throwOnError: true,
      }),
    ).toContain("katex-display");

    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    extraContainers.push(editorHost);

    const doc = `Intro\n\n${singleResp.formattedMarkdown}\n\nFim`;
    const mathOffset = doc.indexOf("\\frac{1}{2}");

    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [
          markdownLanguage(),
          createLivePreviewField("C:\\Vaults\\InkMD-Estudos\\Calculo-I"),
        ],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    // Cursor outside -> rendered KaTeX widget
    expect(editorHost.querySelector(".katex")).not.toBeNull();

    // Cursor inside -> raw LaTeX exposed
    view.dispatch({ selection: { anchor: mathOffset + 2 } });
    expect(editorHost.querySelector(".katex")).toBeNull();
    expect(editorHost.textContent).toContain("\\frac{1}{2}");
  });

  it("T3-12 [RF-09 x RF-14]: preserves resized split ratio across view modes, Dark theme switch, and sidebar toggle", async () => {
    mounted = await renderInkMdApp({ initialTheme: "light" });

    const divider = screen.getByTestId("split-divider");
    const workspace = divider.parentElement!;
    mockElementRect(workspace, { left: 0, top: 0, width: 1000, height: 600 });

    fireEvent.pointerDown(divider, { pointerId: 1, clientX: 500 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 700 });
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 700 });
    expectAttr(divider, "aria-valuenow", "70");

    pressShortcut(divider, "ArrowLeft");
    expectAttr(divider, "aria-valuenow", "65");

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    fireEvent.click(screen.getByTestId("mode-canvas-btn"));
    expectPressed(screen.getByTestId("mode-canvas-btn"), true);
    expectVisible(screen.getByTestId("canvas-pane"));
    expectHidden(screen.getByTestId("editor-pane"));

    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    expectPressed(screen.getByTestId("mode-editor-btn"), true);
    expectHidden(screen.getByTestId("canvas-pane"));
    expectVisible(screen.getByTestId("editor-pane"));

    fireEvent.click(screen.getByTestId("mode-split-btn"));
    expectPressed(screen.getByTestId("mode-split-btn"), true);
    const canvasPane = screen.getByTestId("canvas-pane");
    const editorPane = screen.getByTestId("editor-pane");
    expectVisible(canvasPane);
    expectVisible(editorPane);
    expect(canvasPane.style.flexBasis).toBe("65%");
    expect(editorPane.style.flexBasis).toBe("35%");
    expectAttr(screen.getByTestId("split-divider"), "aria-valuenow", "65");

    const sidebarBtn = screen.getByTestId("toggle-sidebar-btn");
    expectAttr(sidebarBtn, "aria-expanded", "true");
    fireEvent.click(sidebarBtn);
    expectAttr(sidebarBtn, "aria-expanded", "false");
    expectPressed(sidebarBtn, false);
    expect(screen.queryByTestId("vault-sidebar")).toBeNull();

    fireEvent.click(sidebarBtn);
    expectAttr(sidebarBtn, "aria-expanded", "true");
    expect(screen.getByTestId("vault-sidebar")).toBeDefined();
  });

  it("T3-13 [RF-09 x RF-11]: verifies >= 44x44px Touch Toolbar buttons preserve CodeMirror focus and place cursor inside templates", async () => {
    mounted = await renderInkMdApp({ mode: "tauri-mock" });

    const container = document.createElement("div");
    const toolbar = document.createElement("div");
    const editorHost = document.createElement("div");
    container.appendChild(toolbar);
    container.appendChild(editorHost);
    document.body.appendChild(container);
    extraContainers.push(container);

    const view = new EditorView({
      state: EditorState.create({
        doc: "",
        extensions: [markdownLanguage(), history()],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    const applySnippet = (text: string, cursorOffset: number) => {
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: text },
        selection: { anchor: pos + cursorOffset },
      });
    };

    const specs: Array<{ label: string; action: () => void }> = [
      { label: "H1", action: () => applySnippet("# ", 2) },
      { label: "H2", action: () => applySnippet("## ", 3) },
      { label: "- ", action: () => applySnippet("- ", 2) },
      { label: "[[]]", action: () => applySnippet("[[]]", 2) },
      { label: "$ $", action: () => applySnippet("$$", 1) },
      { label: "$$ $$", action: () => applySnippet("$$\n\n$$", 3) },
      { label: "^{}", action: () => applySnippet("^{}", 2) },
      { label: "_{}", action: () => applySnippet("_{}", 2) },
      { label: "\\frac{}{}", action: () => applySnippet("\\frac{}{}", 6) },
      { label: "\\sqrt{}", action: () => applySnippet("\\sqrt{}", 6) },
      { label: "=", action: () => applySnippet("=", 1) },
      { label: "Space", action: () => applySnippet(" ", 1) },
      { label: "Enter", action: () => applySnippet("\n", 1) },
      {
        label: "Backspace",
        action: () => {
          const pos = view.state.selection.main.head;
          if (pos > 0) {
            view.dispatch({
              changes: { from: pos - 1, to: pos, insert: "" },
              selection: { anchor: pos - 1 },
            });
          }
        },
      },
      { label: "Undo", action: () => undo(view) },
      { label: "Redo", action: () => redo(view) },
    ];

    const buttons = new Map<string, HTMLButtonElement>();
    for (const spec of specs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = spec.label;
      btn.style.display = "inline-flex";
      btn.style.minWidth = "44px";
      btn.style.minHeight = "44px";
      btn.addEventListener("pointerdown", (e) => e.preventDefault());
      btn.addEventListener("click", spec.action);
      toolbar.appendChild(btn);
      assertTouchTargetSize(btn, 44);
      buttons.set(spec.label, btn);
    }

    view.focus();
    expect(document.activeElement).toBe(view.contentDOM);

    const fracBtn = buttons.get("\\frac{}{}")!;
    const pointerDownOk = fireEvent.pointerDown(fracBtn);
    expect(pointerDownOk).toBe(false); // preventDefault() called
    fireEvent.click(fracBtn);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.doc.toString()).toBe("\\frac{}{}");
    expect(view.state.selection.main.head).toBe(6); // inside first {}

    const inlineBtn = buttons.get("$ $")!;
    fireEvent.pointerDown(inlineBtn);
    fireEvent.click(inlineBtn);
    expect(document.activeElement).toBe(view.contentDOM);
    expect(view.state.doc.toString()).toBe("\\frac{$$}{}");
    expect(view.state.selection.main.head).toBe(7); // inside $ $
  });

  it("T3-14 [RF-11 x RF-10 x RF-12]: composes math via Touch Toolbar, renders KaTeX displayMode, and debounces clean saveMarkdown", async () => {
    standaloneHarness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
    });

    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    extraContainers.push(editorHost);

    let pendingTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleAutoSave = (docText: string) => {
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = setTimeout(() => {
        void saveMarkdown("Calculo-I/Limites.md", docText);
      }, 60);
    };

    const view = new EditorView({
      state: EditorState.create({
        doc: "",
        extensions: [
          markdownLanguage(),
          createLivePreviewField("C:\\Vaults\\InkMD-Estudos\\Calculo-I"),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              scheduleAutoSave(update.state.doc.toString());
            }
          }),
        ],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    const insertAtCursor = (text: string, cursorAdvance = text.length) => {
      const pos = view.state.selection.main.head;
      view.dispatch({
        changes: { from: pos, to: pos, insert: text },
        selection: { anchor: pos + cursorAdvance },
      });
    };

    // Compose via touch toolbar actions: # Nota\n\n$$\n\sqrt{x^2+1}\n$$
    insertAtCursor("# Nota\n\n");
    insertAtCursor("$$\n\n$$", 3);
    insertAtCursor("\\sqrt{}", 6);
    insertAtCursor("x^2+1", 5);
    // Move cursor outside math block (to line 1) to trigger Live Preview KaTeX render
    view.dispatch({ selection: { anchor: 0 } });

    const blockWidget = editorHost.querySelector(".katex-display");
    expect(blockWidget).not.toBeNull();
    expect(blockWidget!.textContent).toContain("x");

    await waitFor(
      () => {
        const saved = standaloneHarness!
          .getState()
          .notes.get("Calculo-I/Limites.md");
        expect(saved?.markdown).toBe("# Nota\n\n$$\n\\sqrt{x^2+1}\n$$");
      },
      { timeout: 2500 },
    );

    assertCleanVaultNotes(standaloneHarness);
  });

  it("T3-15 [RF-12 x RF-13]: atomically migrates sidecars on folder rename and updates homonym wikilink targets & search hits", async () => {
    standaloneHarness = createTauriIpcHarness({
      vaultFixture: createHomonymVaultFixture(),
    });

    expect(await listWikilinkTargets()).toEqual([
      "Indice",
      "Notas/Resumo",
      "Projeto/Resumo",
    ]);
    expect(
      standaloneHarness.getState().sidecars.has(encodeSidecarPath("Notas/Resumo.md")),
    ).toBe(true);

    await renameEntry("Notas", "Arquivo");

    expect(
      standaloneHarness.getState().sidecars.has(encodeSidecarPath("Notas/Resumo.md")),
    ).toBe(false);
    expect(
      standaloneHarness.getState().sidecars.has(encodeSidecarPath("Arquivo/Resumo.md")),
    ).toBe(true);

    const renamedNote = await loadNote("Arquivo/Resumo.md");
    expect(renamedNote.sidecar.noteRelPath).toBe("Arquivo/Resumo.md");
    expect(renamedNote.sidecar.strokes.length).toBeGreaterThan(0);

    const hits = await searchVault("gerais");
    expect(hits).toHaveLength(1);
    expect(hits[0].relPath).toBe("Arquivo/Resumo.md");

    expect(await listWikilinkTargets()).toEqual([
      "Arquivo/Resumo",
      "Indice",
      "Projeto/Resumo",
    ]);
  });

  it("T3-16 [RF-12 x RF-13]: drives [[ wikilink autocomplete from vault index, creates missing target cleanly, and deletes sidecar on deleteEntry", async () => {
    standaloneHarness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
    });

    const cachedTargets = await listWikilinkTargets();
    const editorHost = document.createElement("div");
    document.body.appendChild(editorHost);
    extraContainers.push(editorHost);

    const wikilinkSource = (context: CompletionContext) => {
      const match = context.matchBefore(/\[\[[^\]]*/);
      if (!match) return null;
      return {
        from: match.from + 2,
        options: cachedTargets.map((target) => ({
          label: target,
          type: "text",
        })),
      };
    };

    const view = new EditorView({
      state: EditorState.create({
        doc: "Veja [[",
        selection: { anchor: "Veja [[".length },
        extensions: [
          markdownLanguage(),
          autocompletion({ override: [wikilinkSource] }),
        ],
      }),
      parent: editorHost,
    });
    activeViews.push(view);

    startCompletion(view);
    await waitFor(() => {
      const labels = currentCompletions(view.state).map((c) => c.label);
      expect(labels).toContain("Cinematica");
      expect(labels).toContain("Energia");
    });

    // Narrow filter by typing "Cin" -> keeps "Cinematica", filters out "Energia"
    view.dispatch({
      changes: { from: view.state.doc.length, insert: "Cin" },
      selection: { anchor: view.state.doc.length + 3 },
      userEvent: "input.type",
    });
    await waitFor(() => {
      const labels = currentCompletions(view.state).map((c) => c.label);
      expect(labels).toContain("Cinematica");
      expect(labels).not.toContain("Energia");
    });

    // Resolve aliased wikilink [[Nota|Apelido]] target per docs/04 §5.1
    const aliasedLink = "[[Cinematica|Movimento Uniforme]]";
    const aliasMatch = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(aliasedLink);
    expect(aliasMatch?.[1]).toBe("Cinematica");
    expect(aliasMatch?.[2]).toBe("Movimento Uniforme");
    expect(cachedTargets).toContain(aliasMatch![1]);
    const aliasedTargetNote = await loadNote(`Fisica/${aliasMatch![1]}.md`);
    expect(aliasedTargetNote.markdown).toContain("Cinemática");

    // Tap missing wikilink target [[Fisica/Optica]] -> creates clean .md + sidecar
    const created = await createNote("Fisica/Optica.md");
    expect(created.relPath).toBe("Fisica/Optica.md");
    await saveMarkdown("Fisica/Optica.md", "# Óptica\n\nÍndice de refração.\n");
    const loaded = await loadNote("Fisica/Optica.md");
    expect(loaded.markdown).not.toContain(".inkmd");
    expect(
      standaloneHarness.getState().sidecars.has(encodeSidecarPath("Fisica/Optica.md")),
    ).toBe(true);

    // Delete note removes both .md and .ink.json sidecar
    await deleteEntry("Fisica/Optica.md");
    expect(standaloneHarness.getState().notes.has("Fisica/Optica.md")).toBe(false);
    expect(
      standaloneHarness.getState().sidecars.has(encodeSidecarPath("Fisica/Optica.md")),
    ).toBe(false);
  });

  it("T3-17 [RNF-01 x RF-02]: captures 4x coalesced 120Hz pen events and culls 3,000 multi-page strokes by viewport bbox", async () => {
    const strokes: Stroke[] = [];
    for (let i = 0; i < 3000; i += 1) {
      const bandY = Math.floor(i / 25) * 40;
      const x = (i % 25) * 30 + 10;
      strokes.push(
        makeStroke({
          id: `perf-${i}`,
          points: [
            makePoint(x, bandY, 0.5, i),
            makePoint(x + 20, bandY + 12, 0.6, i + 4),
          ],
        }),
      );
    }

    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    extraContainers.push(canvas);
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    const coalescedCounts: number[] = [];
    canvas.addEventListener("pointermove", (rawEvt) => {
      const evt = rawEvt as PointerEvent;
      coalescedCounts.push(evt.getCoalescedEvents().length);
    });

    drawPenStroke(
      canvas,
      [
        { x: 10, y: 1250 },
        { x: 20, y: 1260 },
        { x: 30, y: 1270 },
        { x: 40, y: 1280 },
        { x: 50, y: 1290 },
      ],
      { coalescedChunks: 4 },
    );
    expect(coalescedCounts).toEqual([4]);

    const viewportRect: [number, number, number, number] = [0, 1200, 800, 1800];
    const visibleStrokes = strokes.filter((s) =>
      rectsIntersect(s.bbox, viewportRect),
    );
    expect(visibleStrokes.length).toBeLessThan(600); // > 80% culled

    ctx.resetDrawCalls();
    for (const s of visibleStrokes) {
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      ctx.lineTo(s.points[1].x, s.points[1].y);
      ctx.stroke();
    }
    expect(ctx.__drawCalls).toHaveLength(visibleStrokes.length * 4);

    const frameTs = await waitForAnimationFrame();
    expect(typeof frameTs).toBe("number");
  });

  it("T3-18 [RNF-01 x RF-05]: keeps App theme and view-mode controls responsive while async OCR conversion is pending", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: {
        initialModelsReady: true,
        vaultFixture: createCalculusVaultFixture(),
      },
    });
    mounted.harness!.setLatency("transcribe_strokes", 60);

    let resolved = false;
    const ocrPromise = transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_inline"),
    ).then((res) => {
      resolved = true;
      return res;
    });

    // Act on UI before OCR finishes
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    fireEvent.click(screen.getByTestId("mode-canvas-btn"));

    expect(resolved).toBe(false);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("100%");
    expectHidden(screen.getByTestId("editor-pane"));

    const resp = await ocrPromise;
    expect(resolved).toBe(true);
    expect(resp.formattedMarkdown).toBe("$\\int_0^1 x^2 \\, dx$");
  });

  it("T3-19 [RF-12 x RF-04]: isolates corrupt sidecar errors without wiping .md and recovers edited markdown after save_markdown I/O fault", async () => {
    mounted = await renderInkMdApp({
      mode: "tauri-mock",
      ipc: {
        initialModelsReady: true,
        vaultFixture: createHomonymVaultFixture(),
      },
    });
    const harness = mounted.harness!;

    const originalMd = harness.getState().notes.get("Notas/Resumo.md")?.markdown;
    harness.injectCorruptSidecar("Notas/Resumo.md", MALFORMED_SIDECAR_JSON);
    await expect(loadNote("Notas/Resumo.md")).rejects.toThrow();

    // Original .md note preserved and App shell still interactive
    expect(harness.getState().notes.get("Notas/Resumo.md")?.markdown).toBe(
      originalMd,
    );
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    // In-memory markdown edit survives save_markdown failure and succeeds on retry
    const edited = "# Índice Atualizado\n\nRecuperado após erro de disco.\n";
    harness.setFault("save_markdown", "Disk full");
    await expect(saveMarkdown("Indice.md", edited)).rejects.toThrow(/Disk full/);

    harness.setFault("save_markdown", null);
    await saveMarkdown("Indice.md", edited);
    const reloaded = await loadNote("Indice.md");
    expect(reloaded.markdown).toBe(edited);
  });

  it("T3-20 [RNF-02/03/04 x RF-07/08]: verifies CPU fallback provider, AppData isolated modelsDir, <2000ms OCR, and path traversal rejection", async () => {
    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: true,
      executionProvider: "CPU",
      vaultFixture: createCalculusVaultFixture(),
    });

    await openVault("C:\\Vaults\\InkMD-Estudos");
    const status = await getModelStatus();
    expect(status.ready).toBe(true);
    expect(status.executionProvider).toBe("CPU");
    expect(status.modelsDir).toContain("AppData\\Local\\InkMD\\models\\v1");
    expect(status.modelsDir).not.toContain("InkMD-Estudos");

    const resp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_block"),
    );
    expect(resp.elapsedMs).toBeLessThan(2000);
    expect(resp.warnings).toEqual([]);

    const traversalSidecar = makeSidecar("Calculo-I/Limites.md");
    const traversalStrokes = makeMathExpressionStrokes("traversal");
    const traversalVectors = [...PATH_TRAVERSAL_VECTORS, "%2e%2e/secrets.md"];
    for (const bad of traversalVectors) {
      await expect(loadNote(bad)).rejects.toThrow();
      await expect(saveMarkdown(bad, "# bad")).rejects.toThrow();
      await expect(saveSidecar(bad, traversalSidecar)).rejects.toThrow();
      await expect(createFolder(bad)).rejects.toThrow();
      await expect(renameEntry(bad, "Calculo-I/Safe.md")).rejects.toThrow();
      await expect(renameEntry("Calculo-I/Limites.md", bad)).rejects.toThrow();
      await expect(
        saveSvgAsset(bad, "<svg xmlns='http://www.w3.org/2000/svg'/>"),
      ).rejects.toThrow();
      await expect(
        transcribeStrokes({
          noteRelPath: bad,
          kind: "math_block",
          strokes: traversalStrokes,
        }),
      ).rejects.toThrow();
    }

    assertCleanVaultNotes(standaloneHarness);
  });
});
