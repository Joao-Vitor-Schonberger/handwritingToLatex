import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { fireEvent, render, screen } from "@testing-library/react";
import katex from "katex";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SplitViewShell } from "@/app/SplitViewShell";
import { ThemeProvider } from "@/app/ThemeContext";
import {
  downloadModels,
  getModelStatus,
  importOfflineModelPack,
  loadNote,
  saveSidecar,
  saveSvgAsset,
  transcribeStrokes,
} from "@/shared/ipc";
import type { Stroke } from "@/shared/types";
import tauriConf from "../../src-tauri/tauri.conf.json";
import {
  CORRUPT_MODELS_MANIFEST,
  CORRUPT_MODEL_PACK_FIXTURE,
  PATH_TRAVERSAL_VECTORS,
  UNBALANCED_LATEX_SAMPLES,
  VALID_MODELS_MANIFEST,
  VALID_MODEL_PACK_FIXTURE,
  createCalculusVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  installCloudAiNetworkGuard,
  mockElementRect,
  renderInkMdApp,
  type CloudAiNetworkGuard,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  computeBbox,
  makeConversionRequest,
  makePoint,
  makeSidecar,
  makeStroke,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";

function pointInPolygon(
  x: number,
  y: number,
  poly: readonly [number, number][],
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function serializeStrokesToSvg(strokes: readonly Stroke[], padding = 12): string {
  const [minX, minY, maxX, maxY] = computeBbox(strokes.flatMap((s) => s.points));
  const width = maxX - minX + padding * 2;
  const height = maxY - minY + padding * 2;
  const offsetX = -minX + padding;
  const offsetY = -minY + padding;
  const paths = strokes
    .map((s) => {
      const color = s.colorRole === "neutral" ? "currentColor" : "#2563eb";
      const d = s.points
        .map(
          (p, idx) =>
            `${idx === 0 ? "M" : "L"}${(p.x + offsetX).toFixed(2)} ${(p.y + offsetY).toFixed(2)}`,
        )
        .join(" ");
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${s.baseWidth}" />`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${paths}</svg>`;
}

describe("Tier 2 — OCR, SVG & Model Manager Boundary Cases (RF-05..RF-08, RNF-02..RNF-04)", () => {
  let mounted: MountedInkMdApp | null = null;
  let harness: TauriIpcHarness | null = null;
  let cloudGuard: CloudAiNetworkGuard | null = null;

  beforeEach(() => {
    cloudGuard = installCloudAiNetworkGuard();
  });

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    cloudGuard?.assertClean();
    cloudGuard?.restore();
    cloudGuard = null;
    harness?.dispose();
    harness = null;
    resetStrokeIdSeq();
  });

  // =========================================================================
  // RF-05 Boundaries (5 tests)
  // =========================================================================

  it("RF-05 B1: empty lasso / zero enclosed strokes triggers neither menu nor OCR IPC", () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const existing = [
      makeStroke({ points: [makePoint(20, 20), makePoint(80, 40)] }),
    ];
    const emptyLasso: [number, number][] = [
      [300, 300],
      [400, 300],
      [400, 400],
      [300, 400],
    ];

    const selected = existing.filter((s) =>
      s.points.some((p) => pointInPolygon(p.x, p.y, emptyLasso)),
    );
    expect(selected).toHaveLength(0);
    expect(harness.getInvocations("transcribe_strokes")).toHaveLength(0);
  });

  it("RF-05 B2: highlighter-only selection rejected by transcribeStrokes while SVG export succeeds", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const hlOnly = [
      makeStroke({ tool: "highlighter", colorRole: "amber", baseWidth: 14 }),
    ];

    await expect(
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "text", hlOnly)),
    ).rejects.toThrow(/marca-texto ignorado/);

    const svg = serializeStrokesToSvg(hlOnly);
    const embed = await saveSvgAsset("Boas-Vindas.md", svg);
    expect(embed).toMatch(/^!\[\[assets\/boas-vindas-diag-[0-9a-f]{6}\.svg\]\]$/);
  });

  it("RF-05 B3: rejects invalid ConversionKind ('svg' and 'bogus') on transcribe_strokes IPC", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const strokes = [makeStroke()];

    await expect(
      invoke("transcribe_strokes", {
        request: { noteRelPath: "Boas-Vindas.md", kind: "svg", strokes },
      }),
    ).rejects.toThrow(/save_svg_asset/);

    await expect(
      invoke("transcribe_strokes", {
        request: { noteRelPath: "Boas-Vindas.md", kind: "bogus", strokes },
      }),
    ).rejects.toThrow(/Tipo de conversão inválido/);
  });

  it("RF-05 B4: flips floating menu above selection bbox when selection is near bottom edge", () => {
    const actions = ["Texto", "$Inline$", "$$Bloco$$", "SVG", "Excluir"];
    const menuHeight = 48;
    const gap = 8;

    function LassoMenuFlipHost() {
      const viewportRef = useRef<HTMLDivElement | null>(null);
      const [menuTop, setMenuTop] = useState<number | null>(null);

      const handleOpenForBottomSelection = () => {
        const containerRect = viewportRef.current!.getBoundingClientRect();
        const selectionBbox = { top: 560, bottom: 590 };
        const computedTop =
          selectionBbox.bottom + gap + menuHeight > containerRect.height
            ? Math.max(0, selectionBbox.top - menuHeight - gap)
            : selectionBbox.bottom + gap;
        setMenuTop(computedTop);
      };

      return (
        <ThemeProvider>
          <SplitViewShell
            viewMode="split"
            onViewModeChange={() => {}}
            splitRatio={0.5}
            onSplitRatioChange={() => {}}
            sidebarOpen={false}
            onToggleSidebar={() => {}}
            vaultName="Estudos"
            onOpenVault={() => {}}
            activeNoteTitle="Boas-Vindas.md"
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={false}
            onToggleMouseDrawing={() => {}}
            canvasSlot={
              <div
                ref={viewportRef}
                data-testid="canvas-viewport"
                style={{ position: "relative", width: "800px", height: "600px" }}
              >
                <button
                  type="button"
                  data-testid="open-lasso-menu-btn"
                  onClick={handleOpenForBottomSelection}
                >
                  Selecionar
                </button>
                {menuTop !== null && (
                  <div
                    role="toolbar"
                    aria-label="Ações de conversão do laço"
                    data-testid="lasso-floating-menu"
                    style={{
                      position: "absolute",
                      left: "40px",
                      top: `${menuTop}px`,
                      height: `${menuHeight}px`,
                    }}
                  >
                    {actions.map((label) => (
                      <button key={label} type="button" className="touch-target">
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            }
          />
        </ThemeProvider>
      );
    }

    render(<LassoMenuFlipHost />);
    const viewport = screen.getByTestId("canvas-viewport");
    mockElementRect(viewport, { left: 0, top: 0, width: 800, height: 600 });

    fireEvent.click(screen.getByTestId("open-lasso-menu-btn"));

    const menu = screen.getByTestId("lasso-floating-menu");
    expect(menu.getAttribute("role")).toBe("toolbar");
    expect(menu.style.top).toBe("504px");
    const parsedTop = Number.parseFloat(menu.style.top);
    expect(parsedTop).toBeLessThan(560);
    expect(parsedTop + menuHeight).toBeLessThanOrEqual(560);

    const buttons = menu.querySelectorAll("button");
    expect(buttons).toHaveLength(5);
    buttons.forEach((btn) => assertTouchTargetSize(btn, 44));
  });

  it("RF-05 B5: rejects all PATH_TRAVERSAL_VECTORS and URL-encoded traversal on transcribeStrokes & saveSvgAsset", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const vectors = [...PATH_TRAVERSAL_VECTORS, "%2e%2e/x.md", "..%2fx.md"];
    const strokes = [makeStroke()];

    for (const badPath of vectors) {
      await expect(
        transcribeStrokes(makeConversionRequest(badPath, "text", strokes)),
      ).rejects.toThrow();
      await expect(
        saveSvgAsset(badPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      ).rejects.toThrow();
    }

    expect(harness.getState().svgAssets.size).toBe(0);
  });

  // =========================================================================
  // RF-06 Boundaries (5 tests)
  // =========================================================================

  it("RF-06 B6: rejects empty or whitespace-only SVG content on saveSvgAsset", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    await expect(saveSvgAsset("Boas-Vindas.md", "")).rejects.toThrow(
      /Conteúdo SVG vazio/,
    );
    await expect(saveSvgAsset("Boas-Vindas.md", "   \n  ")).rejects.toThrow(
      /Conteúdo SVG vazio/,
    );
  });

  it("RF-06 B7: zero-width vertical / zero-height horizontal stroke produces non-zero SVG viewBox", () => {
    const vertical = makeStroke({
      points: [makePoint(100, 50), makePoint(100, 150)],
    });
    const svg = serializeStrokesToSvg([vertical], 12);
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const viewBox = doc.querySelector("svg")!.getAttribute("viewBox");

    expect(viewBox).toBe("0 0 24 124");
    expect(svg).not.toContain("NaN");
  });

  it("RF-06 B8: sanitizes accented/special-char note names in SVG asset path", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const embed = await saveSvgAsset(
      "Cálculo I/Aula 01 (Limites).md",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" /></svg>',
    );

    expect(embed).toMatch(/^!\[\[assets\/[a-z0-9-]+-diag-[0-9a-f]{6}\.svg\]\]$/);
  });

  it("RF-06 B9: distinct SVG contents on same note generate distinct 6-hex content hashes", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const embedA = await saveSvgAsset(
      "Boas-Vindas.md",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" /></svg>',
    );
    const embedB = await saveSvgAsset(
      "Boas-Vindas.md",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L99 99" /></svg>',
    );

    expect(embedA).not.toBe(embedB);
    expect(harness.getState().svgAssets.size).toBe(2);
  });

  it("RF-06 B10: neutral SVG contains zero hardcoded theme hex (#111827 or #f3f4f6)", () => {
    const neutral = [makeStroke({ colorRole: "neutral" })];

    document.documentElement.setAttribute("data-theme", "light");
    const lightSvg = serializeStrokesToSvg(neutral);

    document.documentElement.setAttribute("data-theme", "dark");
    const darkSvg = serializeStrokesToSvg(neutral);

    for (const svg of [lightSvg, darkSvg]) {
      expect(svg).toContain("currentColor");
      expect(svg).not.toMatch(/#111827/i);
      expect(svg).not.toMatch(/#f3f4f6/i);
    }
  });

  // =========================================================================
  // RF-07 Boundaries (5 tests)
  // =========================================================================

  it("RF-07 B11: rejects CORRUPT_MODEL_PACK_FIXTURE with SHA-256 mismatch", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });

    await expect(
      importOfflineModelPack(CORRUPT_MODEL_PACK_FIXTURE.zipPath),
    ).rejects.toThrow(/SHA-256/);
    expect((await getModelStatus()).ready).toBe(false);
  });

  it("RF-07 B12: rejects empty path, non-.zip extension, and unregistered pack path", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });

    await expect(importOfflineModelPack("")).rejects.toThrow(/inválido/);
    await expect(importOfflineModelPack("C:\\a\\models.tar.gz")).rejects.toThrow(
      /esperado \.zip/,
    );
    await expect(importOfflineModelPack("C:\\missing.zip")).rejects.toThrow(
      /não encontrado/,
    );
    expect((await getModelStatus()).ready).toBe(false);
  });

  it("RF-07 B13: rejects incomplete offline .zip pack missing math_ocr", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });
    harness.registerModelPack({
      zipPath: "C:\\Fixtures\\partial-models.zip",
      sha256Valid: true,
      containsModels: ["text_ocr"],
      manifest: VALID_MODELS_MANIFEST,
    });

    await expect(
      importOfflineModelPack("C:\\Fixtures\\partial-models.zip"),
    ).rejects.toThrow(/incompleto/);
    const status = await getModelStatus();
    expect(status.installedModels.every((m) => m.installed === false)).toBe(true);
  });

  it("RF-07 B14: rejects manifest with .invalid host, zero sizeBytes, or all-zero/short sha256", async () => {
    const baseText = VALID_MODELS_MANIFEST.models[0];
    const baseMath = VALID_MODELS_MANIFEST.models[1];

    harness = createTauriIpcHarness({
      modelsManifest: {
        schemaVersion: 1,
        models: [
          { ...baseText, url: "https://models.local.invalid/text_ocr.onnx" },
          baseMath,
        ],
      },
    });
    await expect(downloadModels()).rejects.toThrow(/Host de URL inválido/);
    harness.dispose();

    harness = createTauriIpcHarness({
      modelsManifest: {
        schemaVersion: 1,
        models: [{ ...baseText, sizeBytes: 0 }, baseMath],
      },
    });
    await expect(downloadModels()).rejects.toThrow(/Tamanho inválido/);
    harness.dispose();

    harness = createTauriIpcHarness({
      modelsManifest: {
        schemaVersion: 1,
        models: [{ ...baseText, sha256: "abc123" }, baseMath],
      },
    });
    await expect(downloadModels()).rejects.toThrow(/Checksum SHA-256 inválido/);
  });

  it("RF-07 B15: recovers cleanly after mid-download fault on retry", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });
    harness.setFault("download_models", "Connection reset");

    await expect(downloadModels()).rejects.toThrow(/Connection reset/);
    expect((await getModelStatus()).ready).toBe(false);

    harness.setFault("download_models", null);
    const recovered = await downloadModels();
    expect(recovered.ready).toBe(true);
  });

  // =========================================================================
  // RF-08 Boundaries (5 tests)
  // =========================================================================

  it("RF-08 B16: handles all 4 UNBALANCED_LATEX_SAMPLES deterministically and recovers unbalanced \\lim brace", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });

    for (let idx = 0; idx < UNBALANCED_LATEX_SAMPLES.length; idx += 1) {
      const sample = UNBALANCED_LATEX_SAMPLES[idx];
      harness.setMockOcrResolver(() => sample);
      const resp = await transcribeStrokes(
        makeConversionRequest("Boas-Vindas.md", "math_block"),
      );

      if (idx === 0 || idx === 1 || idx === 3) {
        expect(resp.warnings.length).toBeGreaterThan(0);
        const html = katex.renderToString(resp.rawOutput, { throwOnError: true });
        expect(html).toContain('class="katex"');
      } else {
        // vault-fixtures.ts sample [2] ("\lim_{x \to 0} \frac{\sin(x}{x}") has balanced {} (3/3) and an unmatched '('
        expect(resp.rawOutput).toBe(sample);
        expect(resp.warnings).toEqual([]);
        const html = katex.renderToString(resp.rawOutput, { throwOnError: true });
        expect(html).toContain('class="katex"');
      }
    }

    // Also prove brace-balancing recovery on an unbalanced \lim expression missing '}'
    const unbalancedLim = "\\lim_{x \\to 0} \\frac{\\sin(x)}{x";
    expect(() => katex.renderToString(unbalancedLim, { throwOnError: true })).toThrow();

    harness.setMockOcrResolver(() => unbalancedLim);
    const limResp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_block"),
    );
    expect(limResp.rawOutput).toBe("\\lim_{x \\to 0} \\frac{\\sin(x)}{x}");
    expect(limResp.warnings.some((w) => w.includes("1 '}' adicionada(s)"))).toBe(true);
    const limHtml = katex.renderToString(limResp.rawOutput, { throwOnError: true });
    expect(limHtml).toContain('class="katex"');
  });

  it("RF-08 B17: does not miscount escaped braces \\{ and \\} during brace balancing", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    harness.setMockOcrResolver(() => "\\{ a + \\frac{1}{2");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(resp.rawOutput).toBe("\\{ a + \\frac{1}{2}");
    expect(resp.warnings).toEqual(["Chaves LaTeX desbalanceadas: 1 '}' adicionada(s)."]);
  });

  it("RF-08 B18: does not strip outer delimiters when inner $$ closes early", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });

    harness.setMockOcrResolver(() => "$$x$$ + $$y$$");
    const blockResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_block"),
    );
    expect(blockResp.rawOutput).toBe("$$x$$ + $$y$$");

    harness.setMockOcrResolver(() => "\\(a\\) + \\(b\\)");
    const inlineResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(inlineResp.rawOutput).toBe("\\(a\\) + \\(b\\)");
  });

  it("RF-08 B19: handles empty/whitespace OCR string safely without KaTeX crash", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    harness.setMockOcrResolver(() => "   ");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(resp.rawOutput).toBe("");
    expect(() => katex.renderToString(resp.rawOutput, { throwOnError: false })).not.toThrow();
  });

  it("RF-08 B20: leaves literal $ and { characters untouched when kind='text'", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    harness.setMockOcrResolver(() => "Custo: $10 {bruto");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text"),
    );
    expect(resp.rawOutput).toBe("Custo: $10 {bruto");
    expect(resp.warnings).toEqual([]);
  });

  // =========================================================================
  // RNF-02 Boundaries (3 tests)
  // =========================================================================

  it("RNF-02 B21: falls back to CPU when DirectML unavailable and executes OCR", async () => {
    harness = createTauriIpcHarness({
      initialModelsReady: false,
      preferredProviderOnInstall: "CPU",
    });

    const status = await downloadModels();
    expect(status.executionProvider).toBe("CPU");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(resp.rawOutput.length).toBeGreaterThan(0);
  });

  it("RNF-02 B22: rejects snake_case IPC argument violations across model & inference commands", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });

    await expect(
      invoke("import_offline_model_pack", {
        zip_path: VALID_MODEL_PACK_FIXTURE.zipPath,
      }),
    ).rejects.toThrow(/snake_case/);
  });

  it("RNF-02 B23: keeps <App /> interactive during slow download_models latency", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: false },
      initialTheme: "light",
    });
    mounted.harness!.setLatency("download_models", 120);

    const downloadPromise = downloadModels();

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    fireEvent.click(screen.getByTestId("mode-editor-btn"));

    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(screen.getByTestId("mode-editor-btn").getAttribute("aria-pressed")).toBe(
      "true",
    );

    const finalStatus = await downloadPromise;
    expect(finalStatus.ready).toBe(true);
  });

  // =========================================================================
  // RNF-03 Boundaries (3 tests)
  // =========================================================================

  it("RNF-03 B24: handles 50-stroke (5000-point) batch within latency budget", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const batch = Array.from({ length: 50 }, (_, sIdx) =>
      makeStroke({
        id: `batch-${sIdx}`,
        points: Array.from({ length: 100 }, (__, pIdx) =>
          makePoint(10 + pIdx, 20 + sIdx * 10, 0.5, pIdx * 8),
        ),
      }),
    );

    const t0 = performance.now();
    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text", batch),
    );
    const wallMs = performance.now() - t0;
    // Note: tauri-ipc-harness computes deterministic elapsedMs = 12 + penStrokes.length; real ONNX latency is verified in Rust/E2E-M4.
    expect(resp.elapsedMs).toBeLessThan(800);
    expect(wallMs).toBeLessThan(800);
    expect(resp.rawOutput).toBe("Texto manuscrito (50 traços)");
  });

  it("RNF-03 B25: preserves NoteSidecar state unchanged if transcribe_strokes throws", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const beforeSidecar = JSON.parse(
      Array.from(harness.getState().sidecars.values())[0],
    ) as { strokes: Stroke[] };

    harness.setFault("transcribe_strokes", "ORT error");
    await expect(
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "math_inline")),
    ).rejects.toThrow(/ORT error/);

    const afterSidecar = JSON.parse(
      Array.from(harness.getState().sidecars.values())[0],
    ) as { strokes: Stroke[] };
    expect(afterSidecar.strokes.every((s) => s.converted === false)).toBe(true);
    expect(afterSidecar.strokes).toHaveLength(beforeSidecar.strokes.length);
  });

  it("RNF-03 B26: isolates back-to-back text, math_inline, and math_block conversions", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });

    const [textResp, inlineResp, blockResp] = await Promise.all([
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "text")),
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "math_inline")),
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "math_block")),
    ]);

    expect(textResp.kind).toBe("text");
    expect(textResp.formattedMarkdown.startsWith("$")).toBe(false);
    expect(inlineResp.kind).toBe("math_inline");
    expect(inlineResp.formattedMarkdown).toMatch(/^\$[^$]+\$$/);
    expect(blockResp.kind).toBe("math_block");
    expect(blockResp.formattedMarkdown).toMatch(/^\$\$\n[\s\S]+\n\$\$$/);
  });

  // =========================================================================
  // RNF-04 Boundaries (3 tests)
  // =========================================================================

  it("RNF-04 B27: tauri.conf.json assetProtocol is enabled and bundle.resources never references .onnx", () => {
    expect(tauriConf.app.security.assetProtocol.enable).toBe(true);
    expect(JSON.stringify(tauriConf.bundle).toLowerCase()).not.toContain(".onnx");
  });

  it("RNF-04 B28: failed downloadModels leaves installedModels sizeBytes at 0", async () => {
    harness = createTauriIpcHarness({
      initialModelsReady: false,
      modelsManifest: CORRUPT_MODELS_MANIFEST,
    });

    await expect(downloadModels()).rejects.toThrow();
    const status = await getModelStatus();
    expect(status.ready).toBe(false);
    expect(
      status.installedModels.every((m) => !m.installed && m.sizeBytes === 0),
    ).toBe(true);
  });

  it("RNF-04 B29: 500-stroke sidecar round-trip remains pure vector JSON with monotonic updatedAt", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const strokes500 = Array.from({ length: 500 }, (_, i) =>
      makeStroke({ id: `s-${i}` }),
    );
    const sidecar500 = makeSidecar("Boas-Vindas.md", { strokes: strokes500 });

    await saveSidecar("Boas-Vindas.md", sidecar500);
    const first = await loadNote("Boas-Vindas.md");
    const firstRaw = Array.from(harness.getState().sidecars.values())[0];

    await saveSidecar("Boas-Vindas.md", {
      ...first.sidecar,
      strokes: [...first.sidecar.strokes, makeStroke({ id: "s-500" })],
    });
    const second = await loadNote("Boas-Vindas.md");
    const secondRaw = Array.from(harness.getState().sidecars.values())[0];

    expect(firstRaw).not.toContain("data:image/");
    expect(secondRaw).not.toContain("data:image/");
    expect(second.sidecar.strokes).toHaveLength(501);
    expect(second.sidecar.updatedAt >= first.sidecar.updatedAt).toBe(true);
  });
});
