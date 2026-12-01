import { useState, type PointerEvent } from "react";
import { ChevronDown, ChevronUp, CornerDownLeft, Delete, Redo2, Space, Undo2 } from "lucide-react";
import type { TouchToolbarEditAction } from "./cursorInsertion";

export type TouchToolbarAction =
  | TouchToolbarEditAction
  | "backspace"
  | "undo"
  | "redo";

export interface TouchToolbarProps {
  onAction: (action: TouchToolbarAction) => void;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onToggleCollapsed?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
}

interface ToolbarButtonDef {
  action: TouchToolbarAction;
  label: string;
  title: string;
  testId: string;
  group: "structure" | "math" | "edit";
}

const TOOLBAR_BUTTONS: readonly ToolbarButtonDef[] = [
  { action: "h1", label: "H1", title: "Título 1 (# )", testId: "toolbar-btn-h1", group: "structure" },
  { action: "h2", label: "H2", title: "Título 2 (## )", testId: "toolbar-btn-h2", group: "structure" },
  { action: "list", label: "Lista", title: "Lista (- )", testId: "toolbar-btn-list", group: "structure" },
  { action: "link", label: "[[Link]]", title: "Wikilink ([[]])", testId: "toolbar-btn-link", group: "structure" },
  { action: "math_inline", label: "$Inline$", title: "Matemática Inline ($...$)", testId: "toolbar-btn-math-inline", group: "math" },
  { action: "math_block", label: "$$Bloco$$", title: "Matemática em Bloco ($$...$$)", testId: "toolbar-btn-math-block", group: "math" },
  { action: "superscript", label: "x^{}", title: "Sobrescrito (^{})", testId: "toolbar-btn-superscript", group: "math" },
  { action: "subscript", label: "x_{}", title: "Subscrito (_{})", testId: "toolbar-btn-subscript", group: "math" },
  { action: "frac", label: "\\frac{}{}", title: "Fração (\\frac{}{})", testId: "toolbar-btn-frac", group: "math" },
  { action: "sqrt", label: "\\sqrt{}", title: "Raiz Quadrada (\\sqrt{})", testId: "toolbar-btn-sqrt", group: "math" },
  { action: "equals", label: "=", title: "Sinal de igual (=)", testId: "toolbar-btn-equals", group: "math" },
  { action: "space", label: "Espaço", title: "Inserir espaço", testId: "toolbar-btn-space", group: "edit" },
  { action: "enter", label: "Enter", title: "Quebra de linha", testId: "toolbar-btn-enter", group: "edit" },
  { action: "backspace", label: "Backspace", title: "Apagar caractere anterior", testId: "toolbar-btn-backspace", group: "edit" },
  { action: "undo", label: "Undo", title: "Desfazer", testId: "toolbar-btn-undo", group: "edit" },
  { action: "redo", label: "Redo", title: "Refazer", testId: "toolbar-btn-redo", group: "edit" },
];

function renderButtonIcon(action: TouchToolbarAction) {
  switch (action) {
    case "space":
      return <Space size={15} aria-hidden="true" />;
    case "enter":
      return <CornerDownLeft size={15} aria-hidden="true" />;
    case "backspace":
      return <Delete size={15} aria-hidden="true" />;
    case "undo":
      return <Undo2 size={15} aria-hidden="true" />;
    case "redo":
      return <Redo2 size={15} aria-hidden="true" />;
    default:
      return null;
  }
}

export function TouchToolbar({
  onAction,
  collapsed: controlledCollapsed,
  defaultCollapsed = false,
  onToggleCollapsed,
  canUndo = true,
  canRedo = true,
}: TouchToolbarProps) {
  const [internalCollapsed, setInternalCollapsed] = useState(defaultCollapsed);
  const isCollapsed = controlledCollapsed ?? internalCollapsed;

  const preserveEditorFocus = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  const handleToggle = () => {
    if (onToggleCollapsed) {
      onToggleCollapsed();
    } else {
      setInternalCollapsed((prev) => !prev);
    }
  };

  return (
    <div
      className="inkmd-touch-toolbar app-chrome"
      data-testid="touch-toolbar"
      role="toolbar"
      aria-label="Barra auxiliar de toque"
    >
      <div className="inkmd-touch-toolbar-header">
        <span className="inkmd-touch-toolbar-title">
          Barra de Toque (Markdown & LaTeX)
        </span>
        <button
          type="button"
          className="touch-target inkmd-toolbar-btn"
          data-testid="touch-toolbar-toggle"
          aria-expanded={!isCollapsed}
          aria-label={
            isCollapsed
              ? "Expandir barra auxiliar de toque"
              : "Recolher barra auxiliar de toque"
          }
          onPointerDown={preserveEditorFocus}
          onClick={handleToggle}
        >
          {isCollapsed ? (
            <>
              <ChevronDown size={16} aria-hidden="true" />
              <span>Mostrar Barra</span>
            </>
          ) : (
            <>
              <ChevronUp size={16} aria-hidden="true" />
              <span>Recolher</span>
            </>
          )}
        </button>
      </div>

      {!isCollapsed && (
        <div
          className="inkmd-touch-toolbar-buttons"
          data-testid="touch-toolbar-buttons"
        >
          {TOOLBAR_BUTTONS.map((btn, index) => {
            const prev = index > 0 ? TOOLBAR_BUTTONS[index - 1] : null;
            const showDivider = prev && prev.group !== btn.group;
            const disabled =
              (btn.action === "undo" && !canUndo) ||
              (btn.action === "redo" && !canRedo);

            return (
              <span
                key={btn.action}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                {showDivider && (
                  <span className="inkmd-toolbar-divider" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className="touch-target inkmd-toolbar-btn"
                  data-testid={btn.testId}
                  title={btn.title}
                  aria-label={btn.title}
                  disabled={disabled}
                  onPointerDown={preserveEditorFocus}
                  onClick={() => onAction(btn.action)}
                >
                  {renderButtonIcon(btn.action)}
                  <span>{btn.label}</span>
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
