import { beforeEach, describe, expect, it, vi } from "vitest";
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
  resetMockIpcState,
  resolveAssetUrl,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  searchVault,
  transcribeStrokes,
} from "./ipc";
import type { ModelDownloadProgress, NoteSidecar } from "./types";

const invokeMock = vi.fn();
const convertFileSrcMock = vi.fn((path: string) => `asset://localhost/${path}`);
const listenMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  convertFileSrc: (path: string) => convertFileSrcMock(path),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listenMock(...args),
}));

describe("shared IPC client", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    invokeMock.mockReset();
    convertFileSrcMock.mockClear();
    listenMock.mockReset();
    resetMockIpcState();
  });

  it("detects browser fallback when __TAURI_INTERNALS__ is absent", () => {
    expect(isTauriRuntime()).toBe(false);
    expect(resolveAssetUrl("C:/Vault/assets/diagram.svg")).toBe(
      "C:/Vault/assets/diagram.svg",
    );
  });

  it("supports full browser fallback lifecycle for all 15 commands and progress events", async () => {
    const tree = await openVault("C:/DemoVault");
    expect(tree.length).toBeGreaterThan(0);

    await createFolder("Fisica");
    const created = await createNote("Fisica/Mecanica.md");
    expect(created.relPath).toBe("Fisica/Mecanica.md");
    expect(created.sidecar.schemaVersion).toBe(1);
    expect(created.sidecar.canvasHeight).toBe(1600);

    await saveMarkdown("Fisica/Mecanica.md", "# Mecânica\n\n$F = ma$");
    const updatedSidecar: NoteSidecar = {
      ...created.sidecar,
      canvasHeight: 2800,
      strokes: [
        {
          id: "s1",
          tool: "pen",
          colorRole: "neutral",
          baseWidth: 2.5,
          points: [{ x: 1, y: 2, pressure: 0.5, t: 0 }],
          bbox: [1, 2, 1, 2],
          converted: false,
        },
      ],
    };
    await saveSidecar("Fisica/Mecanica.md", updatedSidecar);

    const loaded = await loadNote("Fisica/Mecanica.md");
    expect(loaded.markdown).toContain("$F = ma$");
    expect(loaded.sidecar.canvasHeight).toBe(2800);
    expect(loaded.sidecar.strokes).toHaveLength(1);

    const hits = await searchVault("F = ma");
    expect(hits.some((h) => h.relPath === "Fisica/Mecanica.md")).toBe(true);

    const targets = await listWikilinkTargets();
    expect(targets).toContain("Fisica/Mecanica");

    const svgMd = await saveSvgAsset(
      "Fisica/Mecanica.md",
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10"/></svg>',
    );
    expect(svgMd).toMatch(/^!\[\[assets\/mecanica-diag-[0-9a-f]{6}\.svg\]\]$/);

    await renameEntry("Fisica/Mecanica.md", "Fisica/Dinamica.md");
    const renamed = await loadNote("Fisica/Dinamica.md");
    expect(renamed.sidecar.noteRelPath).toBe("Fisica/Dinamica.md");

    await deleteEntry("Fisica/Dinamica.md");
    await expect(loadNote("Fisica/Dinamica.md")).rejects.toThrow();

    const initialStatus = await getModelStatus();
    expect(initialStatus.ready).toBe(false);

    const events: ModelDownloadProgress[] = [];
    const unlisten = await onModelDownloadProgress((p) => events.push(p));
    const downloaded = await downloadModels();
    unlisten();
    expect(downloaded.ready).toBe(true);
    expect(events.length).toBeGreaterThan(0);

    resetMockIpcState();
    const imported = await importOfflineModelPack("C:/models.zip");
    expect(imported.ready).toBe(true);

    const textRes = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "text",
      strokes: updatedSidecar.strokes,
    });
    expect(textRes.kind).toBe("text");

    const inlineRes = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "math_inline",
      strokes: updatedSidecar.strokes,
    });
    expect(inlineRes.formattedMarkdown).toMatch(/^\$.*\$$/);

    const blockRes = await transcribeStrokes({
      noteRelPath: "Boas-Vindas.md",
      kind: "math_block",
      strokes: updatedSidecar.strokes,
    });
    expect(blockRes.formattedMarkdown).toMatch(/^\$\$\n[\s\S]*\n\$\$$/);
  });

  it("forwards exact command names and camelCase args when running inside Tauri", async () => {
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    expect(isTauriRuntime()).toBe(true);

    invokeMock.mockResolvedValue("![[assets/limites-diag-123456.svg]]");
    const svgRef = await saveSvgAsset("Calculo-I/Limites.md", "<svg/>");
    expect(svgRef).toBe("![[assets/limites-diag-123456.svg]]");
    expect(invokeMock).toHaveBeenCalledWith("save_svg_asset", {
      noteRelPath: "Calculo-I/Limites.md",
      svgContent: "<svg/>",
    });

    invokeMock.mockResolvedValue(undefined);
    await renameEntry("A.md", "B.md");
    expect(invokeMock).toHaveBeenCalledWith("rename_entry", {
      oldRelPath: "A.md",
      newRelPath: "B.md",
    });

    const req = {
      noteRelPath: "B.md",
      kind: "math_inline" as const,
      strokes: [],
    };
    invokeMock.mockResolvedValue({
      kind: "math_inline",
      rawOutput: "x^2",
      formattedMarkdown: "$x^2$",
      warnings: [],
      elapsedMs: 5,
    });
    await transcribeStrokes(req);
    expect(invokeMock).toHaveBeenCalledWith("transcribe_strokes", {
      request: req,
    });

    expect(resolveAssetUrl("C:/Vault/assets/test.svg")).toBe(
      "asset://localhost/C:/Vault/assets/test.svg",
    );
  });
});
