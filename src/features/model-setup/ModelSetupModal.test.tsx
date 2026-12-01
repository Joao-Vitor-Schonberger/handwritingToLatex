import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ModelBundleStatus,
  ModelDownloadProgress,
} from "../../shared/types";

const ipcMocks = vi.hoisted(() => ({
  downloadModelsOverride: null as null | (() => Promise<ModelBundleStatus>),
  importPackOverride: null as
    | null
    | ((zipPath: string) => Promise<ModelBundleStatus>),
  downloadSpy: vi.fn(),
  importSpy: vi.fn(),
  progressHandlers: new Set<(evt: ModelDownloadProgress) => void>(),
}));

vi.mock("../../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/ipc")>();
  return {
    ...actual,
    downloadModels: (...args: Parameters<typeof actual.downloadModels>) => {
      ipcMocks.downloadSpy(...args);
      if (ipcMocks.downloadModelsOverride) {
        return ipcMocks.downloadModelsOverride();
      }
      return actual.downloadModels(...args);
    },
    importOfflineModelPack: (
      ...args: Parameters<typeof actual.importOfflineModelPack>
    ) => {
      ipcMocks.importSpy(...args);
      if (ipcMocks.importPackOverride) {
        return ipcMocks.importPackOverride(...args);
      }
      return actual.importOfflineModelPack(...args);
    },
    onModelDownloadProgress: async (
      handler: (progress: ModelDownloadProgress) => void,
    ) => {
      ipcMocks.progressHandlers.add(handler);
      const unlisten = await actual.onModelDownloadProgress(handler);
      return () => {
        ipcMocks.progressHandlers.delete(handler);
        unlisten();
      };
    },
  };
});

import { resetMockIpcState } from "../../shared/ipc";
import { ModelSetupModal } from "./ModelSetupModal";
import { ModelStatusBadge } from "./ModelStatusBadge";
import {
  useModelSetup,
  type UseModelSetupOptions,
  type UseModelSetupResult,
} from "./useModelSetup";

function Harness(props: {
  options?: UseModelSetupOptions;
  onHook?: (hook: UseModelSetupResult) => void;
}) {
  const setup = useModelSetup(props.options);
  props.onHook?.(setup);
  return (
    <div>
      <ModelStatusBadge
        status={setup.status}
        loading={setup.loading}
        onClick={setup.openModal}
      />
      <ModelSetupModal
        isOpen={setup.isOpen}
        status={setup.status}
        loading={setup.loading}
        busyAction={setup.busyAction}
        progress={setup.progress}
        error={setup.error}
        onStartDownload={setup.startDownload}
        onImportPack={setup.importPack}
        onDismiss={setup.closeModal}
        onRefresh={setup.refreshStatus}
      />
    </div>
  );
}

