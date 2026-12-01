import { describe, expect, it } from "vitest";
import type { Stroke } from "../../../shared/types";
import {
  CANVAS_GROWTH_INCREMENT,
  INITIAL_CANVAS_HEIGHT,
  bboxesIntersect,
  computeNextCanvasHeight,
  computeSelectionBBox,
  computeStrokeBbox,
  computeTwoTouchMetrics,
  computeViewportBbox,
  computeZoomAroundPoint,
  findStrokesInLasso,
  hitTestStrokeEraser,
  isPointInPolygon,
  logicalToScreen,
  pointToSegmentDistance,
  screenToLogical,
} from "../geometry";

function makeStroke(
  id: string,
  points: Array<{ x: number; y: number }>,
  baseWidth = 2.5,
): Stroke {
  const fullPts = points.map((p, i) => ({
    x: p.x,
    y: p.y,
    pressure: 0.5,
    t: i * 16,
  }));
  return {
    id,
    tool: "pen",
    colorRole: "neutral",
    baseWidth,
    points: fullPts,
    bbox: computeStrokeBbox(fullPts),
    converted: false,
  };
}

describe("canvas geometry", () => {
  it("converts screen <-> logical coordinates accurately", () => {
    const camera = { scrollLeft: 120, scrollTop: 300, zoom: 2.0 };
    const logical = screenToLogical(200, 100, camera);
    expect(logical).toEqual({ x: 160, y: 200 });
    expect(logicalToScreen(logical.x, logical.y, camera)).toEqual({
      x: 200,
      y: 100,
    });
  });

  it("computes stroke bbox and performs viewport AABB culling", () => {
    expect(computeStrokeBbox([])).toEqual([0, 0, 0, 0]);
    const bbox = computeStrokeBbox([
      { x: 10, y: 50 },
      { x: 40, y: 20 },
      { x: 25, y: 80 },
    ]);
    expect(bbox).toEqual([10, 20, 40, 80]);

    const vp = computeViewportBbox(
      { scrollLeft: 0, scrollTop: 500, zoom: 1 },
      800,
      600,
      20,
    );
    expect(bboxesIntersect([100, 600, 200, 700], vp)).toBe(true);
    expect(bboxesIntersect([100, 100, 200, 200], vp)).toBe(false);
    expect(bboxesIntersect([100, 480, 200, 490], vp)).toBe(true); // within 20px margin
  });

  it("expands canvasHeight by +1200 when stroke ends within 400px of bottom", () => {
    expect(computeNextCanvasHeight([0, 100, 50, 1199], INITIAL_CANVAS_HEIGHT)).toBe(
      1600,
    );
    expect(computeNextCanvasHeight([0, 100, 50, 1200], INITIAL_CANVAS_HEIGHT)).toBe(
      1600 + CANVAS_GROWTH_INCREMENT,
    );
    expect(computeNextCanvasHeight([0, 100, 50, 3000], INITIAL_CANVAS_HEIGHT)).toBe(
      4000,
    );
  });

  it("clamps zoom to [0.5, 3.0] while keeping focal logical point invariant", () => {
    const camera = { scrollLeft: 50, scrollTop: 100, zoom: 1.0 };
    const focalX = 300;
    const focalY = 200;
    const before = screenToLogical(focalX, focalY, camera);

    const zoomedIn = computeZoomAroundPoint(camera, focalX, focalY, 2.0);
    expect(zoomedIn.zoom).toBe(2.0);
    const after = screenToLogical(focalX, focalY, zoomedIn);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);

    expect(computeZoomAroundPoint(camera, focalX, focalY, 10).zoom).toBe(3.0);
    expect(computeZoomAroundPoint(camera, focalX, focalY, 0.1).zoom).toBe(0.5);
  });

  it("computes two-touch centroid and distance", () => {
    const m = computeTwoTouchMetrics({ x: 100, y: 100 }, { x: 106, y: 108 });
    expect(m.cx).toBe(103);
    expect(m.cy).toBe(104);
    expect(m.distance).toBe(10);
  });

  it("performs fast stroke eraser hit-testing across segments and single dots", () => {
    const s1 = makeStroke("s1", [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ]);
    const s2 = makeStroke("s2", [
      { x: 400, y: 400 },
      { x: 500, y: 400 },
    ]);
    const dot = makeStroke("dot", [{ x: 250, y: 250 }], 4);

    expect(pointToSegmentDistance(150, 105, 100, 100, 200, 100)).toBe(5);
    expect(
      hitTestStrokeEraser([s1, s2, dot], { x: 150, y: 80 }, { x: 150, y: 120 }),
    ).toEqual(["s1"]);
    expect(
      hitTestStrokeEraser([s1, s2, dot], { x: 253, y: 253 }, { x: 253, y: 253 }),
    ).toEqual(["dot"]);
    expect(
      hitTestStrokeEraser([s1, s2, dot], { x: 10, y: 10 }, { x: 20, y: 20 }),
    ).toEqual([]);
  });

  it("tests Ray Casting point-in-polygon including concave shapes and crossing segments", () => {
    // Concave U-shaped polygon
    const uShape = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 70, y: 100 },
      { x: 70, y: 30 },
      { x: 30, y: 30 },
      { x: 30, y: 100 },
      { x: 0, y: 100 },
    ];
    expect(isPointInPolygon(15, 60, uShape)).toBe(true);
    expect(isPointInPolygon(85, 60, uShape)).toBe(true);
    expect(isPointInPolygon(50, 60, uShape)).toBe(false); // inside the U notch!
    expect(isPointInPolygon(50, 15, uShape)).toBe(true);

    const insideStroke = makeStroke("in", [
      { x: 10, y: 50 },
      { x: 20, y: 80 },
    ]);
    const notchStroke = makeStroke("notch", [
      { x: 45, y: 60 },
      { x: 55, y: 80 },
    ]);
    const crossingStroke = makeStroke("cross", [
      { x: -20, y: 15 },
      { x: 120, y: 15 },
    ]);

    const found = findStrokesInLasso(
      [insideStroke, notchStroke, crossingStroke],
      uShape,
    );
    expect(found.map((s) => s.id)).toEqual(["in", "cross"]);
    expect(computeSelectionBBox(found)).toEqual([-20, 15, 120, 80]);
    expect(computeSelectionBBox([])).toBeNull();
  });
});
