import {
  CONVERTED_OPACITY,
  HIGHLIGHTER_OPACITY,
  resolveStrokeCanvasColor,
  getPerfectFreehandOutline,
  type OutlineVertex,
} from "../../lib/svg-exporter";
import type {
  BackgroundPattern,
  Stroke,
  StrokeTool,
} from "../../shared/types";
import {
  bboxesIntersect,
  computeViewportBbox,
  type BBox,
  type CameraState,
  type Point2D,
} from "./geometry";
import type { ActiveStrokeDraft } from "./pointerStateMachine";

const outlineCache = new WeakMap<Stroke, OutlineVertex[]>();

function getCachedCompletedOutline(stroke: Stroke): OutlineVertex[] {
  const cached = outlineCache.get(stroke);
  if (cached) {
    return cached;
  }
  const outline = getPerfectFreehandOutline(
    stroke.points,
    stroke.tool,
    stroke.baseWidth,
    true,
    false,
  );
  outlineCache.set(stroke, outline);
  return outline;
}

export function computeStrokeAlpha(
  tool: StrokeTool,
  converted: boolean,
  highlightConverted: boolean,
): number {
  const base = tool === "highlighter" ? HIGHLIGHTER_OPACITY : 1;
  return highlightConverted && converted ? base * CONVERTED_OPACITY : base;
}

export function drawOutlineToContext(
  ctx: CanvasRenderingContext2D,
  outline: readonly OutlineVertex[],
): void {
  if (outline.length === 0) {
    return;
  }

  ctx.beginPath();
  if (outline.length < 4) {
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i += 1) {
      ctx.lineTo(outline[i][0], outline[i][1]);
    }
    ctx.closePath();
    ctx.fill();
    return;
  }

  ctx.moveTo(outline[0][0], outline[0][1]);
  const count = outline.length;
  for (let i = 0; i < count; i += 1) {
    const curr = outline[i];
    const next = outline[(i + 1) % count];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    ctx.quadraticCurveTo(curr[0], curr[1], midX, midY);
  }
  ctx.closePath();
  ctx.fill();
}

const PATTERN_SPACING = 28;

export function drawBackgroundPattern(
  ctx: CanvasRenderingContext2D,
  pattern: BackgroundPattern,
  theme: "light" | "dark",
  camera: CameraState,
  viewportWidth: number,
  viewportHeight: number,
  canvasHeight: number,
): void {
  const safeZoom = camera.zoom > 0 ? camera.zoom : 1;
  const minX = camera.scrollLeft / safeZoom;
  const maxX = (camera.scrollLeft + viewportWidth) / safeZoom;
  const minY = Math.max(0, camera.scrollTop / safeZoom);
  const maxY = Math.min(
    canvasHeight,
    (camera.scrollTop + viewportHeight) / safeZoom,
  );

  // Subtle sheet bottom border indicator when visible
  if ((camera.scrollTop + viewportHeight) / safeZoom >= canvasHeight - 2) {
    ctx.save();
    ctx.strokeStyle =
      theme === "dark" ? "rgba(148, 163, 184, 0.25)" : "rgba(100, 116, 139, 0.25)";
    ctx.lineWidth = 1 / safeZoom;
    ctx.setLineDash?.([8 / safeZoom, 6 / safeZoom]);
    ctx.beginPath();
    ctx.moveTo(minX, canvasHeight);
    ctx.lineTo(maxX, canvasHeight);
    ctx.stroke();
    ctx.restore();
  }

  if (pattern === "blank" || maxY < minY) {
    return;
  }

  const startX = Math.floor(minX / PATTERN_SPACING) * PATTERN_SPACING;
  const startY = Math.floor(minY / PATTERN_SPACING) * PATTERN_SPACING;

  ctx.save();
  if (pattern === "dots") {
    ctx.fillStyle =
      theme === "dark" ? "rgba(248, 250, 252, 0.18)" : "rgba(15, 23, 42, 0.16)";
    const radius = Math.max(0.8, 1.3 / Math.sqrt(safeZoom));
    for (let y = startY; y <= maxY; y += PATTERN_SPACING) {
      if (y < 0) continue;
      for (let x = startX; x <= maxX; x += PATTERN_SPACING) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
    return;
  }

  ctx.strokeStyle =
    theme === "dark" ? "rgba(248, 250, 252, 0.09)" : "rgba(15, 23, 42, 0.08)";
  ctx.lineWidth = 1 / safeZoom;
  ctx.beginPath();

  for (let y = startY; y <= maxY; y += PATTERN_SPACING) {
    if (y < 0) continue;
    ctx.moveTo(minX, y);
    ctx.lineTo(maxX, y);
  }

  if (pattern === "grid") {
    for (let x = startX; x <= maxX; x += PATTERN_SPACING) {
      ctx.moveTo(x, Math.max(0, minY));
      ctx.lineTo(x, maxY);
    }
  }

  ctx.stroke();
  ctx.restore();
}

export interface StaticLayerRenderParams {
  strokes: readonly Stroke[];
  background: BackgroundPattern;
  theme: "light" | "dark";
  camera: CameraState;
  viewportWidth: number;
  viewportHeight: number;
  canvasHeight: number;
  dpr: number;
  highlightConverted: boolean;
}

export function renderStaticLayer(
  ctx: CanvasRenderingContext2D,
  params: StaticLayerRenderParams,
): number {
  const {
    strokes,
    background,
    theme,
    camera,
    viewportWidth,
    viewportHeight,
    canvasHeight,
    dpr,
    highlightConverted,
  } = params;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewportWidth, viewportHeight);
  ctx.translate(-camera.scrollLeft, -camera.scrollTop);
  ctx.scale(camera.zoom, camera.zoom);

  drawBackgroundPattern(
    ctx,
    background,
    theme,
    camera,
    viewportWidth,
    viewportHeight,
    canvasHeight,
  );

  const viewportBbox = computeViewportBbox(
    camera,
    viewportWidth,
    viewportHeight,
    32,
  );

  let renderedCount = 0;
  for (const stroke of strokes) {
    if (!bboxesIntersect(stroke.bbox, viewportBbox)) {
      continue;
    }
    const outline = getCachedCompletedOutline(stroke);
    if (outline.length === 0) {
      continue;
    }
    ctx.globalAlpha = computeStrokeAlpha(
      stroke.tool,
      stroke.converted,
      highlightConverted,
    );
    ctx.fillStyle = resolveStrokeCanvasColor(stroke.colorRole, theme);
    drawOutlineToContext(ctx, outline);
    renderedCount += 1;
  }

  ctx.restore();
  return renderedCount;
}

