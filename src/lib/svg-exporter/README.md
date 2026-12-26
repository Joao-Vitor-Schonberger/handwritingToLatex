# svg-exporter

## Overview

Pure TypeScript library for resolving ink stroke color palettes, generating pressure-aware stroke outline polygons via `perfect-freehand`, converting polygon outlines to SVG path data (`d` strings), and serializing ink strokes into self-contained, theme-adaptive SVG markup (`<svg>...</svg>`). Consumes shared stroke domain types (`PenColorRole`, `Stroke`, `StrokePoint`, `StrokeTool`) from `../../shared/types` and `getStroke` / `StrokeOptions` from `perfect-freehand`.

## Interface

- `[index.ts:re-exports]` Public barrel re-exporting all exported constants, types, and functions from `./palette`, `./strokePath`, and `./svgExporter`.
- `[palette.ts:NEUTRAL_INK_LIGHT]` `export const NEUTRAL_INK_LIGHT = "#111827"` — canvas neutral ink hex color for light themes.
- `[palette.ts:NEUTRAL_INK_DARK]` `export const NEUTRAL_INK_DARK = "#f3f4f6"` — canvas neutral ink hex color for dark themes.
- `[palette.ts:PEN_COLOR_HEX]` `export const PEN_COLOR_HEX: Record<Exclude<PenColorRole, "neutral">, string>` — fixed hex color map (`blue: "#2563eb"`, `red: "#dc2626"`, `green: "#16a34a"`, `amber: "#d97706"`).
- `[palette.ts:PEN_COLOR_ROLES]` `export const PEN_COLOR_ROLES: readonly PenColorRole[]` — ordered tuple of color roles (`["neutral", "blue", "red", "green", "amber"]`).
- `[palette.ts:PEN_COLOR_LABELS]` `export const PEN_COLOR_LABELS: Record<PenColorRole, string>` — Portuguese UI display labels for each `PenColorRole`.
- `[palette.ts:PEN_WIDTH_PRESETS]` `export const PEN_WIDTH_PRESETS = [1.5, 2.5, 4.5] as const` — preset pen stroke widths.
- `[palette.ts:HIGHLIGHTER_BASE_WIDTH]` `export const HIGHLIGHTER_BASE_WIDTH = 14` — base width constant for highlighter strokes.
- `[palette.ts:HIGHLIGHTER_OPACITY]` `export const HIGHLIGHTER_OPACITY = 0.35` — opacity constant for highlighter strokes.
- `[palette.ts:CONVERTED_OPACITY]` `export const CONVERTED_OPACITY = 0.45` — opacity constant for converted strokes.
- `[palette.ts:resolveStrokeCanvasColor]` `export function resolveStrokeCanvasColor(role: PenColorRole, theme: "light" | "dark"): string` — resolves a `PenColorRole` to a canvas hex color for the given theme.
- `[palette.ts:resolveStrokeSvgFill]` `export function resolveStrokeSvgFill(role: PenColorRole): string` — resolves a `PenColorRole` to an SVG `fill` attribute value.
- `[strokePath.ts:OutlineVertex]` `export type OutlineVertex = [number, number]` — 2D vertex coordinate tuple.
- `[strokePath.ts:normalizeStrokePressure]` `export function normalizeStrokePressure(rawPressure: number | undefined, simulatePressure: boolean): number` — normalizes raw pointer pressure into `(0, 1]`.
- `[strokePath.ts:getPerfectFreehandOptions]` `export function getPerfectFreehandOptions(tool: StrokeTool, baseWidth: number, isComplete: boolean, simulatePressure: boolean): StrokeOptions` — builds `perfect-freehand` options for a given tool and width.
- `[strokePath.ts:getPerfectFreehandOutline]` `export function getPerfectFreehandOutline(points: readonly StrokePoint[], tool: StrokeTool, baseWidth: number, isComplete: boolean, simulatePressure: boolean): OutlineVertex[]` — computes polygon outline vertices from stroke points via `getStroke`.
- `[strokePath.ts:outlineToSvgPathData]` `export function outlineToSvgPathData(outline: readonly OutlineVertex[], closed = true): string` — converts outline vertices into an SVG path `d` string.
- `[svgExporter.ts:SVG_EXPORT_PADDING]` `export const SVG_EXPORT_PADDING = 12` — padding (in SVG units) added around the exported stroke bounding box.
- `[svgExporter.ts:strokesToAdaptiveSvg]` `export function strokesToAdaptiveSvg(strokes: Stroke[]): string` — serializes an array of `Stroke` objects into a padded, theme-adaptive `<svg>` document string.

