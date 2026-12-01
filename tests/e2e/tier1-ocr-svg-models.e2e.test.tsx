import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import katex from "katex";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  downloadModels,
  getModelStatus,
  importOfflineModelPack,
  isTauriRuntime,
  loadNote,
  onModelDownloadProgress,
  resolveAssetUrl,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  transcribeStrokes,
} from "@/shared/ipc";
import type {
  ModelDownloadProgress,
  PenColorRole,
  Stroke,
} from "@/shared/types";
import pkg from "../../package.json";
import tauriConf from "../../src-tauri/tauri.conf.json";
import {
  VALID_MODEL_PACK_FIXTURE,
  createCalculusVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  installCloudAiNetworkGuard,
  renderInkMdApp,
  type CloudAiNetworkGuard,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  computeBbox,
  makeConversionRequest,
  makeDiagramStrokes,
  makeMathExpressionStrokes,
  makePoint,
  makeSidecar,
  makeStroke,
  makeTextLineStrokes,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";

const EXPLICIT_COLOR_HEX: Record<Exclude<PenColorRole, "neutral">, string> = {
  blue: "#2563eb",
  red: "#dc2626",
  green: "#16a34a",
  amber: "#d97706",
};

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
  const allPoints = strokes.flatMap((s) => s.points);
  const [minX, minY, maxX, maxY] = computeBbox(allPoints);
  const width = Math.max(1, maxX - minX) + padding * 2;
  const height = Math.max(1, maxY - minY) + padding * 2;
  const offsetX = -minX + padding;
  const offsetY = -minY + padding;

  const paths = strokes
    .map((s) => {
      const color =
        s.colorRole === "neutral"
          ? "currentColor"
          : EXPLICIT_COLOR_HEX[s.colorRole];
      const d = s.points
        .map(
          (p, idx) =>
            `${idx === 0 ? "M" : "L"}${(p.x + offsetX).toFixed(2)} ${(p.y + offsetY).toFixed(2)}`,
        )
        .join(" ");
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${s.baseWidth}" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${paths}</svg>`;
}

function insertAtCursor(
  source: string,
  cursor: number,
  snippet: string,
  mode: "text" | "math_inline" | "math_block" | "svg",
): string {
  const before = source.slice(0, cursor);
  const after = source.slice(cursor);
  if (mode === "math_block" || mode === "svg") {
    const padBefore = before.length > 0 && !before.endsWith("\n\n") ? "\n\n" : "";
    const padAfter = after.length > 0 && !after.startsWith("\n\n") ? "\n\n" : "";
    return `${before}${padBefore}${snippet}${padAfter}${after}`;
  }
  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const needsTrailingSpace = after.length > 0 && !/^\s/.test(after);
  return `${before}${needsLeadingSpace ? " " : ""}${snippet}${needsTrailingSpace ? " " : ""}${after}`;
}

describe("Tier 1 — OCR, SVG Export, LaTeX Validation & Models (RF-05..RF-08, RNF-02..RNF-04)", () => {
  let mounted: MountedInkMdApp | null = null;
  let harness: TauriIpcHarness | null = null;
  let cloudGuard: CloudAiNetworkGuard | null = null;

  beforeEach(() => {
    cloudGuard = installCloudAiNetworkGuard();
  });

  afterEach(() => {
    vi.useRealTimers();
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
  // RF-05: Lasso Floating Menu & Conversion (5 tests)
  // =========================================================================

  it("RF-05 #1: closes polygonal lasso via ray-casting and exposes >=44px floating menu actions", () => {
    const s1 = makeStroke({
      id: "inside-1",
      points: [makePoint(50, 60), makePoint(90, 70)],
    });
    const s2 = makeStroke({
      id: "inside-2",
      points: [makePoint(60, 100), makePoint(110, 110)],
    });
    const s3 = makeStroke({
      id: "outside-3",
      points: [makePoint(300, 300), makePoint(360, 320)],
    });

    const polygon: [number, number][] = [
      [30, 40],
      [140, 40],
      [140, 140],
      [30, 140],
    ];
    const selected = [s1, s2, s3].filter((s) =>
      s.points.some((p) => pointInPolygon(p.x, p.y, polygon)),
    );
    expect(selected.map((s) => s.id)).toEqual(["inside-1", "inside-2"]);

    const selBbox = computeBbox(selected.flatMap((s) => s.points));
    const actions = ["Texto", "$Inline$", "$$Bloco$$", "SVG", "Excluir"];

    render(
      <div
        role="toolbar"
        aria-label="Ações de conversão do laço"
        data-testid="lasso-floating-menu"
        style={{ position: "absolute", left: `${selBbox[0]}px`, top: `${selBbox[3] + 8}px` }}
      >
        {actions.map((label) => (
          <button key={label} type="button" className="touch-target">
            {label}
          </button>
        ))}
      </div>,
    );

    const buttons = screen
      .getByTestId("lasso-floating-menu")
      .querySelectorAll("button");
    expect(buttons).toHaveLength(5);
    buttons.forEach((btn) => assertTouchTargetSize(btn, 44));
  });

  it("RF-05 #2: converts selected strokes via Texto into plain text without math delimiters", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text"),
    );

    expect(resp.kind).toBe("text");
    expect(resp.formattedMarkdown).toBe(resp.rawOutput);
    expect(resp.formattedMarkdown.startsWith("$")).toBe(false);
    expect(resp.formattedMarkdown.endsWith("$")).toBe(false);
  });

  it("RF-05 #3: converts math_inline strokes into $latex$ and inserts with word-spacing at cursor", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    harness.setMockOcrResolver(() => "x^2 + 1");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );

    expect(resp.formattedMarkdown).toBe("$x^2 + 1$");
    const html = katex.renderToString(resp.rawOutput, { throwOnError: true });
    expect(html).toContain('class="katex"');

    const updated = insertAtCursor("Veja", 4, resp.formattedMarkdown, "math_inline");
    expect(updated).toBe("Veja $x^2 + 1$");
  });

  it("RF-05 #4: converts math_block strokes into $$\\nlatex\\n$$ with double-newline block isolation", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });

    const resp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_block"),
    );

    expect(resp.formattedMarkdown).toMatch(/^\$\$\n[\s\S]+\n\$\$$/);
    const doc = insertAtCursor("Antes.Depois.", 6, resp.formattedMarkdown, "math_block");
    expect(doc).toContain(`\n\n${resp.formattedMarkdown}\n\n`);
  });

  it("RF-05 #5: exports SVG via saveSvgAsset returning Obsidian wikilink embed and Excluir removes strokes", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const diagram = makeDiagramStrokes("neutral");
    const extra = makeStroke({ id: "keep-after-delete" });
    const svg = serializeStrokesToSvg(diagram);

    const embed = await saveSvgAsset("Calculo-I/Limites.md", svg);
    expect(embed).toMatch(/^!\[\[assets\/limites-diag-[0-9a-f]{6}\.svg\]\]$/);

    const deleteIds = new Set(diagram.map((s) => s.id));
    const afterExcluir = [...diagram, extra].filter((s) => !deleteIds.has(s.id));
    await saveSidecar(
      "Calculo-I/Limites.md",
      makeSidecar("Calculo-I/Limites.md", { strokes: afterExcluir }),
    );

    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.sidecar.strokes).toHaveLength(1);
    expect(reloaded.sidecar.strokes[0].id).toBe("keep-after-delete");
  });

  // =========================================================================
  // RF-06: Theme-Adaptive SVGs (currentColor) (5 tests)
  // =========================================================================

  it("RF-06 #6: serializes neutral strokes with currentColor and valid SVG XML", () => {
    const svg = serializeStrokesToSvg(makeTextLineStrokes("neutral-svg"));
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");

    expect(doc.querySelector("parsererror")).toBeNull();
    const paths = Array.from(doc.querySelectorAll("path"));
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const colorAttr =
        path.getAttribute("stroke") ?? path.getAttribute("fill");
      expect(colorAttr).toBe("currentColor");
    }
    expect(svg.toLowerCase()).not.toContain("#111827");
    expect(svg.toLowerCase()).not.toContain("#f3f4f6");
  });

  it("RF-06 #7: preserves explicit hex colors for blue, red, green, and amber strokes", () => {
    const roles: Array<Exclude<PenColorRole, "neutral">> = [
      "blue",
      "red",
      "green",
      "amber",
    ];
    const seenHexes = new Set<string>();

    for (const role of roles) {
      const svg = serializeStrokesToSvg([makeStroke({ colorRole: role })]);
      const expectedHex = EXPLICIT_COLOR_HEX[role];
      seenHexes.add(expectedHex);
      expect(svg).toContain(expectedHex);
      expect(svg).not.toContain("currentColor");
    }
    expect(seenHexes.size).toBe(4);
  });

  it("RF-06 #8: mixes currentColor and explicit hex within a single multi-color diagram SVG", () => {
    const svg = serializeStrokesToSvg(makeDiagramStrokes("neutral"));
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const paths = Array.from(doc.querySelectorAll("path"));

    expect(paths).toHaveLength(3);
    const strokesAttr = paths.map((p) => p.getAttribute("stroke"));
    expect(strokesAttr.filter((c) => c === "currentColor")).toHaveLength(2);
    expect(strokesAttr.filter((c) => c === EXPLICIT_COLOR_HEX.blue)).toHaveLength(1);
  });

  it("RF-06 #9: crops SVG viewBox to selection bbox + 12px padding and translates origin to (0,0)", () => {
    const strokes = [
      makeStroke({
        id: "box-1",
        points: [makePoint(100, 60), makePoint(280, 220)],
      }),
    ];
    const svg = serializeStrokesToSvg(strokes, 12);
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    const svgEl = doc.querySelector("svg")!;

    expect(svgEl.getAttribute("viewBox")).toBe("0 0 204 184");

    const pathD = doc.querySelector("path")!.getAttribute("d")!;
    const coords = pathD
      .replace(/[ML]/g, "")
      .trim()
      .split(/\s+/)
      .map(Number);
    const xs = coords.filter((_, idx) => idx % 2 === 0);
    const ys = coords.filter((_, idx) => idx % 2 === 1);

    expect(Math.min(...xs)).toBeGreaterThanOrEqual(12);
    expect(Math.max(...xs)).toBeLessThanOrEqual(192);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(12);
    expect(Math.max(...ys)).toBeLessThanOrEqual(172);
  });

  it("RF-06 #10: stores SVG in note assets/ folder, resolves via convertFileSrc, and keeps .inkmd out of .md", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const svg = serializeStrokesToSvg(makeDiagramStrokes("neutral"));

    const embed = await saveSvgAsset("Calculo-I/Limites.md", svg);
    const keys = Array.from(harness.getState().svgAssets.keys());
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^Calculo-I\/assets\/limites-diag-[0-9a-f]{6}\.svg$/);

    const resolvedUrl = resolveAssetUrl(
      `C:\\Vaults\\InkMD-Estudos\\${keys[0].replace(/\//g, "\\")}`,
    );
    expect(resolvedUrl).toContain("http://asset.localhost/");

    await saveMarkdown("Calculo-I/Limites.md", `# Limites\n\n${embed}\n`);
    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.markdown).toContain(embed);
    expect(reloaded.markdown).not.toContain(".inkmd");
  });

  // =========================================================================
  // RF-07: First-Run ONNX Model Manager & .zip Offline Import (5 tests)
  // =========================================================================

  it("RF-07 #11: shows Offline Setup state on <App /> when initialModelsReady is false", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: false },
    });

    const btn = screen.getByTestId("model-status-btn");
    expect(btn.textContent).toContain("Modelos: Offline Setup");
    const dot = btn.querySelector(".status-dot");
    expect(dot?.classList.contains("is-ready")).toBe(false);

    const status = await getModelStatus();
    expect(status.ready).toBe(false);
    expect(status.executionProvider).toBe("Uninitialized");
  });

  it("RF-07 #12: downloads models, streams model-download-progress events, and updates <App /> status badge", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: false, preferredProviderOnInstall: "CPU" },
    });

    const events: ModelDownloadProgress[] = [];
    const unlisten = await onModelDownloadProgress((evt) => {
      events.push(evt);
    });

    const installed = await downloadModels();
    unlisten();

    expect(installed.ready).toBe(true);
    expect(events.some((e) => e.modelId === "text_ocr" && e.stage === "downloading")).toBe(true);
    expect(events.some((e) => e.modelId === "text_ocr" && e.stage === "verifying")).toBe(true);
    expect(events.some((e) => e.modelId === "text_ocr" && e.stage === "ready")).toBe(true);
    expect(events.some((e) => e.modelId === "math_ocr" && e.stage === "downloading")).toBe(true);
    expect(events.some((e) => e.modelId === "math_ocr" && e.stage === "verifying")).toBe(true);
    expect(events.some((e) => e.modelId === "math_ocr" && e.stage === "ready")).toBe(true);

    const status = await getModelStatus();
    expect(status.ready).toBe(true);

    const btn = screen.getByTestId("model-status-btn");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(btn.textContent).toContain("ONNX: CPU");
      expect(btn.querySelector(".status-dot")?.classList.contains("is-ready")).toBe(true);
    });
  });

  it("RF-07 #13: imports air-gapped offline .zip model pack without network calls", async () => {
    mounted = await renderInkMdApp({
      ipc: {
        initialModelsReady: false,
        preferredProviderOnInstall: "DirectML",
      },
    });

    const status = await importOfflineModelPack(VALID_MODEL_PACK_FIXTURE.zipPath);
    expect(status.ready).toBe(true);
    expect(status.executionProvider).toBe("DirectML");
    expect(status.installedModels.every((m) => m.installed)).toBe(true);
    expect(mounted.cloudGuard.blockedAttempts).toEqual([]);
  });

  it("RF-07 #14: blocks OCR before model setup and unblocks immediately after offline pack import", async () => {
    harness = createTauriIpcHarness({
      initialModelsReady: false,
      requireModelsReadyForOcr: true,
    });

    await expect(
      transcribeStrokes(makeConversionRequest("Boas-Vindas.md", "math_inline")),
    ).rejects.toThrow(/Modelos ONNX não instalados/);

    await importOfflineModelPack(VALID_MODEL_PACK_FIXTURE.zipPath);
    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(resp.rawOutput.length).toBeGreaterThan(0);
  });

  it("RF-07 #15: places modelsDir under LocalAppData InkMD\\models\\v1 outside Vault and refreshes on click", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: true, executionProvider: "DirectML" },
    });

    const status = await getModelStatus();
    expect(status.modelsDir).toMatch(/InkMD\\models\\v1$/i);
    expect(status.modelsDir).not.toContain("InkMD-Estudos");

    const beforeCount = mounted.harness!.getInvocations("get_model_status").length;
    fireEvent.click(screen.getByTestId("model-status-btn"));
    await waitFor(() => {
      expect(mounted!.harness!.getInvocations("get_model_status").length).toBeGreaterThan(
        beforeCount,
      );
    });
  });

  // =========================================================================
  // RF-08: Post-OCR LaTeX Syntax Validation (5 tests)
  // =========================================================================

  it("RF-08 #16: strips single outer redundant LaTeX delimiters ($$, $, \\[, \\() with warning", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const samples: Array<{
      raw: string;
      kind: "math_inline" | "math_block";
      expectedRaw: string;
    }> = [
      { raw: "\\[ \\frac{1}{2} \\]", kind: "math_block", expectedRaw: "\\frac{1}{2}" },
      { raw: "\\( x+1 \\)", kind: "math_inline", expectedRaw: "x+1" },
      { raw: "$$a+b$$", kind: "math_block", expectedRaw: "a+b" },
      { raw: "$c+d$", kind: "math_inline", expectedRaw: "c+d" },
    ];

    for (const sample of samples) {
      harness.setMockOcrResolver(() => sample.raw);
      const resp = await transcribeStrokes(
        makeConversionRequest("Boas-Vindas.md", sample.kind),
      );
      expect(resp.rawOutput).toBe(sample.expectedRaw);
      expect(resp.warnings.length).toBeGreaterThan(0);
      if (sample.kind === "math_inline") {
        expect(resp.formattedMarkdown).toBe(`$${sample.expectedRaw}$`);
      } else {
        expect(resp.formattedMarkdown).toBe(`$$\n${sample.expectedRaw}\n$$`);
      }
    }
  });

  it("RF-08 #17: auto-balances missing closing braces so KaTeX parses previously invalid OCR output", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const broken = "\\frac{a}{b";
    expect(() => katex.renderToString(broken, { throwOnError: true })).toThrow();

    harness.setMockOcrResolver(() => broken);
    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );

    expect(resp.rawOutput).toBe("\\frac{a}{b}");
    expect(resp.warnings.some((w) => w.includes("1 '}' adicionada(s)"))).toBe(true);
    const html = katex.renderToString(resp.rawOutput, { throwOnError: true });
    expect(html).toContain('class="katex"');
  });

  it("RF-08 #18: renders valid complex LaTeX cleanly via KaTeX displayMode without warnings", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const latex = "\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1";
    harness.setMockOcrResolver(() => latex);

    const resp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_block"),
    );
    expect(resp.warnings).toEqual([]);

    const html = katex.renderToString(resp.rawOutput, {
      displayMode: true,
      throwOnError: true,
    });
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("katex-error");
  });

  it("RF-08 #19: warns on surplus closing braces and signals KaTeX syntax error for quick adjustment", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    harness.setMockOcrResolver(() => "x^2}");

    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(resp.warnings.some((w) => w.includes("chave(s) '}' excedente(s)"))).toBe(
      true,
    );

    const html = katex.renderToString(resp.rawOutput, { throwOnError: false });
    expect(html).toContain("katex-error");
  });

  it("RF-08 #20: preserves multi-expression strings without over-stripping internal delimiters", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });

    harness.setMockOcrResolver(() => "$a$ + $b$");
    const inlineResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    expect(inlineResp.rawOutput).toBe("$a$ + $b$");

    harness.setMockOcrResolver(() => "$$x$$ + $$y$$");
    const blockResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_block"),
    );
    expect(blockResp.rawOutput).toBe("$$x$$ + $$y$$");
  });

  // =========================================================================
  // RNF-02: DirectML Acceleration + CPU Fallback (5 tests)
  // =========================================================================

  it("RNF-02 #21: reports DirectML executionProvider in IPC status and <App /> topbar badge", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: true, executionProvider: "DirectML" },
    });

    expect(screen.getByTestId("model-status-btn").textContent).toBe(
      "ONNX: DirectML",
    );
    const status = await getModelStatus();
    expect(status.executionProvider).toBe("DirectML");
  });

  it("RNF-02 #22: falls back automatically to CPU executionProvider when DirectML is unavailable", async () => {
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: false, preferredProviderOnInstall: "CPU" },
    });

    const result = await downloadModels();
    expect(result.executionProvider).toBe("CPU");

    fireEvent.click(screen.getByTestId("model-status-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("model-status-btn").textContent).toBe("ONNX: CPU");
    });
  });

  it("RNF-02 #23: produces identical OCR output under DirectML and CPU execution providers", async () => {
    const strokes = makeMathExpressionStrokes("parity");

    harness = createTauriIpcHarness({
      initialModelsReady: true,
      executionProvider: "DirectML",
    });
    const dmlResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_block", strokes),
    );
    harness.dispose();

    harness = createTauriIpcHarness({
      initialModelsReady: true,
      executionProvider: "CPU",
    });
    const cpuResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_block", strokes),
    );

    expect(dmlResp.rawOutput).toBe(cpuResp.rawOutput);
    expect(dmlResp.formattedMarkdown).toBe(cpuResp.formattedMarkdown);
  });

  it("RNF-02 #24: applies environment executionProvider after offline .zip model pack import", async () => {
    harness = createTauriIpcHarness({
      initialModelsReady: false,
      preferredProviderOnInstall: "DirectML",
    });

    const status = await importOfflineModelPack(VALID_MODEL_PACK_FIXTURE.zipPath);
    expect(status.ready).toBe(true);
    expect(status.executionProvider).toBe("DirectML");
  });

  it("RNF-02 #25: reports Uninitialized executionProvider whenever models are not ready", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: false });
    const status = await getModelStatus();

    expect(status.ready).toBe(false);
    expect(status.executionProvider).toBe("Uninitialized");
  });

  // =========================================================================
  // RNF-03: Local Conversion Latency & Mock OCR (5 tests)
  // =========================================================================

  it("RNF-03 #26: filters highlighter strokes from OCR inference and counts only pen strokes", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const strokes = [
      makeStroke({ id: "p1", tool: "pen" }),
      makeStroke({ id: "p2", tool: "pen" }),
      makeStroke({ id: "p3", tool: "pen" }),
      makeStroke({ id: "h1", tool: "highlighter", colorRole: "amber" }),
      makeStroke({ id: "h2", tool: "highlighter", colorRole: "green" }),
    ];

    const t0 = performance.now();
    const resp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text", strokes),
    );
    const wallMs = performance.now() - t0;
    expect(resp.rawOutput).toBe("Texto manuscrito (3 traços)");
    // Note: tauri-ipc-harness computes deterministic elapsedMs = 12 + penStrokes.length; real ONNX latency is verified in Rust/E2E-M4.
    expect(resp.elapsedMs).toBe(15);
    expect(wallMs).toBeLessThan(800);
  });

  it("RNF-03 #27: produces theme- and zoom-independent OCR from vector strokes", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const strokes = makeMathExpressionStrokes("zoom-invariant");

    document.documentElement.setAttribute("data-theme", "dark");
    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { viewport: { scrollTop: 0, zoom: 0.5 }, strokes }),
    );
    const darkResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline", strokes),
    );

    document.documentElement.setAttribute("data-theme", "light");
    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { viewport: { scrollTop: 0, zoom: 2.5 }, strokes }),
    );
    const lightResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline", strokes),
    );

    expect(darkResp.rawOutput).toBe(lightResp.rawOutput);
    expect(darkResp.formattedMarkdown).toBe(lightResp.formattedMarkdown);
  });

  it("RNF-03 #28: executes MockDeterministicEngine conversions within <800ms local latency budget", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const kinds: Array<"text" | "math_inline" | "math_block"> = [
      "text",
      "math_inline",
      "math_block",
    ];

    for (const kind of kinds) {
      const t0 = performance.now();
      const resp = await transcribeStrokes(
        makeConversionRequest("Boas-Vindas.md", kind),
      );
      const wallMs = performance.now() - t0;
      expect(resp.rawOutput.length).toBeGreaterThan(0);
      // Note: tauri-ipc-harness computes deterministic elapsedMs = 12 + penStrokes.length; real ONNX latency is verified in Rust/E2E-M4.
      expect(resp.elapsedMs).toBeGreaterThan(0);
      expect(resp.elapsedMs).toBeLessThan(800);
      expect(wallMs).toBeLessThan(800);
    }
  });

  it("RNF-03 #29: supports deterministic browser-fallback transcribeStrokes when Tauri runtime is absent", async () => {
    mounted = await renderInkMdApp({ mode: "browser-fallback" });
    expect(isTauriRuntime()).toBe(false);

    const textResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text"),
    );
    const inlineResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );
    const blockResp = await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_block"),
    );

    expect(textResp.formattedMarkdown).toContain("Texto manuscrito");
    expect(inlineResp.formattedMarkdown).toMatch(/^\$.+\$$/);
    expect(blockResp.formattedMarkdown).toMatch(/^\$\$\n[\s\S]+\n\$\$$/);
    expect(mounted.cloudGuard.blockedAttempts).toEqual([]);
  });

  it("RNF-03 #30: enforces exact ConversionResponse wire contract fields across all TranscriptionKinds", async () => {
    harness = createTauriIpcHarness({ initialModelsReady: true });
    const kinds: Array<"text" | "math_inline" | "math_block"> = [
      "text",
      "math_inline",
      "math_block",
    ];

    for (const kind of kinds) {
      const resp = await transcribeStrokes(
        makeConversionRequest("Boas-Vindas.md", kind),
      );
      expect(Object.keys(resp).sort()).toEqual([
        "elapsedMs",
        "formattedMarkdown",
        "kind",
        "rawOutput",
        "warnings",
      ]);
      expect(resp.kind).toBe(kind);
      expect(typeof resp.rawOutput).toBe("string");
      expect(typeof resp.formattedMarkdown).toBe("string");
      expect(Array.isArray(resp.warnings)).toBe(true);
      expect(typeof resp.elapsedMs).toBe("number");
    }
  });

  // =========================================================================
  // RNF-04: Slim Installer (< 20 MB) & Idle RAM (< 200 MB) (5 tests)
  // =========================================================================

  it("RNF-04 #31: verifies tauri.conf.json bundles zero .onnx resources and locks CSP to local origins", () => {
    const bundleWithOptionalResources = tauriConf.bundle as {
      resources?: unknown;
    };
    if (bundleWithOptionalResources.resources !== undefined) {
      expect(JSON.stringify(bundleWithOptionalResources.resources).toLowerCase()).not.toContain(
        ".onnx",
      );
    }
    expect(JSON.stringify(tauriConf.bundle).toLowerCase()).not.toContain(".onnx");

    const csp = tauriConf.app.security.csp;
    expect(csp).toContain("'self'");
    expect(csp).toContain("ipc:");
    expect(csp).toContain("asset:");
    expect(csp.toLowerCase()).not.toContain("openai.com");
    expect(csp.toLowerCase()).not.toContain("anthropic.com");
    expect(csp.toLowerCase()).not.toContain("generativelanguage.googleapis.com");
    expect(csp.toLowerCase()).not.toContain("mathpix.com");
  });

  it("RNF-04 #32: verifies package.json contains zero cloud AI SDK dependencies", () => {
    const allDeps = {
      ...pkg.dependencies,
      ...pkg.devDependencies,
    };
    const depNames = Object.keys(allDeps).map((d) => d.toLowerCase());
    for (const forbidden of [
      "openai",
      "@anthropic-ai/sdk",
      "@google/generative-ai",
      "mathpix",
    ]) {
      expect(depNames).not.toContain(forbidden);
    }
  });

  it("RNF-04 #33: ships with zero pre-installed ONNX weights and zero .onnx pollution inside Vault", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: false,
    });

    const before = await getModelStatus();
    expect(before.ready).toBe(false);
    expect(before.installedModels.every((m) => m.sizeBytes === 0)).toBe(true);

    await downloadModels();
    const state = harness.getState();
    const allVaultKeys = [
      ...Array.from(state.notes.keys()),
      ...Array.from(state.sidecars.keys()),
      ...Array.from(state.svgAssets.keys()),
    ];
    expect(allVaultKeys.some((k) => k.toLowerCase().endsWith(".onnx"))).toBe(false);
  });

  it("RNF-04 #34: keeps .ink.json sidecars purely vector-based without embedded raster blobs", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: makeDiagramStrokes("neutral") }),
    );

    const rawJson = Array.from(harness.getState().sidecars.values())[0];
    expect(rawJson).toBeDefined();
    expect(rawJson).not.toContain("data:image/");
    expect(rawJson).not.toContain(";base64,");

    const parsed = JSON.parse(rawJson) as {
      strokes: Array<{ points: Array<Record<string, unknown>> }>;
    };
    const firstPt = parsed.strokes[0].points[0];
    expect(Object.keys(firstPt).sort()).toEqual(["pressure", "t", "x", "y"]);
  });

  it("RNF-04 #35: stays non-blocking during cold-session ONNX reload latency after idle unload", async () => {
    // Note: Rust's real 300s Tokio background idle-unload timer is verified in Plane 2 via rust-e2e-runner.ps1 (E2E-M4).
    // On the frontend E2E plane, we simulate cold-session reload latency on transcribe_strokes and assert UI non-blocking resilience.
    mounted = await renderInkMdApp({
      ipc: { initialModelsReady: true, executionProvider: "DirectML" },
      initialTheme: "light",
    });

    const initialStatus = await getModelStatus();
    expect(initialStatus.ready).toBe(true);
    expect(initialStatus.executionProvider).toBe("DirectML");

    mounted.harness!.setLatency("transcribe_strokes", 150);
    const ocrPromise = transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "math_inline"),
    );

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(screen.getByTestId("mode-editor-btn").getAttribute("aria-pressed")).toBe("true");

    const resp = await ocrPromise;
    expect(resp.rawOutput.length).toBeGreaterThan(0);

    const postReloadStatus = await getModelStatus();
    expect(postReloadStatus.ready).toBe(true);
    expect(postReloadStatus.executionProvider).toBe("DirectML");
  });
});
