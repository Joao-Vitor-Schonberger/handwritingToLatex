import type { Stroke, StrokePoint } from "../../shared/types";

export type BBox = [number, number, number, number];

export interface Point2D {
  x: number;
  y: number;
}

export interface CameraState {
  scrollLeft: number;
  scrollTop: number;
  zoom: number;
}

export interface TwoTouchMetrics {
  cx: number;
  cy: number;
  distance: number;
}

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 3.0;
export const INITIAL_CANVAS_HEIGHT = 1600;
export const CANVAS_GROWTH_THRESHOLD = 400;
export const CANVAS_GROWTH_INCREMENT = 1200;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1.0;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToLogical(
  screenX: number,
  screenY: number,
  camera: CameraState,
): Point2D {
  const safeZoom = camera.zoom > 0 ? camera.zoom : 1;
  return {
    x: (screenX + camera.scrollLeft) / safeZoom,
    y: (screenY + camera.scrollTop) / safeZoom,
  };
}

export function logicalToScreen(
  logicalX: number,
  logicalY: number,
  camera: CameraState,
): Point2D {
  return {
    x: logicalX * camera.zoom - camera.scrollLeft,
    y: logicalY * camera.zoom - camera.scrollTop,
  };
}

export function computeStrokeBbox(
  points: readonly Pick<StrokePoint, "x" | "y">[],
): BBox {
  if (points.length === 0) {
    return [0, 0, 0, 0];
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return [minX, minY, maxX, maxY];
}

export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function computeViewportBbox(
  camera: CameraState,
  viewportWidth: number,
  viewportHeight: number,
  margin = 24,
): BBox {
  const safeZoom = camera.zoom > 0 ? camera.zoom : 1;
  const minX = camera.scrollLeft / safeZoom - margin;
  const minY = camera.scrollTop / safeZoom - margin;
  const maxX = (camera.scrollLeft + viewportWidth) / safeZoom + margin;
  const maxY = (camera.scrollTop + viewportHeight) / safeZoom + margin;
  return [minX, minY, maxX, maxY];
}

export function computeNextCanvasHeight(
  strokeBbox: BBox,
  currentCanvasHeight: number,
): number {
  let nextHeight = Math.max(INITIAL_CANVAS_HEIGHT, currentCanvasHeight);
  const maxY = strokeBbox[3];
  while (maxY >= nextHeight - CANVAS_GROWTH_THRESHOLD) {
    nextHeight += CANVAS_GROWTH_INCREMENT;
  }
  return nextHeight;
}

export function computeZoomAroundPoint(
  camera: CameraState,
  focalScreenX: number,
  focalScreenY: number,
  nextZoom: number,
  deltaCx = 0,
  deltaCy = 0,
): CameraState {
  const oldZoom = camera.zoom > 0 ? camera.zoom : 1;
  const clampedZoom = clampZoom(nextZoom);
  const logicalX = (focalScreenX + camera.scrollLeft) / oldZoom;
  const logicalY = (focalScreenY + camera.scrollTop) / oldZoom;

  return {
    scrollLeft: logicalX * clampedZoom - focalScreenX - deltaCx,
    scrollTop: logicalY * clampedZoom - focalScreenY - deltaCy,
    zoom: clampedZoom,
  };
}

export function computeTwoTouchMetrics(
  p1: Point2D,
  p2: Point2D,
): TwoTouchMetrics {
  return {
    cx: (p1.x + p2.x) / 2,
    cy: (p1.y + p2.y) / 2,
    distance: Math.hypot(p2.x - p1.x, p2.y - p1.y),
  };
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

function orientation(p: Point2D, q: Point2D, r: Point2D): number {
  const val = (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);
  if (Math.abs(val) <= 1e-9) return 0;
  return val > 0 ? 1 : 2;
}

function onSegment(p: Point2D, q: Point2D, r: Point2D): boolean {
  return (
    q.x <= Math.max(p.x, r.x) + 1e-9 &&
    q.x >= Math.min(p.x, r.x) - 1e-9 &&
    q.y <= Math.max(p.y, r.y) + 1e-9 &&
    q.y >= Math.min(p.y, r.y) - 1e-9
  );
}

export function segmentsIntersect(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
): boolean {
  const o1 = orientation(a1, a2, b1);
  const o2 = orientation(a1, a2, b2);
  const o3 = orientation(b1, b2, a1);
  const o4 = orientation(b1, b2, a2);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a1, b1, a2)) return true;
  if (o2 === 0 && onSegment(a1, b2, a2)) return true;
  if (o3 === 0 && onSegment(b1, a1, b2)) return true;
  if (o4 === 0 && onSegment(b1, a2, b2)) return true;
  return false;
}

