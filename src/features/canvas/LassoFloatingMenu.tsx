import { useLayoutEffect, useRef, useState } from "react";
import { Image, Loader2, Sigma, Trash2, Type } from "lucide-react";
import type { ConversionKind } from "../../shared/types";
import {
  computeFloatingMenuPosition,
  DEFAULT_MENU_SIZE,
  type Size2D,
} from "./floatingMenuPosition";
import type { BBox, CameraState } from "./geometry";

export interface LassoFloatingMenuProps {
  selectionBbox: BBox;
  camera: CameraState;
  containerSize: Size2D;
  isConverting: boolean;
  feedbackMessage: string | null;
  onConvert: (kind: ConversionKind) => void;
  onDelete: () => void;
}

export function LassoFloatingMenu({
  selectionBbox,
  camera,
  containerSize,
  isConverting,
  feedbackMessage,
  onConvert,
  onDelete,
}: LassoFloatingMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [measuredSize, setMeasuredSize] = useState<Size2D>(DEFAULT_MENU_SIZE);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      setMeasuredSize((prev) =>
        Math.abs(prev.width - rect.width) < 1 &&
        Math.abs(prev.height - rect.height) < 1
          ? prev
          : { width: rect.width, height: rect.height },
      );
    }
  }, [
    isConverting,
    feedbackMessage,
    selectionBbox,
    containerSize.width,
    containerSize.height,
  ]);

  const effectiveContainer: Size2D =
    containerSize.width > 0 && containerSize.height > 0
      ? containerSize
      : { width: 800, height: 600 };

  const pos = computeFloatingMenuPosition(
    selectionBbox,
    camera,
    effectiveContainer,
    measuredSize,
  );

  return (
    <div
      ref={menuRef}
      className="lasso-floating-menu app-chrome"
      role="toolbar"
      aria-label="Ações da seleção por laço"
      data-testid="lasso-floating-menu"
      data-placement={pos.placement}
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
      }}
    >
      <div className="lasso-floating-actions">
        <button
          type="button"
          className="touch-target lasso-action-btn"
          disabled={isConverting}
          data-testid="lasso-convert-text-btn"
          onClick={() => onConvert("text")}
        >
          <Type size={16} aria-hidden="true" />
          <span>Texto</span>
        </button>

        <button
          type="button"
          className="touch-target lasso-action-btn"
          disabled={isConverting}
          data-testid="lasso-convert-inline-btn"
          onClick={() => onConvert("math_inline")}
        >
          <Sigma size={16} aria-hidden="true" />
          <span>$Inline$</span>
        </button>

        <button
          type="button"
          className="touch-target lasso-action-btn"
          disabled={isConverting}
          data-testid="lasso-convert-block-btn"
          onClick={() => onConvert("math_block")}
        >
          <Sigma size={16} aria-hidden="true" />
          <span>$$Bloco$$</span>
        </button>

        <button
          type="button"
          className="touch-target lasso-action-btn"
          disabled={isConverting}
          data-testid="lasso-convert-svg-btn"
          onClick={() => onConvert("svg")}
        >
          <Image size={16} aria-hidden="true" />
          <span>SVG</span>
        </button>

        <button
          type="button"
          className="touch-target lasso-action-btn lasso-action-danger"
          disabled={isConverting}
          data-testid="lasso-delete-btn"
          onClick={onDelete}
        >
          <Trash2 size={16} aria-hidden="true" />
          <span>Excluir</span>
        </button>
      </div>

      {(isConverting || feedbackMessage) && (
        <div
          className={`lasso-status-row${feedbackMessage && !isConverting ? " lasso-feedback-error" : ""}`}
          role="status"
          data-testid="lasso-status-row"
        >
          {isConverting && (
            <>
              <Loader2
                size={16}
                className="canvas-spinner"
                data-testid="lasso-loading-spinner"
                aria-hidden="true"
              />
              <span>Convertendo seleção...</span>
            </>
          )}
          {!isConverting && feedbackMessage && (
            <span data-testid="lasso-feedback-message">{feedbackMessage}</span>
          )}
        </div>
      )}
    </div>
  );
}