export interface ActiveLayerRenderParams {
  activeStroke: ActiveStrokeDraft | null;
  activePointerType: "pen" | "mouse" | null;
  activeLassoPoints: readonly Point2D[];
  selectionBbox: BBox | null;
  theme: "light" | "dark";
  camera: CameraState;
  viewportWidth: number;
  viewportHeight: number;
  dpr: number;
}

export function renderActiveLayer(
  ctx: CanvasRenderingContext2D,
  params: ActiveLayerRenderParams,
): void {
  const {
    activeStroke,
    activePointerType,
    activeLassoPoints,
    selectionBbox,
    theme,
    camera,
    viewportWidth,
    viewportHeight,
    dpr,
  } = params;

  const safeZoom = camera.zoom > 0 ? camera.zoom : 1;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewportWidth, viewportHeight);
  ctx.translate(-camera.scrollLeft, -camera.scrollTop);
  ctx.scale(camera.zoom, camera.zoom);

  if (activeStroke && activeStroke.points.length > 0) {
    const simulatePressure =
      activeStroke.tool === "pen" && activePointerType === "mouse";
    const outline = getPerfectFreehandOutline(
      activeStroke.points,
      activeStroke.tool,
      activeStroke.baseWidth,
      false,
      simulatePressure,
    );
    if (outline.length > 0) {
      ctx.globalAlpha =
        activeStroke.tool === "highlighter" ? HIGHLIGHTER_OPACITY : 1;
      ctx.fillStyle = resolveStrokeCanvasColor(activeStroke.colorRole, theme);
      drawOutlineToContext(ctx, outline);
    }
  }

  const accentStroke = theme === "dark" ? "#60a5fa" : "#2563eb";
  const accentFill =
    theme === "dark" ? "rgba(96, 165, 250, 0.12)" : "rgba(37, 99, 235, 0.08)";

  if (activeLassoPoints.length >= 2) {
    ctx.save();
    ctx.strokeStyle = accentStroke;
    ctx.fillStyle = accentFill;
    ctx.lineWidth = 1.75 / safeZoom;
    ctx.setLineDash?.([6 / safeZoom, 4 / safeZoom]);
    ctx.beginPath();
    ctx.moveTo(activeLassoPoints[0].x, activeLassoPoints[0].y);
    for (let i = 1; i < activeLassoPoints.length; i += 1) {
      ctx.lineTo(activeLassoPoints[i].x, activeLassoPoints[i].y);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (selectionBbox) {
    const pad = 8 / safeZoom;
    const x = selectionBbox[0] - pad;
    const y = selectionBbox[1] - pad;
    const w = selectionBbox[2] - selectionBbox[0] + pad * 2;
    const h = selectionBbox[3] - selectionBbox[1] + pad * 2;

    ctx.save();
    ctx.strokeStyle = accentStroke;
    ctx.fillStyle = accentFill;
    ctx.lineWidth = 1.5 / safeZoom;
    ctx.setLineDash?.([6 / safeZoom, 4 / safeZoom]);
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
  }

  ctx.restore();
}
