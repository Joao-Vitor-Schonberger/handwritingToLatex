import { invoke } from "@tauri-apps/api/core";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFolder,
  createNote,
  deleteEntry,
  downloadModels,
  getModelStatus,
  importOfflineModelPack,
  isTauriRuntime,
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
import type { ModelDownloadProgress } from "@/shared/types";
import {
  CORRUPT_MODEL_PACK_FIXTURE,
  CORRUPT_MODELS_MANIFEST,
  EMPTY_MARKDOWN_NOTE,
  MALFORMED_SIDECAR_JSON,
  PATH_TRAVERSAL_VECTORS,
  UNBALANCED_LATEX_SAMPLES,
  VALID_MODEL_PACK_FIXTURE,
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  expectAttr,
  expectPressed,
  expectVisible,
  installCloudAiNetworkGuard,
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
  wheelZoomOrScroll,
} from "./helpers/pointer-sim";
import {
  makeDiagramStrokes,
  makeMathExpressionStrokes,
  makeNearBottomStroke,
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

describe("E2E-M1 Infrastructure Smoke Suite", () => {
  let mounted: MountedInkMdApp | null = null;
  let standaloneHarness: TauriIpcHarness | null = null;

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    standaloneHarness?.dispose();
    standaloneHarness = null;
    resetStrokeIdSeq();
  });

  it("verifies jsdom polyfills (Canvas 2D recording, Path2D, DOMMatrix, ResizeObserver, matchMedia, pointerCapture)", async () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    expect(ctx).not.toBeNull();
    ctx.beginPath();
    ctx.moveTo(10, 20);
    ctx.lineTo(50, 60);
    ctx.stroke();
    expect(ctx.__drawCalls.map((c) => c.method)).toEqual([
      "beginPath",
      "moveTo",
      "lineTo",
      "stroke",
    ]);
    expect(ctx.measureText("InkMD").width).toBe(40);
    expect(canvas.toDataURL()).toContain("data:image/png;base64,");
    ctx.resetDrawCalls();
    expect(ctx.__drawCalls).toHaveLength(0);

    const path = new Path2D();
    path.moveTo(0, 0);
    path.lineTo(10, 10);
    expect(path).toBeInstanceOf(Path2D);

    const matrix = new DOMMatrix().translate(10, 20).scale(2, 2);
    const pt = matrix.transformPoint({ x: 3, y: 4 });
    expect(pt.x).toBe(16);
    expect(pt.y).toBe(28);

    let observedEntries: ResizeObserverEntry[] = [];
    const observer = new ResizeObserver((entries) => {
      observedEntries = entries;
    }) as ResizeObserver & { trigger?: () => void };
    mockElementRect(canvas, { width: 800, height: 600 });
    observer.observe(canvas);
    expect(typeof observer.trigger).toBe("function");
    observer.trigger?.();
    expect(observedEntries).toHaveLength(1);
    expect(observedEntries[0].target).toBe(canvas);
    expect(observedEntries[0].contentRect.width).toBe(800);
    expect(observedEntries[0].contentRect.height).toBe(600);
    observer.unobserve(canvas);
    observedEntries = [];
    observer.trigger?.();
    expect(observedEntries).toHaveLength(0);
    observer.disconnect();

    expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(false);

    canvas.setPointerCapture(7);
    expect(canvas.hasPointerCapture(7)).toBe(true);
    canvas.releasePointerCapture(7);
    expect(canvas.hasPointerCapture(7)).toBe(false);

    const rafTs = await waitForAnimationFrame();
    expect(typeof rafTs).toBe("number");
  });

  it("routes <App /> and src/shared/ipc.ts through real @tauri-apps/api/mocks (isTauriRuntime() === true)", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });

    expect(isTauriRuntime()).toBe(true);
    expect(resolveAssetUrl("C:\\Vaults\\diag.svg")).toContain("http://asset.localhost/");

    const statusBtn = screen.getByTestId("model-status-btn");
    expect(statusBtn.textContent).toContain("Modelos: Offline Setup");

    // Verify Wave 1 shell buttons satisfy >= 44x44px touch target requirement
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

    // Trigger Open Vault via plugin:dialog|open -> open_vault
    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("open-vault-btn").textContent).toContain(
        "InkMD-Estudos",
      );
    });

    const state = mounted.harness!.getState();
    expect(state.vaultOpened).toBe(true);
    expect(state.appConfigJson.lastVaultPath).toBe("C:\\Vaults\\InkMD-Estudos");
    expect(
      mounted.harness!.getInvocations("plugin:dialog|open"),
    ).toHaveLength(1);
    expect(mounted.harness!.getInvocations("open_vault")).toHaveLength(1);
  });

  it("enforces Cloud AI network guard and browser-fallback cleanup isolation", async () => {
    mounted = await renderInkMdApp({ mode: "browser-fallback" });
    expect(isTauriRuntime()).toBe(false);

    await expect(
      fetch("https://api.openai.com/v1/chat/completions"),
    ).rejects.toThrow(/Cloud AI network call forbidden/);
    expect(mounted.cloudGuard.blockedAttempts).toHaveLength(1);
    // Clear blockedAttempts so cleanupApp() assertion stays honest about test-triggered probe
    mounted.cloudGuard.blockedAttempts.length = 0;
  });

  it("handles all 15 IPC contracts, model-download-progress events, atomic sidecar sync, and path-traversal rejection", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        preferredProviderOnInstall: "DirectML",
      },
    });
    const harness = mounted.harness!;

    // 1. Model status & download with progress events
    const initialStatus = await getModelStatus();
    expect(initialStatus.ready).toBe(false);
    expect(initialStatus.executionProvider).toBe("Uninitialized");

    const progressLog: ModelDownloadProgress[] = [];
    const unlisten = await onModelDownloadProgress((evt) => {
      progressLog.push(evt);
    });
    const downloaded = await downloadModels();
    unlisten();
    expect(downloaded.ready).toBe(true);
    expect(downloaded.executionProvider).toBe("DirectML");
    expect(progressLog.length).toBeGreaterThanOrEqual(4);
    expect(progressLog.some((p) => p.stage === "downloading")).toBe(true);
    expect(progressLog.some((p) => p.stage === "ready")).toBe(true);

    // 2. Offline zip model pack validation (valid vs corrupt)
    await expect(
      importOfflineModelPack(CORRUPT_MODEL_PACK_FIXTURE.zipPath),
    ).rejects.toThrow(/SHA-256/);
    const imported = await importOfflineModelPack(
      VALID_MODEL_PACK_FIXTURE.zipPath,
    );
    expect(imported.ready).toBe(true);

    // 3. Vault CRUD + atomic .ink.json sidecar rename + deletion
    await openVault("C:\\Vaults\\InkMD-Estudos");
    const created = await createNote("Fisica/Optica.md");
    expect(created.relPath).toBe("Fisica/Optica.md");
    await saveMarkdown("Fisica/Optica.md", "# Óptica\n\nLei de Snell\n");
    await saveSidecar(
      "Fisica/Optica.md",
      makeSidecar("Fisica/Optica.md", {
        strokes: makeTextLineStrokes("snell"),
      }),
    );

    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Fisica/Optica.md")),
    ).toBe(true);

    await renameEntry("Fisica/Optica.md", "Fisica/Ondas.md");
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Fisica/Optica.md")),
    ).toBe(false);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Fisica/Ondas.md")),
    ).toBe(true);

    const loadedRenamed = await loadNote("Fisica/Ondas.md");
    expect(loadedRenamed.sidecar.noteRelPath).toBe("Fisica/Ondas.md");
    expect(loadedRenamed.markdown).not.toContain(".inkmd");

    // Search + SVG save
    const hits = await searchVault("Snell");
    expect(hits).toHaveLength(1);
    expect(hits[0].relPath).toBe("Fisica/Ondas.md");
    expect(hits[0].lineNumber).toBe(3);

    const svgEmbed = await saveSvgAsset(
      "Calculo-I/Limites.md",
      '<svg xmlns="http://www.w3.org/2000/svg"><path stroke="currentColor" d="M0 0 L10 10"/></svg>',
    );
    expect(svgEmbed).toMatch(/^!\[\[assets\/limites-diag-[0-9a-f]{6}\.svg\]\]$/);

    await deleteEntry("Fisica/Ondas.md");
    expect(harness.getState().notes.has("Fisica/Ondas.md")).toBe(false);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Fisica/Ondas.md")),
    ).toBe(false);

    // 4. Path traversal & snake_case IPC rejection
    for (const badPath of PATH_TRAVERSAL_VECTORS) {
      await expect(loadNote(badPath)).rejects.toThrow();
    }
    await expect(
      invoke("load_note", { rel_path: "Boas-Vindas.md" }),
    ).rejects.toThrow(/snake_case/);

    // 5. MockDeterministicEngine OCR + highlighter ignore + LaTeX brace balancing
    const mixedStrokes = [
      ...makeMathExpressionStrokes("lim"),
      makeStroke({ tool: "highlighter", colorRole: "amber" }),
    ];
    harness.setMockOcrResolver(() => UNBALANCED_LATEX_SAMPLES[0]);
    const mathResp = await transcribeStrokes({
      noteRelPath: "Calculo-I/Limites.md",
      kind: "math_block",
      strokes: mixedStrokes,
    });
    expect(mathResp.rawOutput).toBe("\\frac{a}{b}");
    expect(mathResp.formattedMarkdown).toBe("$$\n\\frac{a}{b}\n$$");
    expect(mathResp.warnings.length).toBeGreaterThan(0);
    expect(mathResp.elapsedMs).toBeGreaterThan(0);

    await expect(
      invoke("transcribe_strokes", {
        request: {
          noteRelPath: "Calculo-I/Limites.md",
          kind: "svg",
          strokes: mixedStrokes,
        },
      }),
    ).rejects.toThrow(/save_svg_asset/);
  });

  it("verifies homonym wikilinks disambiguation, corrupt sidecar boundary, pointer-sim, and splitter helpers", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createHomonymVaultFixture() },
    });
    const targets = await listWikilinkTargets();
    expect(targets).toContain("Notas/Resumo");
    expect(targets).toContain("Projeto/Resumo");
    expect(targets).toContain("Indice");

    mounted.harness!.injectCorruptSidecar("Notas/Resumo.md", MALFORMED_SIDECAR_JSON);
    await expect(loadNote("Notas/Resumo.md")).rejects.toThrow();

    // Pointer-sim & DOM harness helpers on SplitViewShell
    const divider = screen.getByTestId("split-divider");
    const workspace = divider.parentElement!;
    mockElementRect(workspace, { left: 0, top: 0, width: 1000, height: 600 });

    const observed: PointerEvent[] = [];
    const canvasPane = screen.getByTestId("canvas-pane");
    expectVisible(canvasPane);
    canvasPane.addEventListener("pointerdown", (e) =>
      observed.push(e as PointerEvent),
    );
    canvasPane.addEventListener("pointermove", (e) =>
      observed.push(e as PointerEvent),
    );

    drawPenStroke(
      canvasPane,
      [
        { x: 10, y: 10, pressure: 0.4 },
        { x: 20, y: 20, pressure: 0.7 },
        { x: 30, y: 30, pressure: 0.8 },
      ],
      { coalescedChunks: 2 },
    );
    expect(observed.some((e) => e.pointerType === "pen")).toBe(true);
    const moveEvt = observed.find((e) => e.type === "pointermove");
    expect(moveEvt?.getCoalescedEvents().length).toBe(2);

    const touchEvents = touchOneFinger(canvasPane, [
      { x: 50, y: 50 },
      { x: 60, y: 60 },
    ]);
    expect(touchEvents.every((e) => e.pointerType === "touch")).toBe(true);

    const pinchEvents = touchTwoFingerPinchPan(
      canvasPane,
      [
        { x: 100, y: 100 },
        { x: 80, y: 100 },
      ],
      [
        { x: 200, y: 100 },
        { x: 220, y: 100 },
      ],
    );
    expect(new Set(pinchEvents.map((e) => e.pointerId)).size).toBe(2);

    const mouseEvents = mouseDrag(canvasPane, [
      { x: 10, y: 10 },
      { x: 30, y: 30 },
    ]);
    expect(mouseEvents[0].pointerType).toBe("mouse");

    const wheelEvt = wheelZoomOrScroll(canvasPane, -120, { ctrlKey: true });
    expect(wheelEvt.ctrlKey).toBe(true);

    // Keyboard & ARIA assertions
    pressShortcut(divider, "ArrowRight");
    expectAttr(divider, "aria-valuenow", "55");
    expectPressed(screen.getByTestId("mode-split-btn"), true);

    // Verify stroke factory edge helpers
    const bottomStroke = makeNearBottomStroke(1600, 150);
    expect(bottomStroke.bbox[1]).toBe(1450);
    expect(makeDiagramStrokes("neutral")).toHaveLength(3);
    expect(EMPTY_MARKDOWN_NOTE.markdown).toBe("");
  });

  it("rejects unregistered model packs and corrupt/incomplete manifests in IPC harness", async () => {
    standaloneHarness = createTauriIpcHarness({
      modelsManifest: CORRUPT_MODELS_MANIFEST,
    });

    await expect(
      importOfflineModelPack("C:\\nonexistent\\unregistered-pack.zip"),
    ).rejects.toThrow(/não encontrado|não registrado/);
    expect((await getModelStatus()).ready).toBe(false);

    await expect(downloadModels()).rejects.toThrow();
    const statusAfterDownloadFail = await getModelStatus();
    expect(statusAfterDownloadFail.ready).toBe(false);
    expect(statusAfterDownloadFail.installedModels.every((m) => !m.installed)).toBe(
      true,
    );

    standaloneHarness.dispose();
    standaloneHarness = createTauriIpcHarness({
      modelsManifest: {
        schemaVersion: 1,
        models: [
          {
            id: "text_ocr",
            name: "Invalid Host OCR",
            fileName: "text_ocr.onnx",
            url: "https://models.local.invalid/inkmd/v1/text_ocr.onnx",
            sizeBytes: 1024,
            sha256:
              "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
          {
            id: "math_ocr",
            name: "Valid Math OCR",
            fileName: "math_ocr.onnx",
            url: "http://127.0.0.1:41999/inkmd/v1/math_ocr.onnx",
            sizeBytes: 2048,
            sha256:
              "2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae",
          },
        ],
      },
    });
    await expect(downloadModels()).rejects.toThrow(/Host de URL inválido/);
    expect((await getModelStatus()).ready).toBe(false);
  });

  it("enforces path collisions, self-nesting rejection, URL-encoded traversal, strict OCR kind, and safe LaTeX delimiter stripping", async () => {
    standaloneHarness = createTauriIpcHarness({
      vaultFixture: createHomonymVaultFixture(),
    });

    // Folder destination collision & self-nesting on rename_entry
    await expect(renameEntry("Notas", "Projeto")).rejects.toThrow(/Destino já existe/);
    await expect(renameEntry("Notas", "Notas/Sub")).rejects.toThrow(
      /dentro de si mesma/,
    );
    await expect(renameEntry("Notas", "Notas")).rejects.toThrow(
      /dentro de si mesma/,
    );
    await expect(renameEntry("Notas/Resumo.md", "Projeto")).rejects.toThrow(
      /Destino já existe/,
    );
    // State remains intact after failed renames
    expect(standaloneHarness.getState().notes.has("Notas/Resumo.md")).toBe(true);
    expect(standaloneHarness.getState().notes.has("Projeto/Resumo.md")).toBe(true);

    // Note/folder path collisions
    await expect(createNote("Notas")).rejects.toThrow(/Colisão de caminho/);
    await expect(saveMarkdown("Notas", "# collision")).rejects.toThrow(
      /Colisão de caminho/,
    );
    await expect(createFolder("Notas/Resumo.md")).rejects.toThrow(
      /Colisão de caminho/,
    );

    // URL-encoded traversal vectors
    for (const encodedBad of [
      "%2e%2e/secrets.md",
      "..%2fsecrets.md",
      "%2e/note.md",
      "a%5C..%5Cb.md",
      "%252e%252e/secrets.md",
    ]) {
      await expect(createNote(encodedBad)).rejects.toThrow(/Path traversal/);
      await expect(saveMarkdown(encodedBad, "x")).rejects.toThrow(
        /Path traversal/,
      );
    }

    // Strict kind whitelist & multi-expression LaTeX delimiter guard
    const penStrokes = makeMathExpressionStrokes("multi");
    await expect(
      invoke("transcribe_strokes", {
        request: {
          noteRelPath: "Notas/Resumo.md",
          kind: "bogus_kind",
          strokes: penStrokes,
        },
      }),
    ).rejects.toThrow(/Tipo de conversão inválido/);

    standaloneHarness.setMockOcrResolver(() => "$$x$$ + $$y$$");
    const multiBlock = await transcribeStrokes({
      noteRelPath: "Notas/Resumo.md",
      kind: "math_block",
      strokes: penStrokes,
    });
    expect(multiBlock.rawOutput).toBe("$$x$$ + $$y$$");

    standaloneHarness.setMockOcrResolver(() => "$a$ + $b$");
    const multiInline = await transcribeStrokes({
      noteRelPath: "Notas/Resumo.md",
      kind: "math_inline",
      strokes: penStrokes,
    });
    expect(multiInline.rawOutput).toBe("$a$ + $b$");

    standaloneHarness.setMockOcrResolver(() => "\\[ \\frac{1}{2} \\]");
    const singleOuter = await transcribeStrokes({
      noteRelPath: "Notas/Resumo.md",
      kind: "math_block",
      strokes: penStrokes,
    });
    expect(singleOuter.rawOutput).toBe("\\frac{1}{2}");
    expect(singleOuter.warnings.length).toBeGreaterThan(0);
  });

  it("allows local XHR/fetch pass-through in network guard and enforces display/rect rules in assertTouchTargetSize", async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) =>
      new Response(`ok:${String(input)}`, { status: 200 })) as typeof fetch;

    const guard = installCloudAiNetworkGuard();
    try {
      const localResp = await fetch("http://localhost:1420/health");
      expect(await localResp.text()).toBe("ok:http://localhost:1420/health");

      const xhr = new XMLHttpRequest();
      expect(xhr.readyState).toBe(XMLHttpRequest.UNSENT);
      xhr.open("GET", "http://localhost:1420/health");
      expect(xhr.readyState).toBe(XMLHttpRequest.OPENED);

      expect(() => {
        const blockedXhr = new XMLHttpRequest();
        blockedXhr.open("POST", "https://api.openai.com/v1/responses");
      }).toThrow(/Cloud AI XHR call forbidden/);
      expect(guard.blockedAttempts).toHaveLength(1);
      guard.blockedAttempts.length = 0;
    } finally {
      guard.restore();
      globalThis.fetch = prevFetch;
    }

    const inlineSpan = document.createElement("span");
    inlineSpan.style.display = "inline";
    inlineSpan.style.minWidth = "44px";
    inlineSpan.style.minHeight = "44px";
    document.body.appendChild(inlineSpan);
    expect(() => assertTouchTargetSize(inlineSpan, 44)).toThrow();

    const undersizedBtn = document.createElement("button");
    undersizedBtn.style.display = "inline-flex";
    undersizedBtn.style.minWidth = "44px";
    undersizedBtn.style.minHeight = "44px";
    mockElementRect(undersizedBtn, { width: 20, height: 20 });
    document.body.appendChild(undersizedBtn);
    expect(() => assertTouchTargetSize(undersizedBtn, 44)).toThrow();

    const validBtn = document.createElement("button");
    validBtn.style.display = "inline-flex";
    mockElementRect(validBtn, { width: 48, height: 44 });
    document.body.appendChild(validBtn);
    assertTouchTargetSize(validBtn, 44);
  });
});
