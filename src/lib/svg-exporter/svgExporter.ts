import type { Stroke } from "../../shared/types";
import { HIGHLIGHTER_OPACITY, resolveStrokeSvgFill } from "./palette";
import {
  getPerfectFreehandOutline,
  outlineToSvgPathData,
  type OutlineVertex,
} from "./strokePath";

export const SVG_EXPORT_PADDING = 12;

const EMPTY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"></svg>';

function roundDim(value: number): number {
  return Math.round(value * 100) / 100;
}

export function strokesToAdaptiveSvg(strokes: Stroke[]): string {
  if (strokes.length === 0) {
    return EMPTY_SVG;
  }

  const prepared: Array<{ stroke: Stroke; outline: OutlineVertex[] }> = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const stroke of strokes) {
    const outline = getPerfectFreehandOutline(
      stroke.points,
      stroke.tool,
      stroke.baseWidth,
      true,
      false,
    );

    if (outline.length > 0) {
      for (const [x, y] of outline) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      prepared.push({ stroke, outline });
    } else if (stroke.points.length > 0) {
      const fallbackOutline: OutlineVertex[] = [];
      for (const pt of stroke.points) {
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
        fallbackOutline.push([pt.x, pt.y]);
      }
      prepared.push({ stroke, outline: fallbackOutline });
    }
  }

  if (
    prepared.length === 0 ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return EMPTY_SVG;
  }

  const offsetX = -minX + SVG_EXPORT_PADDING;
  const offsetY = -minY + SVG_EXPORT_PADDING;
  const width = roundDim(Math.max(1, maxX - minX + SVG_EXPORT_PADDING * 2));
  const height = roundDim(Math.max(1, maxY - minY + SVG_EXPORT_PADDING * 2));

  const pathElements: string[] = [];

  for (const { stroke, outline } of prepared) {
    const translated: OutlineVertex[] = outline.map(([x, y]) => [
      x + offsetX,
      y + offsetY,
    ]);
    const d = outlineToSvgPathData(translated, true);
    if (!d) continue;

    const fill = resolveStrokeSvgFill(stroke.colorRole);
    const opacityAttr =
      stroke.tool === "highlighter"
        ? ` fill-opacity="${HIGHLIGHTER_OPACITY}"`
        : "";
    pathElements.push(`<path d="${d}" fill="${fill}"${opacityAttr} />`);
  }

  if (pathElements.length === 0) {
    return EMPTY_SVG;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${pathElements.join("")}</svg>`;
}