## Invariants

- `[palette.ts:resolveStrokeCanvasColor]` Maps `"neutral"` to `NEUTRAL_INK_DARK` (`"#f3f4f6"`) when `theme === "dark"` and `NEUTRAL_INK_LIGHT` (`"#111827"`) when `theme === "light"`; all non-neutral `PenColorRole` values resolve via `PEN_COLOR_HEX[role]`.
- `[palette.ts:resolveStrokeSvgFill]` Maps `"neutral"` to `"currentColor"` for theme-adaptive SVG rendering; all non-neutral `PenColorRole` values resolve to fixed hex colors via `PEN_COLOR_HEX[role]`.
- `[strokePath.ts:normalizeStrokePressure]` Always returns a number in `(0, 1]`: if `rawPressure` is `undefined`, non-finite (`!Number.isFinite`), or `<= 0`, returns `0.5`; otherwise returns `Math.min(1, rawPressure)` (identical logic in both `simulatePressure` branches).
- `[strokePath.ts:getPerfectFreehandOptions]` Enforces `thinning: 0` and `simulatePressure: false` whenever `tool === "highlighter"` regardless of the `simulatePressure` argument; for other tools sets `thinning: 0.5` and forwards `simulatePressure`. Both branches fix `smoothing: 0.5`, `streamline: 0.5`, `start: { cap: true, taper: 0 }`, `end: { cap: true, taper: 0 }`, and `last: isComplete`.
- `[strokePath.ts:getPerfectFreehandOutline]` Returns `[]` immediately when `points.length === 0`, `!Number.isFinite(baseWidth)`, or `baseWidth <= 0`; normalizes every point's pressure via `normalizeStrokePressure` before calling `getStroke` and projects results to `[x, y]` tuples.
- `[strokePath.ts:formatSvgNumber]` Rounds every emitted SVG coordinate to 2 decimal places (`Math.round(value * 100) / 100`) and normalizes negative zero (`Object.is(rounded, -0)`) to `"0"`.
- `[strokePath.ts:outlineToSvgPathData]` Returns `""` for an empty outline; emits linear `M ... L ...` commands for 1 to 3 vertices (appending `Z` iff `closed` is `true`); emits midpoint-smoothed quadratic Bezier `M ... Q ...` commands for 4 or more vertices, wrapping to vertex `0` and closing with `Z` when `closed` is `true` or finishing with `L` to the last vertex when `closed` is `false`.
- `[svgExporter.ts:EMPTY_SVG]` `[svgExporter.ts:strokesToAdaptiveSvg]` Returns `'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"></svg>'` whenever `strokes.length === 0`, no outlines are prepared, any bounding-box extreme (`minX`, `minY`, `maxX`, `maxY`) is non-finite, or no non-empty `<path>` strings are produced.
- `[svgExporter.ts:strokesToAdaptiveSvg]` Invokes `getPerfectFreehandOutline` with `isComplete = true` and `simulatePressure = false`; if the generated outline is empty while `stroke.points.length > 0`, falls back to the raw `[pt.x, pt.y]` coordinates for bounding-box computation and path generation.
- `[svgExporter.ts:strokesToAdaptiveSvg]` `[svgExporter.ts:roundDim]` Translates all outline vertices into non-negative padded viewport coordinates using `offsetX = -minX + SVG_EXPORT_PADDING` and `offsetY = -minY + SVG_EXPORT_PADDING` (`SVG_EXPORT_PADDING = 12`), and clamps exported `width` and `height` to at least `1` (`Math.max(1, max - min + SVG_EXPORT_PADDING * 2)`) rounded to 2 decimal places.
- `[svgExporter.ts:strokesToAdaptiveSvg]` Emits `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">` containing closed `<path d="..." fill="..." />` elements (`outlineToSvgPathData(..., true)`), attaching `fill-opacity="0.35"` (`HIGHLIGHTER_OPACITY`) if and only if `stroke.tool === "highlighter"`.

## Side Effects

- None

## Verification

- Run: `npm test`
