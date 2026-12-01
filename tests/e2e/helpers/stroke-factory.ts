import type {
  ConversionRequest,
  NoteSidecar,
  PenColorRole,
  Stroke,
  StrokePoint,
  TranscriptionKind,
} from "@/shared/types";

let strokeSeq = 0;

export function resetStrokeIdSeq(): void {
  strokeSeq = 0;
}

export function makePoint(
  x: number,
  y: number,
  pressure = 0.5,
  t = 0,
): StrokePoint {
  return { x, y, pressure, t };
}

export function computeBbox(
  points: readonly StrokePoint[],
): [number, number, number, number] {
  if (points.length === 0) {
    return [0, 0, 0, 0];
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return [minX, minY, maxX, maxY];
}

export function makeStroke(overrides: Partial<Stroke> = {}): Stroke {
  strokeSeq += 1;
  const points =
    overrides.points ?? [
      makePoint(20, 40, 0.45, 0),
      makePoint(60, 52, 0.6, 16),
      makePoint(110, 44, 0.5, 32),
    ];
  return {
    id: overrides.id ?? `stroke-${strokeSeq}`,
    tool: overrides.tool ?? "pen",
    colorRole: overrides.colorRole ?? "neutral",
    baseWidth: overrides.baseWidth ?? 2.5,
    points,
    bbox: overrides.bbox ?? computeBbox(points),
    converted: overrides.converted ?? false,
  };
}

export function makeSidecar(
  noteRelPath: string,
  overrides: Partial<NoteSidecar> = {},
): NoteSidecar {
  return {
    schemaVersion: 1,
    noteRelPath,
    canvasHeight: overrides.canvasHeight ?? 1600,
    background: overrides.background ?? "dots",
    viewport: overrides.viewport ?? {
      scrollTop: 0,
      zoom: 1.0,
    },
    strokes: overrides.strokes ?? [],
    updatedAt: overrides.updatedAt ?? "2026-11-29T00:00:00.000Z",
  };
}

export function makeMathExpressionStrokes(hint = "integral"): Stroke[] {
  const baseId = hint.replace(/[^a-z0-9_-]/gi, "-").toLowerCase() || "math";
  return [
    makeStroke({
      id: `${baseId}-sym-1`,
      colorRole: "neutral",
      points: [
        makePoint(80, 120, 0.5, 0),
        makePoint(76, 145, 0.65, 16),
        makePoint(72, 175, 0.6, 32),
      ],
    }),
    makeStroke({
      id: `${baseId}-sym-2`,
      colorRole: "neutral",
      points: [
        makePoint(98, 138, 0.55, 48),
        makePoint(124, 158, 0.65, 64),
        makePoint(148, 138, 0.55, 80),
      ],
    }),
    makeStroke({
      id: `${baseId}-sym-3`,
      colorRole: "blue",
      points: [
        makePoint(164, 146, 0.5, 96),
        makePoint(210, 146, 0.6, 112),
      ],
    }),
  ];
}

export function makeTextLineStrokes(hint = "nota"): Stroke[] {
  const baseId = hint.replace(/[^a-z0-9_-]/gi, "-").toLowerCase() || "text";
  return [
    makeStroke({
      id: `${baseId}-word-1`,
      colorRole: "neutral",
      points: [
        makePoint(40, 80, 0.5, 0),
        makePoint(95, 78, 0.6, 16),
        makePoint(140, 84, 0.55, 32),
      ],
    }),
    makeStroke({
      id: `${baseId}-word-2`,
      colorRole: "neutral",
      points: [
        makePoint(158, 82, 0.5, 48),
        makePoint(215, 79, 0.6, 64),
        makePoint(260, 82, 0.5, 80),
      ],
    }),
  ];
}

export function makeDiagramStrokes(
  colorRole: PenColorRole = "neutral",
): Stroke[] {
  return [
    makeStroke({
      id: "diag-axis-y",
      colorRole,
      points: [
        makePoint(100, 60, 0.6, 0),
        makePoint(100, 220, 0.6, 24),
      ],
    }),
    makeStroke({
      id: "diag-axis-x",
      colorRole,
      points: [
        makePoint(80, 200, 0.6, 40),
        makePoint(280, 200, 0.6, 64),
      ],
    }),
    makeStroke({
      id: "diag-curve",
      colorRole: colorRole === "neutral" ? "blue" : colorRole,
      points: [
        makePoint(110, 190, 0.55, 80),
        makePoint(165, 130, 0.7, 96),
        makePoint(245, 75, 0.6, 112),
      ],
    }),
  ];
}

export function makeNearBottomStroke(
  canvasHeight: number,
  offsetFromBottom = 150,
): Stroke {
  const y = Math.max(20, canvasHeight - offsetFromBottom);
  return makeStroke({
    id: `bottom-stroke-${canvasHeight}`,
    points: [
      makePoint(50, y, 0.5, 0),
      makePoint(140, y + 18, 0.6, 16),
      makePoint(220, y + 8, 0.55, 32),
    ],
  });
}

export function makeConversionRequest(
  noteRelPath: string,
  kind: TranscriptionKind,
  strokes?: Stroke[],
): ConversionRequest {
  return {
    noteRelPath,
    kind,
    strokes:
      strokes ??
      (kind === "text" ? makeTextLineStrokes() : makeMathExpressionStrokes()),
  };
}
