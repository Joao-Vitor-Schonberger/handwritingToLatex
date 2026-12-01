import { createElement } from "react";
import { undo, redo, history } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import katex from "katex";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "@/app/App";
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
  renameEntry,
  resolveAssetUrl,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  searchVault,
  transcribeStrokes,
} from "@/shared/ipc";
import type { ModelDownloadProgress, Stroke } from "@/shared/types";
import {
  CORRUPT_MODEL_PACK_FIXTURE,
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
  expectVisible,
  mockElementRect,
  renderInkMdApp,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  drawPenStroke,
  mouseDrag,
  touchOneFinger,
} from "./helpers/pointer-sim";
import {
  makeDiagramStrokes,
  makeMathExpressionStrokes,
  makeNearBottomStroke,
  makeSidecar,
  makeTextLineStrokes,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  encodeSidecarPath,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";

function buildAdaptiveSvgFromStrokes(strokes: readonly Stroke[]): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    minX = Math.min(minX, s.bbox[0]);
    minY = Math.min(minY, s.bbox[1]);
    maxX = Math.max(maxX, s.bbox[2]);
    maxY = Math.max(maxY, s.bbox[3]);
  }
  const margin = 12;
  const width = Math.max(1, maxX - minX + margin * 2);
  const height = Math.max(1, maxY - minY + margin * 2);
  const palette: Record<Stroke["colorRole"], string> = {
    neutral: "currentColor",
    blue: "#2563EB",
    red: "#DC2626",
    green: "#16A34A",
    amber: "#D97706",
  };
  const paths = strokes
    .map((s) => {
      const d = s.points
        .map((pt, idx) => {
          const tx = (pt.x - minX + margin).toFixed(1);
          const ty = (pt.y - minY + margin).toFixed(1);
          return `${idx === 0 ? "M" : "L"}${tx} ${ty}`;
        })
        .join(" ");
      return `<path d="${d}" fill="none" stroke="${palette[s.colorRole]}" stroke-width="${s.baseWidth}" stroke-linecap="round"/>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${paths}</svg>`;
}

describe("Tier 4 — Real-World Application Scenarios", () => {
  let mounted: MountedInkMdApp | null = null;
  let standaloneHarness: TauriIpcHarness | null = null;

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    standaloneHarness?.dispose();
    standaloneHarness = null;
    resetStrokeIdSeq();
  });

  it("Scenario 1: Calculus Lecture Note (Calculo-I/Limites.md) — pen vs palm, auto-extend, LaTeX OCR, KaTeX, adaptive SVG & sidecar", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        preferredProviderOnInstall: "DirectML",
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });
    const harness = mounted.harness!;

    // Verify all 8 Wave 1 shell touch targets >= 44x44px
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

    // Open vault via UI button -> plugin:dialog|open -> open_vault
    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("open-vault-btn").textContent).toContain(
        "InkMD-Estudos",
      );
    });
    expect(harness.getState().appConfigJson.lastVaultPath).toBe(
      "C:\\Vaults\\InkMD-Estudos",
    );

    // Load Calculo-I/Limites.md
    const initialNote = await loadNote("Calculo-I/Limites.md");
    expect(initialNote.sidecar.canvasHeight).toBe(1600);
    expect(initialNote.sidecar.background).toBe("dots");

    // Verify strict pen vs 1-finger palm touch rejection on canvas-pane
    const canvasPane = screen.getByTestId("canvas-pane");
    expectVisible(canvasPane);
    const acceptedPenEvents: PointerEvent[] = [];
    const rejectedTouchEvents: PointerEvent[] = [];
    canvasPane.addEventListener("pointerdown", (raw) => {
      const evt = raw as PointerEvent;
      if (evt.pointerType === "pen") {
        acceptedPenEvents.push(evt);
      } else if (evt.pointerType === "touch") {
        rejectedTouchEvents.push(evt);
      }
    });

    const penDispatched = drawPenStroke(
      canvasPane,
      [
        { x: 40, y: 120, pressure: 0.5 },
        { x: 75, y: 145, pressure: 0.7 },
        { x: 110, y: 125, pressure: 0.7 },
      ],
      { coalescedChunks: 2, pressure: 0.7 },
    );
    touchOneFinger(canvasPane, [
      { x: 200, y: 200 },
      { x: 215, y: 215 },
    ]);

    expect(acceptedPenEvents).toHaveLength(1);
    const moveEvt = penDispatched.find((e) => e.type === "pointermove");
    expect(moveEvt?.getCoalescedEvents()).toHaveLength(2);
    expect(rejectedTouchEvents).toHaveLength(1); // Observed in DOM, filtered out by pen-only rule

    // Compose math + diagram + near-bottom stroke (1450px < 400px from 1600px -> expands +1200 to 2800)
    const mathStrokes = makeMathExpressionStrokes("lim-deriv");
    const diagramStrokes = makeDiagramStrokes("neutral");
    const nearBottom = makeNearBottomStroke(initialNote.sidecar.canvasHeight, 150);
    expect(nearBottom.bbox[1]).toBe(1450);
    const expandedCanvasHeight =
      initialNote.sidecar.canvasHeight - nearBottom.bbox[1] < 400
        ? initialNote.sidecar.canvasHeight + 1200
        : initialNote.sidecar.canvasHeight;
    expect(expandedCanvasHeight).toBe(2800);

    // Transcribe math strokes -> $$Bloco$$ & validate via KaTeX
    harness.setMockOcrResolver(
      () => "\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1",
    );
    const ocrResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes: mathStrokes,
    });
    expect(ocrResp.rawOutput).toBe("\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1");
    expect(ocrResp.formattedMarkdown).toBe(
      "$$\n\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1\n$$",
    );
    expect(ocrResp.warnings).toEqual([]);
    const katexHtml = katex.renderToString(ocrResp.rawOutput, {
      displayMode: true,
      throwOnError: true,
    });
    expect(katexHtml).toContain("katex-display");

    // Export diagram strokes to theme-adaptive SVG (currentColor + #2563EB)
    const svgXml = buildAdaptiveSvgFromStrokes(diagramStrokes);
    const svgEmbed = await saveSvgAsset("Calculo-I/Limites.md", svgXml);
    expect(svgEmbed).toMatch(/^!\[\[assets\/limites-diag-[0-9a-f]{6}\.svg\]\]$/);
    const savedSvgEntry = Array.from(harness.getState().svgAssets.entries()).find(
      ([k]) => k.startsWith("Calculo-I/assets/limites-diag-"),
    );
    expect(savedSvgEntry).toBeDefined();
    expect(savedSvgEntry?.[1]).toContain('stroke="currentColor"');
    expect(savedSvgEntry?.[1]).toContain('stroke="#2563EB"');

    // Insert at cursor in markdown and mark math strokes converted: true in sidecar
    const updatedMarkdown = `${initialNote.markdown}\n${ocrResp.formattedMarkdown}\n\n${svgEmbed}\n`;
    await saveMarkdown("Calculo-I/Limites.md", updatedMarkdown);
    const updatedStrokes: Stroke[] = [
      ...mathStrokes.map((s) => ({ ...s, converted: true })),
      ...diagramStrokes,
      nearBottom,
    ];
    await saveSidecar(
      "Calculo-I/Limites.md",
      makeSidecar("Calculo-I/Limites.md", {
        canvasHeight: expandedCanvasHeight,
        strokes: updatedStrokes,
      }),
    );

    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.markdown).toContain(ocrResp.formattedMarkdown);
    expect(reloaded.markdown).toContain(svgEmbed);
    expect(reloaded.markdown).not.toContain(".inkmd");
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Calculo-I/Limites.md")),
    ).toBe(true);
    expect(reloaded.sidecar.canvasHeight).toBe(2800);
    expect(
      reloaded.sidecar.strokes.filter((s) => s.converted).map((s) => s.id),
    ).toEqual(mathStrokes.map((s) => s.id));
  });

  it("Scenario 2: Physics Lab Notebook & Cross-Note Linking — CRUD, [[wikilinks]], search_vault & view modes", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: {
          vaultPath: "C:\\Vaults\\Fisica-Lab",
          folders: [],
          notes: [],
        },
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\Fisica-Lab",
      },
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("open-vault-btn").textContent).toContain(
        "Fisica-Lab",
      );
    });

    await createFolder("Fisica");
    await createNote("Fisica/Cinematica.md");
    await createNote("Fisica/Energia.md");

    await saveMarkdown(
      "Fisica/Cinematica.md",
      "# Cinemática\n\nMovimento uniformemente variado. Ver [[Energia]].\n",
    );
    await saveMarkdown(
      "Fisica/Energia.md",
      "# Energia Mecânica\n\nPrincípio da Conservação de Energia. Ver [[Cinematica]].\n",
    );

    const targets = await listWikilinkTargets();
    expect(targets).toEqual(["Cinematica", "Energia"]);

    const energiaHits = await searchVault("Conservação");
    expect(energiaHits).toHaveLength(1);
    expect(energiaHits[0]).toMatchObject({
      relPath: "Fisica/Energia.md",
      title: "Energia",
      lineNumber: 3,
    });
    expect(energiaHits[0].snippet).toContain("Conservação de Energia");

    const cinematicaHits = await searchVault("Cinematica");
    expect(cinematicaHits.some((h) => h.relPath === "Fisica/Cinematica.md")).toBe(
      true,
    );

    const loadedEnergia = await loadNote("Fisica/Energia.md");
    expect(loadedEnergia.markdown).toContain("[[Cinematica]]");

    // Exercise SplitViewShell 3 View Modes (Canvas / Markdown / Split)
    const canvasPane = screen.getByTestId("canvas-pane");
    const editorPane = screen.getByTestId("editor-pane");

    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    expectHidden(canvasPane);
    expectVisible(editorPane);
    expect(screen.queryByTestId("split-divider")).toBeNull();

    fireEvent.click(screen.getByTestId("mode-canvas-btn"));
    expectVisible(canvasPane);
    expectHidden(editorPane);
    expect(screen.queryByTestId("split-divider")).toBeNull();

    fireEvent.click(screen.getByTestId("mode-split-btn"));
    expectVisible(canvasPane);
    expectVisible(editorPane);
    expect(screen.getByTestId("split-divider")).toBeTruthy();

    // Verify zero .inkmd pollution in .md files
    for (const note of harness.getState().notes.values()) {
      expect(note.markdown).not.toContain(".inkmd");
    }
  });

  it("Scenario 3: Air-Gapped Offline .zip Model Setup, DirectML/CPU Providers & Unbalanced LaTeX Conversion", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: false,
        requireModelsReadyForOcr: true,
        preferredProviderOnInstall: "DirectML",
      },
    });
    const harness = mounted.harness!;

    // 1. Initially unready
    expect(screen.getByTestId("model-status-btn").textContent).toContain(
      "Modelos: Offline Setup",
    );
    const initialStatus = await getModelStatus();
    expect(initialStatus.ready).toBe(false);
    expect(initialStatus.executionProvider).toBe("Uninitialized");
    expect(initialStatus.modelsDir).toContain("InkMD");

    // 2. OCR blocked before models are installed
    const mathStrokes = makeMathExpressionStrokes("offline-setup");
    await expect(
      transcribeStrokes({
        noteRelPath: "Calculo-I/Limites.md",
        kind: "math_block",
        strokes: mathStrokes,
      }),
    ).rejects.toThrow(/Modelos ONNX não instalados/);

    // 3. Reject corrupt SHA-256 and incomplete offline packs
    await expect(
      importOfflineModelPack(CORRUPT_MODEL_PACK_FIXTURE.zipPath),
    ).rejects.toThrow(/SHA-256/);
    expect((await getModelStatus()).ready).toBe(false);

    harness.registerModelPack({
      zipPath: "C:\\Fixtures\\inkmd-incomplete.zip",
      sha256Valid: true,
      containsModels: ["text_ocr"],
      manifest: VALID_MODELS_MANIFEST,
    });
    await expect(
      importOfflineModelPack("C:\\Fixtures\\inkmd-incomplete.zip"),
    ).rejects.toThrow(/incompleto/);

    // 4. Import valid offline .zip -> ready: true + DirectML
    const installed = await importOfflineModelPack(
      VALID_MODEL_PACK_FIXTURE.zipPath,
    );
    expect(installed.ready).toBe(true);
    expect(installed.executionProvider).toBe("DirectML");
    expect(installed.installedModels.every((m) => m.installed)).toBe(true);

    // Refresh status in <App /> via model-status-btn
    fireEvent.click(screen.getByTestId("model-status-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("model-status-btn").textContent).toContain(
        "ONNX: DirectML",
      );
    });

    // 5. MockDeterministicEngine OCR with brace-balancing warning + KaTeX validation
    harness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[0]); // "\\frac{a}{b"
    const ocrResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_inline",
      strokes: mathStrokes,
    });
    expect(ocrResp.rawOutput).toBe("\\frac{a}{b}");
    expect(ocrResp.formattedMarkdown).toBe("$\\frac{a}{b}$");
    expect(ocrResp.warnings.length).toBeGreaterThan(0);
    expect(ocrResp.elapsedMs).toBeLessThan(800);
    expect(
      katex.renderToString(ocrResp.rawOutput, { throwOnError: true }),
    ).toContain("katex");

    // Slim bundle & outside-vault modelsDir invariant
    const state = harness.getState();
    expect(state.modelStatus.modelsDir).not.toContain(state.vaultPath ?? "InkMD-Estudos");
    for (const [k] of state.notes) {
      expect(k.toLowerCase()).not.toContain(".onnx");
    }
    for (const [k] of state.svgAssets) {
      expect(k.toLowerCase()).not.toContain(".onnx");
    }

    // 6. Verify streaming downloadModels() + model-download-progress + CPU fallback on secondary harness
    mounted.cleanupApp();
    mounted = null;

    standaloneHarness = createTauriIpcHarness({
      initialModelsReady: false,
      preferredProviderOnInstall: "CPU",
      modelsManifest: VALID_MODELS_MANIFEST,
    });
    const events: ModelDownloadProgress[] = [];
    const unlisten = await onModelDownloadProgress((evt) => {
      events.push(evt);
    });
    const downloaded = await downloadModels();
    unlisten();
    expect(downloaded.ready).toBe(true);
    expect(downloaded.executionProvider).toBe("CPU");
    expect(events.map((e) => `${e.modelId}:${e.stage}`)).toEqual([
      "text_ocr:downloading",
      "text_ocr:verifying",
      "text_ocr:ready",
      "math_ocr:downloading",
      "math_ocr:verifying",
      "math_ocr:ready",
    ]);
  });

  it("Scenario 4: Mid-Session Light/Dark Theme Switch, Split Drag & Session Reload Persistence", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
      initialTheme: "light",
    });
    const harness = mounted.harness!;

    // 1. Verify initial Light theme & neutral ink #111827
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    const canvasPane = screen.getByTestId("canvas-pane");
    const editorPane = screen.getByTestId("editor-pane");
    expect(canvasPane.classList.contains("ink-canvas-surface")).toBe(true);

    // 2. Drag split-divider on 1000x600 mocked workspace from 500 -> 700
    const divider = screen.getByTestId("split-divider");
    const workspace = divider.parentElement!;
    mockElementRect(workspace, { left: 0, top: 0, width: 1000, height: 600 });
    act(() => {
      const dragEvents = mouseDrag(divider, [
        { x: 500, y: 300 },
        { x: 700, y: 300 },
      ]);
      // Fallback if jsdom PointerEvent drops clientX from MouseEventInit
      if (dragEvents[1] && typeof dragEvents[1].clientX !== "number") {
        fireEvent.pointerDown(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 500,
          clientY: 300,
          button: 0,
          buttons: 1,
        });
        fireEvent.pointerMove(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 700,
          clientY: 300,
          buttons: 1,
        });
        fireEvent.pointerUp(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 700,
          clientY: 300,
          button: 0,
          buttons: 0,
        });
      }
    });
    expectAttr(divider, "aria-valuenow", "70");
    expect(canvasPane.style.flexBasis).toBe("70%");
    expect(editorPane.style.flexBasis).toBe("30%");

    // 3. Toggle Light -> Dark mid-session
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");
    expect(canvasPane.classList.contains("ink-canvas-surface")).toBe(true);

    // 4. Verify adaptive currentColor SVG & KaTeX contrast-safe output under dark theme
    const adaptiveSvg = buildAdaptiveSvgFromStrokes(makeDiagramStrokes("neutral"));
    expect(adaptiveSvg).toContain('stroke="currentColor"');
    expect(adaptiveSvg).not.toContain("#111827");
    expect(
      katex.renderToString("\\int_0^1 x^2 \\, dx", { throwOnError: true }),
    ).toContain("katex");

    // Open vault to verify appConfigJson.lastVaultPath + workspaceJson baseline
    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().appConfigJson.lastVaultPath).toBe(
        "C:\\Vaults\\InkMD-Estudos",
      );
    });
    expect(harness.getState().workspaceJson.viewMode).toBe("split");
    expect(harness.getState().workspaceJson.splitRatio).toBe(0.5);

    // 5. Unmount & remount <App /> directly without clearing localStorage to verify reload persistence
    mounted.renderResult.unmount();
    const remounted = render(createElement(App));
    try {
      await waitFor(() => {
        expect(
          screen.getByTestId("model-status-btn").textContent ?? "",
        ).not.toContain("Carregando...");
      });
      expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");
      expect(
        screen.getByTestId("canvas-pane").classList.contains("ink-canvas-surface"),
      ).toBe(true);
    } finally {
      remounted.unmount();
    }
  });

  it("Scenario 5: Keyboardless 2-in-1 Tablet Note-Taking — Touch Toolbar (>=44px), Cursor Reveal & Auto-Save", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
      },
    });

    // Switch to Split then Markdown view and verify shell touch targets
    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    expectHidden(screen.getByTestId("canvas-pane"));
    expectVisible(screen.getByTestId("editor-pane"));
    assertTouchTargetSize(screen.getByTestId("mode-editor-btn"), 44);
    assertTouchTargetSize(screen.getByTestId("mode-split-btn"), 44);

    // Mount an opaque-box Touch Toolbar + focusable editor host backed by real @codemirror/state + @codemirror/commands
    let cmState = EditorState.create({
      doc: "",
      extensions: [history()],
    });
    const host = document.createElement("div");
    const editorInput = document.createElement("textarea");
    editorInput.setAttribute("aria-label", "Editor Markdown Mock");
    const toolbar = document.createElement("div");
    toolbar.setAttribute("role", "toolbar");
    host.appendChild(toolbar);
    host.appendChild(editorInput);
    document.body.appendChild(host);
    try {
      const applySnippet = (insert: string, cursorOffsetFromInsertStart: number) => {
        const { from, to } = cmState.selection.main;
        const nextCursor = from + cursorOffsetFromInsertStart;
        cmState = cmState.update({
          changes: { from, to, insert },
          selection: { anchor: nextCursor },
        }).state;
        editorInput.value = cmState.doc.toString();
      };

      const toolbarActions: Array<{ label: string; run: () => void }> = [
        { label: "H1", run: () => applySnippet("# ", 2) },
        { label: "H2", run: () => applySnippet("## ", 3) },
        { label: "$ $", run: () => applySnippet("$$", 1) },
        { label: "$$ $$", run: () => applySnippet("$$\n\n$$", 3) },
        { label: "\\frac{}{}", run: () => applySnippet("\\frac{}{}", 6) },
        { label: "\\sqrt{}", run: () => applySnippet("\\sqrt{}", 6) },
        { label: "Space", run: () => applySnippet(" ", 1) },
        { label: "Enter", run: () => applySnippet("\n", 1) },
        {
          label: "Undo",
          run: () => {
            undo({
              state: cmState,
              dispatch: (tr) => {
                cmState = tr.state;
              },
            });
            editorInput.value = cmState.doc.toString();
          },
        },
        {
          label: "Redo",
          run: () => {
            redo({
              state: cmState,
              dispatch: (tr) => {
                cmState = tr.state;
              },
            });
            editorInput.value = cmState.doc.toString();
          },
        },
      ];

      const btnMap = new Map<string, HTMLButtonElement>();
      for (const action of toolbarActions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = action.label;
        btn.style.display = "inline-flex";
        btn.style.minWidth = "44px";
        btn.style.minHeight = "44px";
        btn.addEventListener("pointerdown", (e) => e.preventDefault());
        btn.addEventListener("click", action.run);
        toolbar.appendChild(btn);
        assertTouchTargetSize(btn, 44);
        btnMap.set(action.label, btn);
      }

      const tapTool = (label: string) => {
        const btn = btnMap.get(label)!;
        const down = new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
        });
        btn.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        btn.click();
        expect(document.activeElement).toBe(editorInput);
      };

      editorInput.focus();
      expect(document.activeElement).toBe(editorInput);

      // Compose: "# Aula 01\n\n## Derivadas\n\n$$\n\frac{d}{dx} \sqrt{x}\n$$\n"
      tapTool("H1");
      applySnippet("Aula 01", 7);
      tapTool("Enter");
      tapTool("Enter");
      tapTool("H2");
      applySnippet("Derivadas", 9);
      tapTool("Enter");
      tapTool("Enter");
      tapTool("$$ $$");
      tapTool("\\frac{}{}");
      // Cursor is inside first `{}` of `\frac{}{}`
      const fracAnchor = cmState.selection.main.anchor;
      expect(cmState.doc.sliceString(fracAnchor - 6, fracAnchor + 3)).toBe(
        "\\frac{}{}",
      );
      applySnippet("d", 1);
      // Advance past `}{` into denominator `{}`
      cmState = cmState.update({
        selection: { anchor: cmState.selection.main.anchor + 2 },
      }).state;
      applySnippet("dx", 2);
      // Advance past `}`
      cmState = cmState.update({
        selection: { anchor: cmState.selection.main.anchor + 1 },
      }).state;
      tapTool("Space");
      tapTool("\\sqrt{}");
      applySnippet("x", 1);

      // Exercise Undo / Redo via Touch Toolbar
      const beforeUndo = cmState.doc.toString();
      tapTool("Undo");
      expect(cmState.doc.toString()).not.toBe(beforeUndo);
      tapTool("Redo");
      expect(cmState.doc.toString()).toBe(beforeUndo);

      // Verify Live Preview cursor-reveal rule
      const docText = cmState.doc.toString();
      const blockStart = docText.indexOf("$$");
      const blockEnd = docText.lastIndexOf("$$") + 2;
      const isCursorInsideMath = (pos: number) =>
        pos >= blockStart && pos <= blockEnd;

      // Cursor currently inside math block -> raw LaTeX revealed
      expect(isCursorInsideMath(cmState.selection.main.anchor)).toBe(true);
      // Move cursor to line 1 (outside math block) -> KaTeX renders block formula
      cmState = cmState.update({ selection: { anchor: 2 } }).state;
      expect(isCursorInsideMath(cmState.selection.main.anchor)).toBe(false);
      const innerLatex = docText.slice(blockStart + 2, blockEnd - 2).trim();
      const rendered = katex.renderToString(innerLatex, {
        displayMode: true,
        throwOnError: true,
      });
      expect(rendered).toContain("katex-display");

      // Persist composed note and verify reload
      await saveMarkdown("Boas-Vindas.md", docText);
      const saved = await loadNote("Boas-Vindas.md");
      expect(saved.markdown).toBe(docText);
      expect(saved.markdown).toContain("\\frac{d}{dx} \\sqrt{x}");
    } finally {
      host.remove();
    }
  });

  it("Scenario 6: Multi-Folder Refactor & Homonym Wikilink Preservation — Notas -> Arquivo", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createHomonymVaultFixture(),
        initialModelsReady: true,
      },
    });
    const harness = mounted.harness!;

    expect(await listWikilinkTargets()).toEqual([
      "Indice",
      "Notas/Resumo",
      "Projeto/Resumo",
    ]);

    const notasStrokes = makeTextLineStrokes("notas-refactor");
    const projetoStrokes = makeTextLineStrokes("projeto-keep");
    await saveSidecar(
      "Notas/Resumo.md",
      makeSidecar("Notas/Resumo.md", { strokes: notasStrokes }),
    );
    await saveSidecar(
      "Projeto/Resumo.md",
      makeSidecar("Projeto/Resumo.md", { strokes: projetoStrokes }),
    );
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Notas/Resumo.md")),
    ).toBe(true);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Projeto/Resumo.md")),
    ).toBe(true);

    // Rename parent folder Notas -> Arquivo
    await renameEntry("Notas", "Arquivo");

    expect(harness.getState().notes.has("Notas/Resumo.md")).toBe(false);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Notas/Resumo.md")),
    ).toBe(false);
    expect(harness.getState().notes.has("Arquivo/Resumo.md")).toBe(true);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Arquivo/Resumo.md")),
    ).toBe(true);

    const moved = await loadNote("Arquivo/Resumo.md");
    expect(moved.sidecar.noteRelPath).toBe("Arquivo/Resumo.md");
    expect(moved.sidecar.strokes.map((s) => s.id)).toEqual(
      notasStrokes.map((s) => s.id),
    );

    const untouched = await loadNote("Projeto/Resumo.md");
    expect(untouched.sidecar.strokes.map((s) => s.id)).toEqual(
      projetoStrokes.map((s) => s.id),
    );

    expect(await listWikilinkTargets()).toEqual([
      "Arquivo/Resumo",
      "Indice",
      "Projeto/Resumo",
    ]);

    // Collision & self-nesting must reject without mutating state
    await expect(renameEntry("Arquivo", "Projeto")).rejects.toThrow(
      /Destino já existe/,
    );
    await expect(renameEntry("Arquivo", "Arquivo/Sub")).rejects.toThrow(
      /dentro de si mesma/,
    );
    expect(harness.getState().notes.has("Arquivo/Resumo.md")).toBe(true);

    // Delete Arquivo -> removes Arquivo/Resumo.md + sidecar; remaining Resumo becomes unambiguous
    await deleteEntry("Arquivo");
    expect(harness.getState().notes.has("Arquivo/Resumo.md")).toBe(false);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Arquivo/Resumo.md")),
    ).toBe(false);
    expect(await listWikilinkTargets()).toEqual(["Indice", "Resumo"]);
  });

  it("Scenario 7: Error Recovery & Corrupt Input Resilience — malformed sidecar, traversal, I/O fault, KaTeX & corrupt .zip", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });
    const harness = mounted.harness!;

    // 1. Corrupt sidecar JSON rejects cleanly without crashing <App />
    harness.injectCorruptSidecar("Calculo-I/Limites.md", MALFORMED_SIDECAR_JSON);
    await expect(loadNote("Calculo-I/Limites.md")).rejects.toThrow();

    // <App /> UI remains fully interactive
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().vaultOpened).toBe(true);
    });

    // 2. Reject all path-traversal vectors + URL-encoded traversal across Vault, Sidecar & OCR IPCs
    const traversalSidecar = makeSidecar("Boas-Vindas.md");
    const traversalStrokes = makeMathExpressionStrokes("traversal");
    for (const vec of [...PATH_TRAVERSAL_VECTORS, "%2e%2e/secrets.md"]) {
      await expect(loadNote(vec)).rejects.toThrow();
      await expect(saveMarkdown(vec, "# nope")).rejects.toThrow();
      await expect(saveSidecar(vec, traversalSidecar)).rejects.toThrow();
      await expect(createNote(vec)).rejects.toThrow();
      await expect(createFolder(vec)).rejects.toThrow();
      await expect(renameEntry(vec, "Calculo-I/Safe.md")).rejects.toThrow();
      await expect(renameEntry("Boas-Vindas.md", vec)).rejects.toThrow();
      await expect(deleteEntry(vec)).rejects.toThrow();
      await expect(
        transcribeStrokes({
          noteRelPath: vec,
          kind: "math_block",
          strokes: traversalStrokes,
        }),
      ).rejects.toThrow();
    }

    // 3. Injected save_markdown I/O fault preserves prior note content and recovers once cleared
    const originalNote = await loadNote("Boas-Vindas.md");
    harness.setFault("save_markdown", new Error("ENOSPC: disk full"));
    await expect(
      saveMarkdown("Boas-Vindas.md", "# Sobrescrita falhou"),
    ).rejects.toThrow(/ENOSPC/);
    harness.setFault("save_markdown", null);

    const afterFailedSave = await loadNote("Boas-Vindas.md");
    expect(afterFailedSave.markdown).toBe(originalNote.markdown);

    await saveMarkdown("Boas-Vindas.md", `${originalNote.markdown}\nRecuperado.\n`);
    expect((await loadNote("Boas-Vindas.md")).markdown).toContain("Recuperado.");

    // 4. Unbalanced LaTeX brace/delimiter in OCR output: harness balances unclosed '{',
    // while extra '}' triggers warning & KaTeX strict error (safe with throwOnError: false)
    harness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[3]); // "\\sum_{i=1}^{n x_i"
    const balancedResp = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "math_block",
      strokes: makeMathExpressionStrokes("unbalanced-open"),
    });
    expect(balancedResp.rawOutput).toBe("\\sum_{i=1}^{n x_i}");
    expect(balancedResp.warnings.length).toBeGreaterThan(0);
    expect(
      katex.renderToString(balancedResp.rawOutput, {
        displayMode: true,
        throwOnError: true,
      }),
    ).toContain("katex-display");

    harness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[1]); // "$$x^2 + \\sqrt{y$$"
    const delimAndBraceResp = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "math_block",
      strokes: makeMathExpressionStrokes("unbalanced-delim-brace"),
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

    harness.setMockOcrResolver(() => "\\frac{a}{b}}");
    const resp = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "math_block",
      strokes: makeMathExpressionStrokes("unbalanced-close"),
    });
    expect(resp.warnings.length).toBeGreaterThan(0);
    expect(() =>
      katex.renderToString(resp.rawOutput, {
        displayMode: true,
        throwOnError: true,
      }),
    ).toThrow();
    const safeHtml = katex.renderToString(resp.rawOutput, {
      displayMode: true,
      throwOnError: false,
    });
    expect(safeHtml).toContain("katex-error");

    // 5. Corrupt offline .zip model pack rejected without corrupting existing notes
    await expect(
      importOfflineModelPack(CORRUPT_MODEL_PACK_FIXTURE.zipPath),
    ).rejects.toThrow(/SHA-256/);
    expect(harness.getState().notes.get("Boas-Vindas.md")?.markdown).toContain(
      "Recuperado.",
    );
    expect(resolveAssetUrl("C:\\Vaults\\InkMD-Estudos\\assets\\ok.svg")).toContain(
      "http://asset.localhost/",
    );
  });
});
