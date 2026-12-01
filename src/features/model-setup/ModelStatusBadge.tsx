import { Cpu } from "lucide-react";
import type { ModelBundleStatus } from "../../shared/types";

export interface ModelStatusBadgeProps {
  status: ModelBundleStatus | null;
  loading?: boolean;
  onClick: () => void;
  className?: string;
  testId?: string;
}

export function ModelStatusBadge({
  status,
  loading = false,
  onClick,
  className,
  testId = "model-status-btn",
}: ModelStatusBadgeProps) {
  const label = loading
    ? "ONNX: Carregando..."
    : status?.ready
      ? `ONNX: ${status.executionProvider}`
      : "Modelos: Offline Setup";

  const ariaLabel = loading
    ? "Verificando modelos ONNX"
    : status?.ready
      ? `Modelos ONNX prontos via ${status.executionProvider}`
      : "Configurar modelos ONNX offline";

  return (
    <button
      type="button"
      className={className ? `touch-target ${className}` : "touch-target"}
      onClick={onClick}
      aria-label={ariaLabel}
      data-testid={testId}
    >
      <span className="status-badge">
        <span
          className={`status-dot${status?.ready ? " is-ready" : ""}`}
          aria-hidden="true"
        />
        <Cpu size={16} aria-hidden="true" />
        <span>{label}</span>
      </span>
    </button>
  );
}
