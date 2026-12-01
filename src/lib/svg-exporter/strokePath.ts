import { getStroke, type StrokeOptions } from "perfect-freehand";
import type { StrokePoint, StrokeTool } from "../../shared/types";

export type OutlineVertex = [number, number];

export function normalizeStrokePressure(
  rawPressure: number | undefined,
  simulatePressure: boolean,
): number {
  if (simulatePressure) {
    return rawPressure !== undefined &&
      Number.isFinite(rawPressure) &&
      rawPressure > 0
      ? Math.min(1, rawPressure)
      : 0.5;
  }
  if (
    rawPressure === undefined ||
    !Number.isFinite(rawPressure) ||
    rawPressure <= 0
  ) {
    return 0.5;
  }
  return Math.min(1, rawPressure);
}

export function getPerfectFreehandOptions(
  tool: StrokeTool,
  baseWidth: number,
  isComplete: boolean,
  simulatePressure: boolean,
): StrokeOptions {
  if (tool === "highlighter") {
    return {
      size: baseWidth,
      thinning: 0,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: false,
      start: { cap: true, taper: 0 },
      end: { cap: true, taper: 0 },
      last: isComplete,
    };
  }

  return {
    size: baseWidth,
    thinning: 0.5,
    smoothing: 0.5,
    streamline: 0.5,
    simulatePressure,
    start: { cap: true, taper: 0 },
    end: { cap: true, taper: 0 },
    last: isComplete,
  };
}

export function getPerfectFreehandOutline(
  points: readonly StrokePoint[],
  tool: StrokeTool,
  baseWidth: number,
  isComplete: boolean,
  simulatePressure: boolean,
): OutlineVertex[] {
  if (points.length === 0 || !Number.isFinite(baseWidth) || baseWidth <= 0) {
    return [];
  }

  const inputPoints = points.map((p) => ({
    x: p.x,
    y: p.y,
    pressure: normalizeStrokePressure(p.pressure, simulatePressure),
  }));

  const rawOutline = getStroke(
    inputPoints,
    getPerfectFreehandOptions(tool, baseWidth, isComplete, simulatePressure),
  );

  return rawOutline.map(([x, y]) => [x, y]);
}

function formatSvgNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

export function outlineToSvgPathData(
  outline: readonly OutlineVertex[],
  closed = true,
): string {
  if (outline.length === 0) {
    return "";
  }

  if (outline.length < 4) {
    const [firstX, firstY] = outline[0];
    const parts: string[] = [
      `M ${formatSvgNumber(firstX)} ${formatSvgNumber(firstY)}`,
    ];
    for (let i = 1; i < outline.length; i += 1) {
      parts.push(
        `L ${formatSvgNumber(outline[i][0])} ${formatSvgNumber(outline[i][1])}`,
      );
    }
    if (closed) {
      parts.push("Z");
    }
    return parts.join(" ");
  }

  const parts: string[] = [
    `M ${formatSvgNumber(outline[0][0])} ${formatSvgNumber(outline[0][1])}`,
  ];

  const count = outline.length;
  const limit = closed ? count : count - 1;

  for (let i = 0; i < limit; i += 1) {
    const curr = outline[i];
    const next = outline[(i + 1) % count];
    const midX = (curr[0] + next[0]) / 2;
    const midY = (curr[1] + next[1]) / 2;
    parts.push(
      `Q ${formatSvgNumber(curr[0])} ${formatSvgNumber(curr[1])} ${formatSvgNumber(midX)} ${formatSvgNumber(midY)}`,
    );
  }

  if (!closed) {
    const last = outline[count - 1];
    parts.push(`L ${formatSvgNumber(last[0])} ${formatSvgNumber(last[1])}`);
  } else {
    parts.push("Z");
  }

  return parts.join(" ");
}
