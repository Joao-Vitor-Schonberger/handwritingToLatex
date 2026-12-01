import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  Columns2,
  Cpu,
  FileCode2,
  FolderOpen,
  Moon,
  MousePointer,
  PanelLeft,
  PenTool,
  Sun,
} from "lucide-react";
import type { ModelBundleStatus } from "../shared/types";
import { useTheme } from "./ThemeContext";

export type ViewMode = "canvas" | "split" | "editor";

const MIN_SPLIT_RATIO = 0.2;
const MAX_SPLIT_RATIO = 0.8;

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return 0.5;
  }
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
}

export interface SplitViewShellProps {
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  vaultName: string | null;
  onOpenVault: () => void;
  activeNoteTitle: string;
  modelStatus: ModelBundleStatus | null;
  modelStatusLoading?: boolean;
  onOpenModelStatus: () => void;
  allowMouseDrawing: boolean;
  onToggleMouseDrawing: () => void;
  sidebarSlot?: ReactNode;
  canvasSlot?: ReactNode;
  editorSlot?: ReactNode;
}

export function SplitViewShell({
  viewMode,
  onViewModeChange,
  splitRatio,
  onSplitRatioChange,
  sidebarOpen,
  onToggleSidebar,
  vaultName,
  onOpenVault,
  activeNoteTitle,
  modelStatus,
  modelStatusLoading = false,
  onOpenModelStatus,
  allowMouseDrawing,
  onToggleMouseDrawing,
  sidebarSlot,
  canvasSlot,
  editorSlot,
}: SplitViewShellProps) {
  const { theme, toggleTheme } = useTheme();
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const clampedRatio = clampRatio(splitRatio);

  const handleSplitterPointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      activePointerIdRef.current = e.pointerId;
      setIsDragging(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    [],
  );

  const handleSplitterPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (
        activePointerIdRef.current !== e.pointerId ||
        !splitContainerRef.current
      ) {
        return;
      }
      const rect = splitContainerRef.current.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const next = clampRatio((e.clientX - rect.left) / rect.width);
      onSplitRatioChange(Number(next.toFixed(4)));
    },
    [onSplitRatioChange],
  );

  const endPointerDrag = useCallback((e: PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== e.pointerId) {
      return;
    }
    activePointerIdRef.current = null;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
  }, []);

  const handleSplitterKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        onSplitRatioChange(Number(clampRatio(clampedRatio - 0.05).toFixed(4)));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onSplitRatioChange(Number(clampRatio(clampedRatio + 0.05).toFixed(4)));
      }
    },
    [clampedRatio, onSplitRatioChange],
  );

  const modelStatusLabel = modelStatusLoading
    ? "ONNX: Carregando..."
    : modelStatus?.ready
      ? `ONNX: ${modelStatus.executionProvider}`
      : "Modelos: Offline Setup";

  return (
    <div className="app-shell">
      <header className="app-topbar app-chrome">
        <div className="topbar-group">
          <button
            type="button"
            className="touch-target"
            onClick={onToggleSidebar}
            aria-label="Alternar barra lateral"
            aria-expanded={sidebarOpen}
            aria-pressed={sidebarOpen}
            data-testid="toggle-sidebar-btn"
          >
            <PanelLeft size={18} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="touch-target"
            onClick={onOpenVault}
            aria-label="Selecionar pasta do Vault"
            data-testid="open-vault-btn"
          >
            <FolderOpen size={18} aria-hidden="true" />
            <span>{vaultName ?? "Abrir Vault"}</span>
          </button>

          <span
            className="note-title"
            data-testid="active-note-title"
            title={activeNoteTitle}
          >
            {activeNoteTitle}
          </span>
        </div>

        <div
          className="mode-switch-group"
          role="group"
          aria-label="Modo de visualização"
        >
          <button
            type="button"
            className="touch-target"
            onClick={() => onViewModeChange("canvas")}
            aria-pressed={viewMode === "canvas"}
            data-testid="mode-canvas-btn"
          >
            <PenTool size={16} aria-hidden="true" />
            <span>Canvas</span>
          </button>
          <button
            type="button"
            className="touch-target"
            onClick={() => onViewModeChange("split")}
            aria-pressed={viewMode === "split"}
            data-testid="mode-split-btn"
          >
            <Columns2 size={16} aria-hidden="true" />
            <span>Split</span>
          </button>
          <button
            type="button"
            className="touch-target"
            onClick={() => onViewModeChange("editor")}
            aria-pressed={viewMode === "editor"}
            data-testid="mode-editor-btn"
          >
            <FileCode2 size={16} aria-hidden="true" />
            <span>Markdown</span>
          </button>
        </div>

        <div className="topbar-group">
          <button
            type="button"
            className="touch-target"
            onClick={onToggleMouseDrawing}
            aria-pressed={allowMouseDrawing}
            aria-label="Modo Dev: Escrita com Mouse"
            data-testid="toggle-mouse-dev-btn"
          >
            <MousePointer size={16} aria-hidden="true" />
            <span>
              Modo Dev: Escrita com Mouse ({allowMouseDrawing ? "ON" : "OFF"})
            </span>
          </button>

          <button
            type="button"
            className="touch-target"
            onClick={onOpenModelStatus}
            aria-label="Status dos modelos ONNX"
            data-testid="model-status-btn"
          >
            <span className="status-badge">
              <span
                className={`status-dot${modelStatus?.ready ? " is-ready" : ""}`}
                aria-hidden="true"
              />
              <Cpu size={16} aria-hidden="true" />
              <span>{modelStatusLabel}</span>
            </span>
          </button>

          <button
            type="button"
            className="touch-target"
            onClick={toggleTheme}
            aria-label={
              theme === "light"
                ? "Mudar para tema escuro"
                : "Mudar para tema claro"
            }
            data-testid="toggle-theme-btn"
          >
            {theme === "light" ? (
              <Moon size={18} aria-hidden="true" />
            ) : (
              <Sun size={18} aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      <div className="shell-body">
        {sidebarOpen && (
          <aside
            className="shell-sidebar app-chrome"
            data-testid="vault-sidebar"
            aria-label="Navegação do Vault"
          >
            {sidebarSlot ?? (
              <>
                <strong>Vault Sidebar (Placeholder)</strong>
                <p className="placeholder-muted">
                  {vaultName
                    ? `Vault ativo: ${vaultName}`
                    : "Nenhum Vault local aberto."}
                </p>
                <button
                  type="button"
                  className="touch-target"
                  onClick={onOpenVault}
                >
                  <FolderOpen size={16} aria-hidden="true" />
                  <span>Abrir Vault...</span>
                </button>
              </>
            )}
          </aside>
        )}

        <main ref={splitContainerRef} className="split-workspace">
          <section
            className="split-pane ink-canvas-surface"
            data-testid="canvas-pane"
            aria-label="Canvas Manuscrito"
            style={{
              display: viewMode === "editor" ? "none" : "flex",
              flexBasis:
                viewMode === "canvas" ? "100%" : `${clampedRatio * 100}%`,
              flexGrow: viewMode === "canvas" ? 1 : 0,
              flexShrink: 0,
            }}
          >
            {canvasSlot ?? (
              <div className="placeholder-panel app-chrome">
                <div className="placeholder-card">
                  <strong>Canvas Manuscrito (Placeholder EPIC-03)</strong>
                  <p className="placeholder-muted">
                    Tema: {theme} | Tinta neutra adaptável (
                    {theme === "light" ? "#111827" : "#F3F4F6"})
                  </p>
                  <p className="placeholder-muted">
                    Escrita com Mouse (Dev):{" "}
                    {allowMouseDrawing ? "Ativada" : "Desativada (Somente Stylus)"}
                  </p>
                </div>
              </div>
            )}
          </section>

          {viewMode === "split" && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Redimensionar painéis"
              aria-valuemin={20}
              aria-valuemax={80}
              aria-valuenow={Math.round(clampedRatio * 100)}
              tabIndex={0}
              className="split-divider touch-surface-none"
              data-testid="split-divider"
              data-dragging={isDragging ? "true" : "false"}
              onPointerDown={handleSplitterPointerDown}
              onPointerMove={handleSplitterPointerMove}
              onPointerUp={endPointerDrag}
              onPointerCancel={endPointerDrag}
              onKeyDown={handleSplitterKeyDown}
            />
          )}

          <section
            className="split-pane"
            data-testid="editor-pane"
            aria-label="Editor Markdown"
            style={{
              display: viewMode === "canvas" ? "none" : "flex",
              flexBasis:
                viewMode === "editor" ? "100%" : `${(1 - clampedRatio) * 100}%`,
              flexGrow: 1,
              flexShrink: 1,
            }}
          >
            {editorSlot ?? (
              <div className="placeholder-panel">
                <div className="placeholder-card selectable-text">
                  <strong>Editor Markdown Live Preview (Placeholder EPIC-05)</strong>
                  <p className="placeholder-muted">
                    # {activeNoteTitle.replace(/\.md$/i, "")}
                  </p>
                  <p className="placeholder-muted">
                    Texto e fórmulas KaTeX selecionáveis em painel direito
                    independente da chrome.
                  </p>
                </div>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
