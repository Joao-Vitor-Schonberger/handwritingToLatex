import { useState, type FormEvent } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Download,
  FolderArchive,
  X,
} from "lucide-react";
import type {
  InstalledModelInfo,
  ModelBundleStatus,
  ModelDownloadProgress,
  ModelDownloadStage,
} from "../../shared/types";
import type { ImportPackResult, ModelSetupBusyAction } from "./useModelSetup";
import "./model-setup.css";

export interface ModelSetupModalProps {
  isOpen: boolean;
  status: ModelBundleStatus | null;
  loading?: boolean;
  busyAction: ModelSetupBusyAction;
  progress: ModelDownloadProgress | null;
  error: string | null;
  onStartDownload: () => void | Promise<void>;
  onImportPack: (zipPath?: string) => Promise<ImportPackResult> | void;
  onDismiss: () => void;
  onRefresh?: () => void;
}

const FALLBACK_MODELS: InstalledModelInfo[] = [
  {
    id: "text_ocr",
    name: "Handwritten Text OCR",
    installed: false,
    sizeBytes: 0,
  },
  {
    id: "math_ocr",
    name: "Handwritten Math HMER",
    installed: false,
    sizeBytes: 0,
  },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function stageLabel(stage: ModelDownloadStage): string {
  switch (stage) {
    case "downloading":
      return "Baixando...";
    case "verifying":
      return "Verificando SHA-256...";
    case "ready":
      return "Pronto";
  }
}

export function ModelSetupModal({
  isOpen,
  status,
  loading = false,
  busyAction,
  progress,
  error,
  onStartDownload,
  onImportPack,
  onDismiss,
}: ModelSetupModalProps) {
  const [showManualZip, setShowManualZip] = useState(false);
  const [manualZipPath, setManualZipPath] = useState("");

  if (!isOpen) {
    return null;
  }

  const isBusy = busyAction !== "idle";
  const models =
    status?.installedModels && status.installedModels.length > 0
      ? status.installedModels
      : FALLBACK_MODELS;

  const knownTotalBytes = models.reduce((acc, m) => acc + m.sizeBytes, 0);
  const downloadLabel =
    busyAction === "downloading"
      ? "Baixando Modelos Offline..."
      : knownTotalBytes > 0
        ? `Baixar Modelos Offline (~${formatBytes(knownTotalBytes)})`
        : "Baixar Modelos Offline";

  const progressPercent =
    progress && progress.totalBytes > 0
      ? Math.min(
          100,
          Math.round((progress.downloadedBytes / progress.totalBytes) * 100),
        )
      : progress?.stage === "ready"
        ? 100
        : 0;

  const handleImportClick = async () => {
    const result = await onImportPack();
    if (result && result.needsManualPath) {
      setShowManualZip(true);
    }
  };

  const handleManualZipSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onImportPack(manualZipPath);
  };

  const providerText = loading
    ? "Verificando..."
    : (status?.executionProvider ?? "Uninitialized");

  return (
    <div
      className="model-setup-backdrop app-chrome"
      role="presentation"
      data-testid="model-setup-backdrop"
    >
      <div
        className="model-setup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-setup-title"
        data-testid="model-setup-modal"
      >
        <div className="model-setup-header">
          <div className="model-setup-title-group">
            <h2 id="model-setup-title" className="model-setup-title">
              {status?.ready
                ? "Modelos ONNX Offline Prontos"
                : "Configuração de Modelos Offline (ONNX)"}
            </h2>
            <p className="model-setup-subtitle">
              {status?.ready
                ? "O reconhecimento local de texto e equações LaTeX opera 100% offline neste dispositivo."
                : "Baixe os modelos locais uma única vez ou importe um pacote .zip para habilitar OCR manuscrito e LaTeX 100% offline."}
            </p>
          </div>

          <button
            type="button"
            className="touch-target"
            onClick={onDismiss}
            disabled={isBusy}
            aria-label="Fechar janela de modelos"
            data-testid="model-setup-close-btn"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="model-setup-meta">
          <span
            className="model-setup-provider-pill"
            data-testid="model-provider-status"
          >
            <span
              className={`status-dot${status?.ready ? " is-ready" : ""}`}
              aria-hidden="true"
            />
            <Cpu size={16} aria-hidden="true" />
            <span>Provedor: {providerText}</span>
          </span>
          {status?.modelsDir && (
            <span
              className="model-setup-dir selectable-text"
              data-testid="model-setup-dir"
            >
              {status.modelsDir}
            </span>
          )}
        </div>

        <ul className="model-setup-list" aria-label="Modelos ONNX disponíveis">
          {models.map((model) => (
            <li
              key={model.id}
              className="model-setup-row"
              data-testid={`model-row-${model.id}`}
            >
              <div className="model-setup-row-info">
                <span className="model-setup-row-name">{model.name}</span>
                <span className="model-setup-row-id">{model.id}</span>
              </div>
              <span
                className={`model-setup-row-state ${
                  model.installed ? "is-installed" : "is-pending"
                }`}
              >
                {model.installed ? (
                  <>
                    <CheckCircle2 size={16} aria-hidden="true" />
                    <span>
                      Instalado
                      {model.sizeBytes > 0
                        ? ` (${formatBytes(model.sizeBytes)})`
                        : ""}
                    </span>
                  </>
                ) : (
                  <span>Pendente</span>
                )}
              </span>
            </li>
          ))}
        </ul>

        {(progress || isBusy) && (
          <div
            className="model-setup-progress-box"
            data-testid="model-setup-progress"
          >
            <div className="model-setup-progress-header">
              <span>
                {progress
                  ? `${progress.modelId}: ${stageLabel(progress.stage)}`
                  : busyAction === "importing"
                    ? "Importando pacote .zip..."
                    : "Iniciando download..."}
              </span>
              <span>
                {progress
                  ? `${progressPercent}% (${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)})`
                  : ""}
              </span>
            </div>
            <div
              className="model-setup-progress-track"
              role="progressbar"
              aria-label="Progresso dos modelos ONNX"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
            >
              <div
                className="model-setup-progress-fill"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div
            className="model-setup-error selectable-text"
            role="alert"
            data-testid="model-setup-error"
          >
            <AlertCircle
              size={16}
              aria-hidden="true"
              style={{ verticalAlign: "text-bottom", marginRight: 6 }}
            />
            <span>{error}</span>
          </div>
        )}

        <div className="model-setup-actions">
          <button
            type="button"
            className="touch-target model-setup-primary"
            onClick={() => void onStartDownload()}
            disabled={isBusy}
            data-testid="model-download-btn"
          >
            <Download size={18} aria-hidden="true" />
            <span>{downloadLabel}</span>
          </button>

          <button
            type="button"
            className="touch-target model-setup-secondary"
            onClick={() => void handleImportClick()}
            disabled={isBusy}
            data-testid="model-import-zip-btn"
          >
            <FolderArchive size={18} aria-hidden="true" />
            <span>Importar pacote .zip local</span>
          </button>

          {showManualZip && (
            <form
              className="model-setup-zip-form"
              onSubmit={(e) => void handleManualZipSubmit(e)}
              data-testid="model-manual-zip-form"
            >
              <input
                type="text"
                className="model-setup-input"
                value={manualZipPath}
                onChange={(e) => setManualZipPath(e.target.value)}
                placeholder="C:\caminho\para\inkmd-models-v1.zip"
                aria-label="Caminho local do pacote .zip"
                data-testid="model-manual-zip-input"
              />
              <button
                type="submit"
                className="touch-target model-setup-secondary"
                style={{ width: "auto" }}
                disabled={isBusy}
                data-testid="model-manual-zip-submit"
              >
                Importar
              </button>
            </form>
          )}

          <button
            type="button"
            className="touch-target model-setup-ghost"
            onClick={onDismiss}
            disabled={isBusy}
            data-testid="model-dismiss-btn"
          >
            <span>
              {status?.ready
                ? "Fechar"
                : "Continuar apenas com Canvas + SVG por enquanto"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
