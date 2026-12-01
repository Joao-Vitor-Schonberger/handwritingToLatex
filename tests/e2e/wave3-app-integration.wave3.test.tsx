import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "@/app/App";
import {
  VALID_MODEL_PACK_FIXTURE,
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  mockElementRect,
  pressShortcut,
  renderInkMdApp,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  drawPenStroke,
  mouseDrag,
  touchOneFinger,
  touchTwoFingerPinchPan,
} from "./helpers/pointer-sim";
import { resetStrokeIdSeq } from "./helpers/stroke-factory";
import { encodeSidecarPath } from "./helpers/tauri-ipc-harness";

describe("Wave 3 — Full <App /> UI-Driven Integration Suite (EPIC-06 Phase 1)", () => {
  let mounted: MountedInkMdApp | null = null;
  let origGetClientRects: (() => DOMRectList) | undefined;
  let origGetBoundingClientRect: (() => DOMRect) | undefined;
  let origElementFromPoint: ((x: number, y: number) => Element | null) | undefined;

  beforeEach(() => {
    // Scoped CodeMirror 6 jsdom Range/elementFromPoint polyfills (restored in afterEach)
    if (typeof Range !== "undefined") {
      origGetClientRects = Range.prototype.getClientRects;
      origGetBoundingClientRect = Range.prototype.getBoundingClientRect;

      if (!Range.prototype.getClientRects) {
        Range.prototype.getClientRects = () =>
          ({
            length: 0,
            item: () => null,
            [Symbol.iterator]: function* () {},
          }) as unknown as DOMRectList;
      }
      if (!Range.prototype.getBoundingClientRect) {
        Range.prototype.getBoundingClientRect = () =>
          ({
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            width: 0,
            height: 0,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          }) as DOMRect;
      }
    }

    if (typeof document !== "undefined" && !document.elementFromPoint) {
      origElementFromPoint = document.elementFromPoint;
      document.elementFromPoint = () => null;
    }
  });

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    resetStrokeIdSeq();

    if (typeof Range !== "undefined") {
      if (origGetClientRects) {
        Range.prototype.getClientRects = origGetClientRects;
      } else {
        delete (Range.prototype as { getClientRects?: unknown }).getClientRects;
      }
      if (origGetBoundingClientRect) {
        Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
      } else {
        delete (Range.prototype as { getBoundingClientRect?: unknown })
          .getBoundingClientRect;
      }
    }
    if (typeof document !== "undefined") {
      if (origElementFromPoint) {
        document.elementFromPoint = origElementFromPoint;
      } else {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
    }
  });

  it("W3-01: First-run Model Setup Modal -> offline .zip import -> status badge updates to DirectML/CPU", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: false,
        requireModelsReadyForOcr: true,
        preferredProviderOnInstall: "DirectML",
        dialogSelection: VALID_MODEL_PACK_FIXTURE.zipPath,
      },
    });
    const harness = mounted.harness!;

    const statusBtn = screen.getByTestId("model-status-btn");
    expect(statusBtn.textContent).toContain("Modelos: Offline Setup");

    if (!screen.queryByRole("dialog")) {
      fireEvent.click(statusBtn);
    }

    const dialog = await screen.findByRole("dialog");
    const importBtn = within(dialog).getByRole("button", {
      name: /importar.*\.zip|pacote offline|\.zip/i,
    });
    assertTouchTargetSize(importBtn, 44);
    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(harness.getInvocations("import_offline_model_pack").length).toBeGreaterThanOrEqual(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId("model-status-btn").textContent).toMatch(
        /ONNX:\s*(DirectML|CPU)/i,
      );
    });
  });

  it("W3-02: Vault Sidebar -> open vault, select note, and navigate via Quick Search (Ctrl+P)", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    const sidebar = screen.getByTestId("vault-sidebar");

    await within(sidebar).findByText(/Calculo-I/i);
    if (!within(sidebar).queryByText(/Limites/i)) {
      fireEvent.click(within(sidebar).getByText(/Calculo-I/i));
    }

    await waitFor(() => {
      expect(within(sidebar).getByText(/Limites/i)).toBeTruthy();
    });

    fireEvent.click(within(sidebar).getByText(/Limites/i));
    await waitFor(() => {
      expect(
        harness
          .getInvocations("load_note")
          .some((inv) => inv.args?.relPath === "Calculo-I/Limites.md"),
      ).toBe(true);
    });
    expect(screen.getByTestId("active-note-title").textContent).toMatch(
      /Limites/i,
    );

    pressShortcut(document.body, "p", { ctrlKey: true });
    const searchInput = await waitFor(
      () =>
        screen.queryByRole("searchbox") ??
        screen.getByPlaceholderText(/buscar|pesquisar/i),
    );
    fireEvent.change(searchInput, { target: { value: "Energia" } });

    const hitItem = await waitFor(() => {
      const searchDialog = screen.queryByRole("dialog");
      if (searchDialog && !sidebar.contains(searchDialog)) {
        const dialogHit =
          within(searchDialog).queryAllByText(
            /Conservação de Energia|Energia/i,
          )[0] ?? null;
        if (dialogHit) {
          return dialogHit;
        }
      }
      const outsideMatches = screen
        .queryAllByText(/Conservação de Energia|Energia/i)
        .filter((el) => !sidebar.contains(el) && el !== searchInput);
      expect(outsideMatches.length).toBeGreaterThan(0);
      return outsideMatches[0];
    });
    fireEvent.click(hitItem);

    await waitFor(() => {
      expect(
        harness
          .getInvocations("load_note")
          .some((inv) => inv.args?.relPath === "Fisica/Energia.md"),
      ).toBe(true);
    });
  });

  it("W3-03: Ink Canvas strict palm rejection, 2-finger pan/pinch, pen coalescing & 800ms debounced save_sidecar", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().vaultOpened).toBe(true);
    });

    const sidebar = screen.getByTestId("vault-sidebar");
    const canvasPane = screen.getByTestId("canvas-pane");
    const editorPane = screen.getByTestId("editor-pane");
    if (
      !/Boas-Vindas/i.test(
        screen.getByTestId("active-note-title").textContent ?? "",
      ) ||
      !editorPane.querySelector(".cm-content")
    ) {
      const welcomeNode = await within(sidebar).findByText(/Boas-Vindas/i);
      fireEvent.click(welcomeNode);
    }
    await waitFor(() => {
      expect(screen.getByTestId("active-note-title").textContent).toMatch(
        /Boas-Vindas/i,
      );
    });

    const canvasEls = canvasPane.querySelectorAll("canvas");
    expect(canvasEls.length).toBeGreaterThanOrEqual(1);
    const interactionTarget = canvasEls[canvasEls.length - 1];
    mockElementRect(interactionTarget, { left: 0, top: 0, width: 800, height: 600 });

    // Verify canvas tool buttons satisfy >= 44x44px touch targets
    for (const toolName of [/caneta|pen/i, /marca-texto|highlighter/i, /borracha|eraser/i, /laço|lasso/i]) {
      const btn = within(canvasPane).getByRole("button", { name: toolName });
      assertTouchTargetSize(btn, 44);
    }

    // Ensure Dev Mouse Mode is OFF before testing mouse rejection
    const mouseDevBtn = screen.getByTestId("toggle-mouse-dev-btn");
    if (mouseDevBtn.getAttribute("aria-pressed") === "true") {
      fireEvent.click(mouseDevBtn);
    }

    harness.clearInvocations();
    touchOneFinger(interactionTarget, [
      { x: 100, y: 100 },
      { x: 180, y: 180 },
    ]);
    mouseDrag(interactionTarget, [
      { x: 120, y: 120 },
      { x: 200, y: 140 },
    ]);

    // Wait past 800ms debounce window to confirm neither touch nor disabled-mouse persisted a stroke
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(harness.getInvocations("save_sidecar")).toHaveLength(0);

    // Draw real pen stroke -> triggers 800ms debounced save_sidecar
    drawPenStroke(
      interactionTarget,
      [
        { x: 120, y: 140, pressure: 0.5 },
        { x: 180, y: 170, pressure: 0.75 },
        { x: 240, y: 150, pressure: 0.65 },
      ],
      { coalescedChunks: 2, pressure: 0.75 },
    );

    await waitFor(
      () => {
        expect(harness.getInvocations("save_sidecar").length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 2500 },
    );

    // 2-finger touch gesture pans/zooms without adding extra strokes
    const sidecarBeforePinch = harness
      .getInvocations("save_sidecar")
      .slice(-1)[0]?.args?.sidecar as { strokes?: unknown[] } | undefined;
    const strokesAfterPen = sidecarBeforePinch?.strokes?.length ?? 0;
    expect(strokesAfterPen).toBeGreaterThanOrEqual(1);

    touchTwoFingerPinchPan(
      interactionTarget,
      [
        { x: 200, y: 300 },
        { x: 160, y: 280 },
      ],
      [
        { x: 320, y: 300 },
        { x: 380, y: 280 },
      ],
    );

    // Wait past 800ms debounce window; viewport pan/pinch may save viewport, but must add 0 strokes
    await new Promise((r) => setTimeout(r, 950));

    const lastSidecarArg = harness
      .getInvocations("save_sidecar")
      .slice(-1)[0]?.args?.sidecar as { strokes?: unknown[] } | undefined;
    expect(lastSidecarArg?.strokes?.length ?? 0).toBe(strokesAfterPen);

    const persistedSidecarRaw = harness
      .getState()
      .sidecars.get(encodeSidecarPath("Boas-Vindas.md"));
    expect(persistedSidecarRaw).toBeDefined();
    const persistedSidecar = JSON.parse(persistedSidecarRaw!) as {
      strokes?: unknown[];
    };
    expect(persistedSidecar.strokes?.length ?? 0).toBe(strokesAfterPen);
  });

  it("W3-04: Lasso selection -> Floating Menu ($$Bloco$$ & SVG) -> CodeMirror insertion, KaTeX & converted: true", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().vaultOpened).toBe(true);
    });

    const sidebar = screen.getByTestId("vault-sidebar");
    const canvasPane = screen.getByTestId("canvas-pane");
    const editorPane = screen.getByTestId("editor-pane");
    if (
      !/Boas-Vindas/i.test(
        screen.getByTestId("active-note-title").textContent ?? "",
      ) ||
      !editorPane.querySelector(".cm-content")
    ) {
      const welcomeNode = await within(sidebar).findByText(/Boas-Vindas/i);
      fireEvent.click(welcomeNode);
    }
    const cmContent = await waitFor(() => {
      expect(screen.getByTestId("active-note-title").textContent).toMatch(
        /Boas-Vindas/i,
      );
      const el = editorPane.querySelector(".cm-content");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    const canvasEls = canvasPane.querySelectorAll("canvas");
    const interactionTarget = canvasEls[canvasEls.length - 1];
    mockElementRect(interactionTarget, { left: 0, top: 0, width: 800, height: 600 });

    // Draw stroke, then lasso around it
    drawPenStroke(interactionTarget, [
      { x: 90, y: 90, pressure: 0.6 },
      { x: 160, y: 120, pressure: 0.7 },
    ]);

    const lassoBtn = within(canvasPane).getByRole("button", {
      name: /laço|lasso/i,
    });
    fireEvent.click(lassoBtn);

    drawPenStroke(interactionTarget, [
      { x: 60, y: 60 },
      { x: 200, y: 60 },
      { x: 200, y: 160 },
      { x: 60, y: 160 },
      { x: 60, y: 60 },
    ]);

    // Assert floating menu buttons appear and meet >= 44x44px
    for (const label of [/texto/i, /\$inline\$/i, /\$\$bloco\$\$/i, /svg/i, /excluir/i]) {
      const actionBtn = await within(canvasPane).findByRole("button", {
        name: label,
      });
      assertTouchTargetSize(actionBtn, 44);
    }

    // Trigger $$Bloco$$ OCR conversion
    fireEvent.click(
      within(canvasPane).getByRole("button", { name: /\$\$bloco\$\$/i }),
    );
    await waitFor(() => {
      expect(harness.getInvocations("transcribe_strokes").length).toBeGreaterThanOrEqual(1);
    });
    await waitFor(
      () => {
        expect(
          harness
            .getInvocations("save_markdown")
            .some(
              (inv) =>
                typeof inv.args?.markdown === "string" &&
                inv.args.markdown.includes("$$"),
            ),
        ).toBe(true);
      },
      { timeout: 2500 },
    );

    // Move cursor outside newly inserted block (to line 1 at Boas-Vindas) so Live Preview renders widgets
    const moveCursorToFirstLine = () => {
      cmContent.focus();
      const firstLine = cmContent.querySelector(".cm-line");
      if (firstLine) {
        fireEvent.mouseDown(firstLine);
        fireEvent.click(firstLine);
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          const targetNode = firstLine.firstChild ?? firstLine;
          range.setStart(targetNode, 0);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
        }
      }
      fireEvent.keyDown(cmContent, {
        key: "Home",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      fireEvent.keyDown(cmContent, {
        key: "PageUp",
        bubbles: true,
        cancelable: true,
      });
    };
    moveCursorToFirstLine();

    await waitFor(() => {
      expect(editorPane.querySelector(".katex-display")).not.toBeNull();
    });

    // Verify sidecar marks stroke converted: true
    await waitFor(
      () => {
        const rawSidecar = harness
          .getState()
          .sidecars.get(encodeSidecarPath("Boas-Vindas.md"));
        expect(rawSidecar).toBeDefined();
        const parsed = JSON.parse(rawSidecar!) as {
          strokes: Array<{ converted: boolean }>;
        };
        expect(parsed.strokes.some((s) => s.converted)).toBe(true);
      },
      { timeout: 2500 },
    );

    // Re-select Lasso tool before drawing second lasso -> export SVG -> save_svg_asset -> asset:// / inline <svg>
    fireEvent.click(
      within(canvasPane).getByRole("button", { name: /laço|lasso/i }),
    );
    drawPenStroke(interactionTarget, [
      { x: 60, y: 60 },
      { x: 200, y: 60 },
      { x: 200, y: 160 },
      { x: 60, y: 160 },
      { x: 60, y: 60 },
    ]);
    fireEvent.click(
      await within(canvasPane).findByRole("button", { name: /svg/i }),
    );
    await waitFor(() => {
      expect(harness.getInvocations("save_svg_asset").length).toBeGreaterThanOrEqual(1);
    });
    const svgValues = Array.from(harness.getState().svgAssets.values());
    expect(svgValues.some((svg) => svg.includes("currentColor"))).toBe(true);

    // Ensure cursor is outside the newly inserted SVG embed line so Live Preview renders it
    await waitFor(() => {
      const hasAssetImg = Array.from(
        editorPane.querySelectorAll("img:not(.cm-widgetBuffer)"),
      ).some((img) =>
        /^http:\/\/asset\.localhost\//.test(img.getAttribute("src") ?? ""),
      );
      const hasInlineSvg = Array.from(
        editorPane.querySelectorAll(".cm-editor svg"),
      ).some((svg) => svg.outerHTML.includes("currentColor"));
      if (!hasAssetImg && !hasInlineSvg && /\.svg/i.test(cmContent.textContent ?? "")) {
        const nonSvgLine = Array.from(cmContent.querySelectorAll(".cm-line")).find(
          (line) => !/\.svg/i.test(line.textContent ?? ""),
        );
        if (nonSvgLine) {
          fireEvent.mouseDown(nonSvgLine);
          fireEvent.click(nonSvgLine);
        }
      }
      expect(hasAssetImg || hasInlineSvg).toBe(true);
    });
  });

  it("W3-05: CodeMirror 6 Live Preview, focus-preserving Touch Toolbar (>=44px) & clean Markdown save", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createHomonymVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Homonimos",
      },
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().vaultOpened).toBe(true);
    });

    const sidebar = screen.getByTestId("vault-sidebar");
    const editorPane = screen.getByTestId("editor-pane");
    if (
      !/[ÍI]ndice/i.test(
        screen.getByTestId("active-note-title").textContent ?? "",
      ) ||
      !editorPane.querySelector(".cm-content")
    ) {
      const indiceNode = await within(sidebar).findByText(/Indice|[ÍI]ndice/i);
      fireEvent.click(indiceNode);
    }

    const cmContent = await waitFor(() => {
      const el = editorPane.querySelector(".cm-content");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    cmContent.focus();
    expect(document.activeElement).toBe(cmContent);

    // Expand Touch Toolbar if collapsed by default, verify >= 44x44px and focus preservation
    let fracBtn = within(editorPane).queryByRole("button", {
      name: /\\frac\{\}\{\}|fração/i,
    });
    if (!fracBtn) {
      const toggleBarBtn = within(editorPane).getByRole("button", {
        name: /barra de toque|touch toolbar|teclado/i,
      });
      assertTouchTargetSize(toggleBarBtn, 44);
      fireEvent.click(toggleBarBtn);
      fracBtn = await within(editorPane).findByRole("button", {
        name: /\\frac\{\}\{\}|fração/i,
      });
    }
    assertTouchTargetSize(fracBtn, 44);
    fireEvent.pointerDown(fracBtn, { pointerType: "touch" });
    fireEvent.click(fracBtn);
    expect(editorPane.querySelector(".cm-editor")?.contains(document.activeElement)).toBe(
      true,
    );

    await waitFor(
      () => {
        const saves = harness.getInvocations("save_markdown");
        expect(saves.length).toBeGreaterThanOrEqual(1);
        expect(
          saves.some(
            (inv) =>
              typeof inv.args?.markdown === "string" &&
              inv.args.markdown.includes("\\frac{"),
          ),
        ).toBe(true);
      },
      { timeout: 2500 },
    );
    for (const note of harness.getState().notes.values()) {
      expect(note.markdown).not.toContain(".inkmd");
    }
  });

  it("W3-06: Light/Dark Theme toggle, Split ratio & reload persistence across <App /> remount", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        vaultFixture: createCalculusVaultFixture(),
        initialModelsReady: true,
        dialogSelection: "C:\\Vaults\\InkMD-Estudos",
      },
      initialTheme: "light",
    });
    const harness = mounted.harness!;

    fireEvent.click(screen.getByTestId("open-vault-btn"));
    await waitFor(() => {
      expect(harness.getState().vaultOpened).toBe(true);
    });

    const divider = screen.getByTestId("split-divider");
    mockElementRect(divider.parentElement!, {
      left: 0,
      top: 0,
      width: 1000,
      height: 600,
    });
    act(() => {
      const dragEvents = mouseDrag(divider, [
        { x: 500, y: 200 },
        { x: 700, y: 200 },
      ]);
      if (dragEvents[1] && typeof dragEvents[1].clientX !== "number") {
        fireEvent.pointerDown(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 500,
          clientY: 200,
          button: 0,
          buttons: 1,
        });
        fireEvent.pointerMove(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 700,
          clientY: 200,
          buttons: 1,
        });
        fireEvent.pointerUp(divider, {
          pointerId: 2,
          pointerType: "mouse",
          clientX: 700,
          clientY: 200,
          button: 0,
          buttons: 0,
        });
      }
    });
    expect(divider.getAttribute("aria-valuenow")).toBe("70");

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem("inkmd:theme")).toBe("dark");

    mounted.renderResult.unmount();
    const remounted = render(createElement(App));
    try {
      await waitFor(() => {
        expect(
          screen.getByTestId("model-status-btn").textContent ?? "",
        ).not.toContain("Carregando...");
        expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
        expect(document.documentElement.style.colorScheme).toBe("dark");
        const remountedDivider = screen.queryByTestId("split-divider");
        const remountedVaultBtn = screen.getByTestId("open-vault-btn");
        const splitRestored =
          remountedDivider?.getAttribute("aria-valuenow") === "70";
        const vaultRestored = /InkMD-Estudos/i.test(
          remountedVaultBtn.textContent ?? "",
        );
        expect(splitRestored).toBe(true);
        expect(vaultRestored).toBe(true);
      });
    } finally {
      remounted.unmount();
      mounted.cloudGuard.assertClean();
    }
  });
});