export function hitTestStrokeEraser(
  strokes: readonly Stroke[],
  prevLogical: Point2D,
  currLogical: Point2D,
  eraserRadius = 10,
): string[] {
  const hitIds: string[] = [];
  const segMinX = Math.min(prevLogical.x, currLogical.x);
  const segMinY = Math.min(prevLogical.y, currLogical.y);
  const segMaxX = Math.max(prevLogical.x, currLogical.x);
  const segMaxY = Math.max(prevLogical.y, currLogical.y);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const threshold = eraserRadius + stroke.baseWidth * 0.5;
    const queryBbox: BBox = [
      segMinX - threshold,
      segMinY - threshold,
      segMaxX + threshold,
      segMaxY + threshold,
    ];
    if (!bboxesIntersect(stroke.bbox, queryBbox)) {
      continue;
    }

    if (stroke.points.length === 1) {
      const pt = stroke.points[0];
      if (
        pointToSegmentDistance(
          pt.x,
          pt.y,
          prevLogical.x,
          prevLogical.y,
          currLogical.x,
          currLogical.y,
        ) <= threshold
      ) {
        hitIds.push(stroke.id);
      }
      continue;
    }

    let hit = false;
    for (let i = 0; i < stroke.points.length - 1; i += 1) {
      const p1 = stroke.points[i];
      const p2 = stroke.points[i + 1];
      if (segmentsIntersect(prevLogical, currLogical, p1, p2)) {
        hit = true;
        break;
      }
      const minDist = Math.min(
        pointToSegmentDistance(
          p1.x,
          p1.y,
          prevLogical.x,
          prevLogical.y,
          currLogical.x,
          currLogical.y,
        ),
        pointToSegmentDistance(
          p2.x,
          p2.y,
          prevLogical.x,
          prevLogical.y,
          currLogical.x,
          currLogical.y,
        ),
        pointToSegmentDistance(prevLogical.x, prevLogical.y, p1.x, p1.y, p2.x, p2.y),
        pointToSegmentDistance(currLogical.x, currLogical.y, p1.x, p1.y, p2.x, p2.y),
      );
      if (minDist <= threshold) {
        hit = true;
        break;
      }
    }

    if (hit) {
      hitIds.push(stroke.id);
    }
  }

  return hitIds;
}

export function isPointInPolygon(
  x: number,
  y: number,
  polygon: readonly Point2D[],
): boolean {
  if (polygon.length < 3) {
    return false;
  }

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (
      pointToSegmentDistance(
        x,
        y,
        polygon[j].x,
        polygon[j].y,
        polygon[i].x,
        polygon[i].y,
      ) <= 1e-6
    ) {
      return true;
    }
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

export function segmentIntersectsPolygon(
  a: Point2D,
  b: Point2D,
  polygon: readonly Point2D[],
): boolean {
  if (polygon.length < 3) {
    return false;
  }
  if (isPointInPolygon(a.x, a.y, polygon) || isPointInPolygon(b.x, b.y, polygon)) {
    return true;
  }
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (segmentsIntersect(a, b, polygon[j], polygon[i])) {
      return true;
    }
  }
  return false;
}

export function findStrokesInLasso(
  strokes: readonly Stroke[],
  polygon: readonly Point2D[],
): Stroke[] {
  if (polygon.length < 3) {
    return [];
  }
  const polyBbox = computeStrokeBbox(polygon);
  const selected: Stroke[] = [];

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    if (!bboxesIntersect(stroke.bbox, polyBbox)) continue;

    let matches = false;
    for (const pt of stroke.points) {
      if (isPointInPolygon(pt.x, pt.y, polygon)) {
        matches = true;
        break;
      }
    }

    if (!matches && stroke.points.length >= 2) {
      for (let i = 0; i < stroke.points.length - 1; i += 1) {
        if (
          segmentIntersectsPolygon(
            stroke.points[i],
            stroke.points[i + 1],
            polygon,
          )
        ) {
          matches = true;
          break;
        }
      }
    }

    if (matches) {
      selected.push(stroke);
    }
  }

  return selected;
}

export function computeSelectionBBox(strokes: readonly Stroke[]): BBox | null {
  if (strokes.length === 0) {
    return null;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const stroke of strokes) {
    const bbox =
      stroke.bbox && stroke.bbox.length === 4
        ? stroke.bbox
        : computeStrokeBbox(stroke.points);
    if (bbox[0] < minX) minX = bbox[0];
    if (bbox[1] < minY) minY = bbox[1];
    if (bbox[2] > maxX) maxX = bbox[2];
    if (bbox[3] > maxY) maxY = bbox[3];
  }

  if (!Number.isFinite(minX)) {
    return null;
  }
  return [minX, minY, maxX, maxY];
}
