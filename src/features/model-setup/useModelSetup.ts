import { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  downloadModels,
  getModelStatus,
  importOfflineModelPack,
  isTauriRuntime,
  onModelDownloadProgress,
} from "../../shared/ipc";
import type {
  ModelBundleStatus,
  ModelDownloadProgress,
} from "../../shared/types";

export type ModelSetupBusyAction = "idle" | "downloading" | "importing";

export interface UseModelSetupOptions {
  autoOpenWhenNotReady?: boolean;
  pickZipFile?: () => Promise<string | null>;
}

export interface ImportPackResult {
  needsManualPath: boolean;
}

export interface UseModelSetupResult {
  status: ModelBundleStatus | null;
  loading: boolean;
  busyAction: ModelSetupBusyAction;
  progress: ModelDownloadProgress | null;
  error: string | null;
  isOpen: boolean;
  dismissed: boolean;
  refreshStatus: () => Promise<ModelBundleStatus | null>;
  openModal: () => void;
  closeModal: () => void;
  startDownload: () => Promise<void>;
  importPack: (zipPath?: string) => Promise<ImportPackResult>;
  clearError: () => void;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  return fallback;
}

export function useModelSetup(
  options: UseModelSetupOptions = {},
): UseModelSetupResult {
  const { autoOpenWhenNotReady = true, pickZipFile } = options;

  const [status, setStatus] = useState<ModelBundleStatus | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<ModelSetupBusyAction>("idle");
  const [progress, setProgress] = useState<ModelDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [dismissed, setDismissed] = useState<boolean>(false);

  const dismissedRef = useRef<boolean>(false);
  const busyRef = useRef<boolean>(false);

  const refreshStatus = useCallback(async (): Promise<ModelBundleStatus | null> => {
    setLoading(true);
    try {
      const next = await getModelStatus();
      setStatus(next);
      if (!next.ready && autoOpenWhenNotReady && !dismissedRef.current) {
        setIsOpen(true);
      }
      return next;
    } catch (err) {
      setError(
        formatErrorMessage(err, "Falha ao verificar status dos modelos ONNX."),
      );
      return null;
    } finally {
      setLoading(false);
    }
  }, [autoOpenWhenNotReady]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void onModelDownloadProgress((evt) => {
      if (active) {
        setProgress(evt);
      }
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          try {
            void Promise.resolve(fn()).catch(() => {});
          } catch {
            // Ignore cleanup errors if Tauri event internals were torn down.
          }
        }
      })
      .catch(() => {
        // Progress events unavailable outside Tauri/mock channel.
      });

    void refreshStatus();

    return () => {
      active = false;
      try {
        void Promise.resolve(unlisten?.()).catch(() => {});
      } catch {
        // Ignore cleanup errors if Tauri event internals were torn down.
      }
    };
  }, [refreshStatus]);

  const openModal = useCallback(() => {
    setError(null);
    setIsOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    dismissedRef.current = true;
    setDismissed(true);
    setIsOpen(false);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const startDownload = useCallback(async () => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setError(null);
    setProgress(null);
    setBusyAction("downloading");
    try {
      const next = await downloadModels();
      setStatus(next);
    } catch (err) {
      setProgress(null);
      setError(
        formatErrorMessage(
          err,
          "Não foi possível baixar os modelos ONNX offline.",
        ),
      );
    } finally {
      busyRef.current = false;
      setBusyAction("idle");
    }
  }, []);

  const importPack = useCallback(
    async (explicitZipPath?: string): Promise<ImportPackResult> => {
      if (busyRef.current) {
        return { needsManualPath: false };
      }
      setError(null);
      let resolvedPath: string | null =
        typeof explicitZipPath === "string" ? explicitZipPath.trim() : null;

      if (explicitZipPath !== undefined && !resolvedPath) {
        setError("Informe um caminho válido para o pacote .zip.");
        return { needsManualPath: true };
      }

      if (!resolvedPath && !pickZipFile && !isTauriRuntime()) {
        return { needsManualPath: true };
      }

      busyRef.current = true;
      setProgress(null);
      setBusyAction("importing");
      try {
        if (!resolvedPath) {
          if (pickZipFile) {
            const picked = await pickZipFile();
            const trimmed = typeof picked === "string" ? picked.trim() : "";
            if (!trimmed) {
              return { needsManualPath: false };
            }
            resolvedPath = trimmed;
          } else if (isTauriRuntime()) {
            const picked = await openDialog({
              directory: false,
              multiple: false,
              title: "Selecionar pacote de modelos (.zip)",
              filters: [{ name: "Pacote de Modelos (.zip)", extensions: ["zip"] }],
            });
            if (typeof picked !== "string" || !picked.trim()) {
              return { needsManualPath: false };
            }
            resolvedPath = picked.trim();
          }
        }

        if (!resolvedPath) {
          return { needsManualPath: false };
        }

        const next = await importOfflineModelPack(resolvedPath);
        setStatus(next);
        return { needsManualPath: false };
      } catch (err) {
        setProgress(null);
        setError(
          formatErrorMessage(err, "Falha ao importar pacote .zip offline."),
        );
        return { needsManualPath: false };
      } finally {
        busyRef.current = false;
        setBusyAction("idle");
      }
    },
    [pickZipFile],
  );

  return {
    status,
    loading,
    busyAction,
    progress,
    error,
    isOpen,
    dismissed,
    refreshStatus,
    openModal,
    closeModal,
    startDownload,
    importPack,
    clearError,
  };
}
