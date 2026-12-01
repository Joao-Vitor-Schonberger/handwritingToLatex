import {
  Eraser,
  Eye,
  EyeOff,
  Grid3x3,
  Highlighter,
  Lasso,
  Pen,
  Redo2,
  Rows3,
  Square,
  Undo2,
} from "lucide-react";
import {
  PEN_COLOR_LABELS,
  PEN_COLOR_ROLES,
  PEN_WIDTH_PRESETS,
  resolveStrokeCanvasColor,
} from "../../lib/svg-exporter";
import type {
  BackgroundPattern,
  PenColorRole,
  ToolKind,
} from "../../shared/types";

export interface CanvasToolbarProps {
  activeTool: ToolKind;
  onToolChange: (tool: ToolKind) => void;
  colorRole: PenColorRole;
  onColorRoleChange: (role: PenColorRole) => void;
  penWidth: number;
  onPenWidthChange: (width: number) => void;
  background: BackgroundPattern;
  onBackgroundChange: (bg: BackgroundPattern) => void;
  highlightConverted: boolean;
  onHighlightConvertedChange: (next: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  zoom: number;
  onResetZoom?: () => void;
  theme: "light" | "dark";
}

const BACKGROUND_OPTIONS: ReadonlyArray<{
  id: BackgroundPattern;
  label: string;
}> = [
  { id: "dots", label: "Fundo pontilhado" },
  { id: "grid", label: "Fundo quadriculado" },
  { id: "lines", label: "Fundo pautado" },
  { id: "blank", label: "Fundo liso" },
];

export function CanvasToolbar({
  activeTool,
  onToolChange,
  colorRole,
  onColorRoleChange,
  penWidth,
  onPenWidthChange,
  background,
  onBackgroundChange,
  highlightConverted,
  onHighlightConvertedChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  zoom,
  onResetZoom,
  theme,
}: CanvasToolbarProps) {
  return (
    <div
      className="canvas-toolbar app-chrome"
      role="toolbar"
      aria-label="Ferramentas do Canvas"
      data-testid="canvas-toolbar"
    >
      <div className="canvas-toolbar-group" role="group" aria-label="Ferramentas">
        <button
          type="button"
          className="touch-target"
          aria-pressed={activeTool === "pen"}
          aria-label="Caneta"
          title="Caneta"
          data-testid="tool-pen-btn"
          onClick={() => onToolChange("pen")}
        >
          <Pen size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="touch-target"
          aria-pressed={activeTool === "highlighter"}
          aria-label="Marca-texto"
          title="Marca-texto"
          data-testid="tool-highlighter-btn"
          onClick={() => onToolChange("highlighter")}
        >
          <Highlighter size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="touch-target"
          aria-pressed={activeTool === "eraser"}
          aria-label="Borracha por traço"
          title="Borracha por traço"
          data-testid="tool-eraser-btn"
          onClick={() => onToolChange("eraser")}
        >
          <Eraser size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="touch-target"
          aria-pressed={activeTool === "lasso"}
          aria-label="Laço de seleção"
          title="Laço de seleção"
          data-testid="tool-lasso-btn"
          onClick={() => onToolChange("lasso")}
        >
          <Lasso size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="canvas-toolbar-group" role="group" aria-label="Cores da tinta">
        {PEN_COLOR_ROLES.map((role) => {
          const swatchColor = resolveStrokeCanvasColor(role, theme);
          return (
            <button
              key={role}
              type="button"
              className="touch-target"
              aria-pressed={colorRole === role}
              aria-label={`Cor ${PEN_COLOR_LABELS[role]}`}
              title={PEN_COLOR_LABELS[role]}
              data-testid={`color-${role}-btn`}
              onClick={() => onColorRoleChange(role)}
            >
              <span
                className="canvas-color-swatch"
                style={{ backgroundColor: swatchColor }}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>

      <div className="canvas-toolbar-group" role="group" aria-label="Espessura da caneta">
        {PEN_WIDTH_PRESETS.map((width) => {
          const dotSize = Math.round(width * 2 + 4);
          return (
            <button
              key={width}
              type="button"
              className="touch-target"
              aria-pressed={penWidth === width}
              aria-label={`Espessura ${width}px`}
              title={`Espessura ${width}px`}
              data-testid={`width-${width}-btn`}
              onClick={() => onPenWidthChange(width)}
            >
              <span
                className="canvas-width-dot"
                style={{ width: `${dotSize}px`, height: `${dotSize}px` }}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>

      <div className="canvas-toolbar-group" role="group" aria-label="Padrão de fundo">
        {BACKGROUND_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            className="touch-target"
            aria-pressed={background === opt.id}
            aria-label={opt.label}
            title={opt.label}
            data-testid={`bg-${opt.id}-btn`}
            onClick={() => onBackgroundChange(opt.id)}
          >
            {opt.id === "dots" && <span aria-hidden="true">••</span>}
            {opt.id === "grid" && <Grid3x3 size={16} aria-hidden="true" />}
            {opt.id === "lines" && <Rows3 size={16} aria-hidden="true" />}
            {opt.id === "blank" && <Square size={16} aria-hidden="true" />}
          </button>
        ))}
      </div>

      <div className="canvas-toolbar-group" role="group" aria-label="Indicador e histórico">
        <button
          type="button"
          className="touch-target"
          aria-pressed={highlightConverted}
          aria-label="Destacar já convertidos"
          title="Destacar já convertidos"
          data-testid="toggle-highlight-converted-btn"
          onClick={() => onHighlightConvertedChange(!highlightConverted)}
        >
          {highlightConverted ? (
            <Eye size={16} aria-hidden="true" />
          ) : (
            <EyeOff size={16} aria-hidden="true" />
          )}
          <span>Convertidos</span>
        </button>

        <button
          type="button"
          className="touch-target"
          disabled={!canUndo}
          aria-label="Desfazer"
          title="Desfazer"
          data-testid="canvas-undo-btn"
          onClick={onUndo}
        >
          <Undo2 size={18} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="touch-target"
          disabled={!canRedo}
          aria-label="Refazer"
          title="Refazer"
          data-testid="canvas-redo-btn"
          onClick={onRedo}
        >
          <Redo2 size={18} aria-hidden="true" />
        </button>

        {onResetZoom && (
          <button
            type="button"
            className="touch-target"
            aria-label="Redefinir zoom para 100%"
            title="Redefinir zoom para 100%"
            data-testid="canvas-zoom-reset-btn"
            onClick={onResetZoom}
          >
            <span>{Math.round(zoom * 100)}%</span>
          </button>
        )}
      </div>
    </div>
  );
}
