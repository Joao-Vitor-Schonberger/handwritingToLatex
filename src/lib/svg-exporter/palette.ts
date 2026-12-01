import type { PenColorRole } from "../../shared/types";

export const NEUTRAL_INK_LIGHT = "#111827";
export const NEUTRAL_INK_DARK = "#f3f4f6";

export const PEN_COLOR_HEX: Record<Exclude<PenColorRole, "neutral">, string> = {
  blue: "#2563eb",
  red: "#dc2626",
  green: "#16a34a",
  amber: "#d97706",
};

export const PEN_COLOR_ROLES: readonly PenColorRole[] = [
  "neutral",
  "blue",
  "red",
  "green",
  "amber",
] as const;

export const PEN_COLOR_LABELS: Record<PenColorRole, string> = {
  neutral: "Neutra (adaptável ao tema)",
  blue: "Azul",
  red: "Vermelho",
  green: "Verde",
  amber: "Âmbar",
};

export const PEN_WIDTH_PRESETS = [1.5, 2.5, 4.5] as const;
export const HIGHLIGHTER_BASE_WIDTH = 14;
export const HIGHLIGHTER_OPACITY = 0.35;
export const CONVERTED_OPACITY = 0.45;

export function resolveStrokeCanvasColor(
  role: PenColorRole,
  theme: "light" | "dark",
): string {
  if (role === "neutral") {
    return theme === "dark" ? NEUTRAL_INK_DARK : NEUTRAL_INK_LIGHT;
  }
  return PEN_COLOR_HEX[role];
}

export function resolveStrokeSvgFill(role: PenColorRole): string {
  if (role === "neutral") {
    return "currentColor";
  }
  return PEN_COLOR_HEX[role];
}