describe("ModelSetupModal & ModelStatusBadge", () => {
  beforeEach(() => {
    resetMockIpcState();
    ipcMocks.downloadModelsOverride = null;
    ipcMocks.importPackOverride = null;
    ipcMocks.downloadSpy.mockClear();
    ipcMocks.importSpy.mockClear();
    ipcMocks.progressHandlers.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("auto-opens when models are not ready and renders 44x44 touch targets", async () => {
    render(<Harness />);

    const dialog = await screen.findByTestId("model-setup-modal");
    expect(dialog).toBeTruthy();
    expect(screen.getByTestId("model-row-text_ocr")).toBeTruthy();
    expect(screen.getByTestId("model-row-math_ocr")).toBeTruthy();
    expect(screen.getByTestId("model-provider-status").textContent).toContain(
      "Uninitialized",
    );

    const downloadBtn = screen.getByTestId("model-download-btn");
    const importBtn = screen.getByTestId("model-import-zip-btn");
    const dismissBtn = screen.getByTestId("model-dismiss-btn");

    expect(downloadBtn.className).toContain("touch-target");
    expect(importBtn.className).toContain("touch-target");
    expect(dismissBtn.className).toContain("touch-target");
  });

  it("downloads models, emits live progress updates, and transitions to ready state", async () => {
    render(<Harness />);

    const downloadBtn = await screen.findByTestId("model-download-btn");
    await act(async () => {
      fireEvent.click(downloadBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("model-provider-status").textContent).toContain(
        "CPU",
      );
    });

    const progress = screen.getByTestId("model-setup-progress");
    expect(progress.textContent).toContain("100%");
    expect(progress.textContent).toContain("Pronto");
    expect(screen.getByTestId("model-status-btn").textContent).toContain(
      "ONNX: CPU",
    );
  });

  it("supports importing local .zip pack via injected file picker and browser fallback path input", async () => {
    const pickZip = vi.fn().mockResolvedValue("C:\\packs\\inkmd-v1.zip");
    render(<Harness options={{ pickZipFile: pickZip }} />);

    const importBtn = await screen.findByTestId("model-import-zip-btn");
    await act(async () => {
      fireEvent.click(importBtn);
    });

    await waitFor(() => {
      expect(pickZip).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("model-status-btn").textContent).toContain(
        "ONNX: CPU",
      );
    });

    // Reset and test manual fallback path input + validation error
    cleanup();
    resetMockIpcState();
    render(<Harness options={{ autoOpenWhenNotReady: true }} />);
    const importBtnFallback = await screen.findByTestId("model-import-zip-btn");
    await act(async () => {
      fireEvent.click(importBtnFallback);
    });

    const form = await screen.findByTestId("model-manual-zip-form");
    const input = screen.getByTestId("model-manual-zip-input");
    fireEvent.change(input, { target: { value: "   " } });
    await act(async () => {
      fireEvent.submit(form);
    });

    expect(screen.getByTestId("model-setup-error").textContent).toContain(
      "caminho válido",
    );

    fireEvent.change(input, { target: { value: "/offline/models.zip" } });
    await act(async () => {
      fireEvent.submit(form);
    });

    await waitFor(() => {
      expect(screen.queryByTestId("model-setup-error")).toBeNull();
    });
  });

  it("displays PT-BR error alert when download or import fails", () => {
    render(
      <ModelSetupModal
        isOpen
        status={null}
        busyAction="idle"
        progress={null}
        error="Manifesto de modelos (models_manifest.json) não encontrado."
        onStartDownload={vi.fn()}
        onImportPack={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("models_manifest.json");
  });

  it("dismisses modal cleanly for Canvas + SVG offline workflow and re-opens via badge", async () => {
    render(<Harness />);

    const dismissBtn = await screen.findByTestId("model-dismiss-btn");
    expect(dismissBtn.textContent).toContain(
      "Continuar apenas com Canvas + SVG por enquanto",
    );

    fireEvent.click(dismissBtn);
    expect(screen.queryByTestId("model-setup-modal")).toBeNull();

    const badge = screen.getByTestId("model-status-btn");
    expect(badge.textContent).toContain("Modelos: Offline Setup");
    fireEvent.click(badge);
    expect(screen.getByTestId("model-setup-modal")).toBeTruthy();
  });

  it("renders ModelStatusBadge accurately for DirectML, CPU, and loading states", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <ModelStatusBadge status={null} loading onClick={onClick} />,
    );
    expect(screen.getByTestId("model-status-btn").textContent).toContain(
      "ONNX: Carregando...",
    );

    rerender(
      <ModelStatusBadge
        status={{
          ready: true,
          modelsDir: "C:\\InkMD\\models\\v1",
          executionProvider: "DirectML",
          installedModels: [],
        }}
        onClick={onClick}
      />,
    );
    expect(screen.getByTestId("model-status-btn").textContent).toContain(
      "ONNX: DirectML",
    );
  });

  it("disables actions and blocks concurrent download/import while pickZipFile is pending", async () => {
    let resolvePicker!: (path: string | null) => void;
    const pickZip = vi.fn(
      () =>
        new Promise<string | null>((resolve) => {
          resolvePicker = resolve;
        }),
    );

    let latestHook: UseModelSetupResult | undefined;
    render(
      <Harness
        options={{ pickZipFile: pickZip }}
        onHook={(hook) => {
          latestHook = hook;
        }}
      />,
    );

    const importBtn = (await screen.findByTestId(
      "model-import-zip-btn",
    )) as HTMLButtonElement;
    const downloadBtn = screen.getByTestId(
      "model-download-btn",
    ) as HTMLButtonElement;
    const closeXBtn = screen.getByTestId(
      "model-setup-close-btn",
    ) as HTMLButtonElement;
    const dismissBtn = screen.getByTestId(
      "model-dismiss-btn",
    ) as HTMLButtonElement;

    act(() => {
      fireEvent.click(importBtn);
      // Synchronous concurrent attempts before React flushes disabled attributes
      void latestHook?.startDownload();
      void latestHook?.importPack();
    });

    await waitFor(() => {
      expect(downloadBtn.disabled).toBe(true);
      expect(importBtn.disabled).toBe(true);
      expect(closeXBtn.disabled).toBe(true);
      expect(dismissBtn.disabled).toBe(true);
    });

    expect(pickZip).toHaveBeenCalledTimes(1);
    expect(ipcMocks.downloadSpy).not.toHaveBeenCalled();

    await act(async () => {
      resolvePicker("C:\\packs\\offline.zip");
    });

    await waitFor(() => {
      expect(ipcMocks.importSpy).toHaveBeenCalledTimes(1);
      expect(ipcMocks.downloadSpy).not.toHaveBeenCalled();
      expect(downloadBtn.disabled).toBe(false);
      expect(closeXBtn.disabled).toBe(false);
    });
  });

  it("clears stale progress bar when downloadModels fails and disables close X while downloading", async () => {
    let rejectDownload!: (err: Error) => void;
    ipcMocks.downloadModelsOverride = () =>
      new Promise<ModelBundleStatus>((_resolve, reject) => {
        rejectDownload = reject;
      });

    render(<Harness />);

    const downloadBtn = (await screen.findByTestId(
      "model-download-btn",
    )) as HTMLButtonElement;
    const closeXBtn = screen.getByTestId(
      "model-setup-close-btn",
    ) as HTMLButtonElement;

    act(() => {
      fireEvent.click(downloadBtn);
    });

    await waitFor(() => {
      expect(downloadBtn.disabled).toBe(true);
      expect(closeXBtn.disabled).toBe(true);
      expect(screen.getByTestId("model-setup-progress")).toBeTruthy();
    });

    act(() => {
      for (const h of ipcMocks.progressHandlers) {
        h({
          modelId: "text_ocr",
          downloadedBytes: 500,
          totalBytes: 1000,
          stage: "downloading",
        });
      }
    });

    expect(screen.getByTestId("model-setup-progress").textContent).toContain(
      "50%",
    );

    await act(async () => {
      rejectDownload(new Error("Falha de rede simulada"));
    });

    await waitFor(() => {
      expect(screen.getByTestId("model-setup-error").textContent).toContain(
        "Falha de rede simulada",
      );
      expect(screen.queryByTestId("model-setup-progress")).toBeNull();
      expect(downloadBtn.disabled).toBe(false);
      expect(closeXBtn.disabled).toBe(false);
    });
  });
});
