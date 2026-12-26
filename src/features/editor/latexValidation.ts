import katex from "katex";

export interface LatexValidationResult {
  valid: boolean;
  error?: string;
}

export interface KatexRenderResult {
  html: string;
  hasError: boolean;
  error?: string;
}

/**
 * Validates a raw LaTeX math expression using KaTeX strict parsing (`throwOnError: true`).
 * Used by EPIC-06 post-OCR syntax validation (RF-08) and editor diagnostics.
 */
export function validateLatexWithKatex(latex: string): LatexValidationResult {
  try {
    katex.renderToString(latex, {
      throwOnError: true,
      strict: false,
    });
    return { valid: true };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro de sintaxe LaTeX inválido.";
    return { valid: false, error: message };
  }
}

/**
 * Renders a LaTeX expression to HTML for Live Preview without throwing on malformed input.
 * Uses a single KaTeX pass on valid expressions; only falls back to `throwOnError: false`
 * when the strict parse throws, preserving `displayMode` and the exact parser error.
 */
export function renderKatexHtml(
  latex: string,
  displayMode: boolean,
): KatexRenderResult {
  try {
    const html = katex.renderToString(latex, {
      displayMode,
      throwOnError: true,
      strict: false,
    });
    return {
      html,
      hasError: false,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Erro ao renderizar LaTeX.";
    try {
      const html = katex.renderToString(latex, {
        displayMode,
        throwOnError: false,
        strict: false,
      });
      return {
        html,
        hasError: true,
        error: message,
      };
    } catch {
      return {
        html: `<span class="katex-error">${escapeHtml(latex)}</span>`,
        hasError: true,
        error: message,
      };
    }
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
