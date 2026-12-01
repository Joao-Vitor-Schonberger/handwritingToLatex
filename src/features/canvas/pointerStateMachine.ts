import { HIGHLIGHTER_BASE_WIDTH } from "../../lib/svg-exporter";
import type {
  PenColorRole,
  Stroke,
  StrokePoint,
  StrokeTool,
  ToolKind,
} from "../../shared/types";
import {
  clampZoom,
  computeNextCanvasHeight,
  computeStrokeBbox,
  computeTwoTouchMetrics,
  computeZoomAroundPoint,
  hitTestStrokeEraser,
  screenToLogical,
  type CameraState,
  type Point2D,
  type TwoTouchMetrics,
} from "./geometry";

export type MachinePhase =
  | "idle"
  | "drawing"
  | "erasing"
  | "panning"
  | "touch_gesture";

export interface RawPointerSample {
  pointerId: number;
  pointerType: string;
  x: number;
  y: number;
  pressure?: number;
  button?: number;
  buttons?: number;
  timeStamp?: number;
}

export interface ActiveStrokeDraft {
  id: string;
  tool: StrokeTool;
  colorRole: PenColorRole;
  baseWidth: number;
  points: StrokePoint[];
  startTime: number;
}

export interface PointerContextConfig {
  activeTool: ToolKind;
  colorRole: PenColorRole;
  penWidth: number;
  allowMouseDrawing: boolean;
  spacePressed: boolean;
  viewportWidth: number;
  viewportHeight: number;
  canvasHeight: number;
}

export interface PointerMachineState {
  phase: MachinePhase;
  activePointerId: number | null;
  activePointerType: "pen" | "mouse" | null;
  activeStroke: ActiveStrokeDraft | null;
  activeLassoPoints: Point2D[];
  isBarrelEraser: boolean;
  lastEraserLogical: Point2D | null;
  erasedStrokeIds: string[];
  lastPanScreen: Point2D | null;
  touchPointers: Record<number, Point2D>;
  lastTwoTouch: TwoTouchMetrics | null;
  camera: CameraState;
}

export interface PointerStepResult {
  state: PointerMachineState;
  committedStroke?: Stroke;
  nextCanvasHeight?: number;
  eraseIds?: string[];
  erasedAny?: boolean;
  completedLassoPolygon?: Point2D[];
  cameraChanged?: boolean;
}

export function createInitialPointerMachineState(
  initialCamera: CameraState = { scrollLeft: 0, scrollTop: 0, zoom: 1.0 },
): PointerMachineState {
  return {
    phase: "idle",
    activePointerId: null,
    activePointerType: null,
    activeStroke: null,
    activeLassoPoints: [],
    isBarrelEraser: false,
    lastEraserLogical: null,
    erasedStrokeIds: [],
    lastPanScreen: null,
    touchPointers: {},
    lastTwoTouch: null,
    camera: {
      scrollLeft: initialCamera.scrollLeft,
      scrollTop: initialCamera.scrollTop,
      zoom: clampZoom(initialCamera.zoom),
    },
  };
}

export function resetTransientPointerState(
  state: PointerMachineState,
): PointerMachineState {
  return {
    ...state,
    phase: "idle",
    activePointerId: null,
    activePointerType: null,
    activeStroke: null,
    activeLassoPoints: [],
    isBarrelEraser: false,
    lastEraserLogical: null,
    erasedStrokeIds: [],
    lastPanScreen: null,
    touchPointers: {},
    lastTwoTouch: null,
  };
}

export function normalizePressure(
  rawPressure: number | undefined,
  pointerType: string,
): number {
  if (pointerType === "mouse") {
    return 0.5;
  }
  if (
    rawPressure !== undefined &&
    Number.isFinite(rawPressure) &&
    rawPressure > 0
  ) {
    return Math.min(1, rawPressure);
  }
  return 0.5;
}

export function isBarrelEraserActive(
  button?: number,
  buttons?: number,
): boolean {
  return button === 5 || ((buttons ?? 0) & 32) !== 0;
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest('.cm-editor, input, textarea, select, [contenteditable="true"]'),
  );
}

export function extractCoalescedSamples(
  event: {
    pointerId: number;
    pointerType: string;
    clientX: number;
    clientY: number;
    pressure?: number;
    button?: number;
    buttons?: number;
    timeStamp?: number;
    getCoalescedEvents?: () => ArrayLike<{
      clientX: number;
      clientY: number;
      pressure?: number;
      button?: number;
      buttons?: number;
      timeStamp?: number;
    }>;
  },
  rect: { left: number; top: number },
): RawPointerSample[] {
  const coalesced =
    typeof event.getCoalescedEvents === "function"
      ? event.getCoalescedEvents()
      : null;

  if (coalesced && coalesced.length > 0) {
    const samples: RawPointerSample[] = [];
    for (let i = 0; i < coalesced.length; i += 1) {
      const ev = coalesced[i];
      samples.push({
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        x: ev.clientX - rect.left,
        y: ev.clientY - rect.top,
        pressure: ev.pressure ?? event.pressure,
        button: ev.button ?? event.button,
        buttons: ev.buttons ?? event.buttons,
        timeStamp: ev.timeStamp ?? event.timeStamp,
      });
    }
    return samples;
  }

  return [
    {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      pressure: event.pressure,
      button: event.button,
      buttons: event.buttons,
      timeStamp: event.timeStamp,
    },
  ];
}

export function clampCamera(
  camera: CameraState,
  canvasHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): CameraState {
  const zoom = clampZoom(camera.zoom);
  const safeVw = Math.max(0, viewportWidth);
  const safeVh = Math.max(0, viewportHeight);
  const maxScrollTop = Math.max(0, canvasHeight * zoom - safeVh);
  const minScrollLeft = -400;
  const maxScrollLeft = Math.max(400, 1400 * zoom - safeVw + 400);

  return {
    zoom,
    scrollTop: Math.min(maxScrollTop, Math.max(0, camera.scrollTop)),
    scrollLeft: Math.min(maxScrollLeft, Math.max(minScrollLeft, camera.scrollLeft)),
  };
}

function getTwoTouchPoints(
  touchPointers: Record<number, Point2D>,
): [Point2D, Point2D] | null {
  const keys = Object.keys(touchPointers);
  if (keys.length < 2) {
    return null;
  }
  const p1 = touchPointers[Number(keys[0])];
  const p2 = touchPointers[Number(keys[1])];
  if (!p1 || !p2) {
    return null;
  }
  return [p1, p2];
}

function startDrawingOrErasing(
  state: PointerMachineState,
  sample: RawPointerSample,
  pointerType: "pen" | "mouse",
  config: PointerContextConfig,
  strokes: readonly Stroke[],
  idFactory: () => string,
): PointerStepResult {
  const logicalPt = screenToLogical(sample.x, sample.y, state.camera);
  const barrel =
    pointerType === "pen" &&
    isBarrelEraserActive(sample.button, sample.buttons);

  if (barrel || config.activeTool === "eraser") {
    const hitIds = hitTestStrokeEraser(strokes, logicalPt, logicalPt);
    return {
      state: {
        ...state,
        phase: "erasing",
        activePointerId: sample.pointerId,
        activePointerType: pointerType,
        activeStroke: null,
        activeLassoPoints: [],
        isBarrelEraser: barrel,
        lastEraserLogical: logicalPt,
        erasedStrokeIds: hitIds,
      },
      eraseIds: hitIds.length > 0 ? hitIds : undefined,
    };
  }

  if (config.activeTool === "lasso") {
    return {
      state: {
        ...state,
        phase: "drawing",
        activePointerId: sample.pointerId,
        activePointerType: pointerType,
        activeStroke: null,
        activeLassoPoints: [logicalPt],
        isBarrelEraser: false,
      },
    };
  }

  const tool: StrokeTool =
    config.activeTool === "highlighter" ? "highlighter" : "pen";
  const baseWidth =
    tool === "highlighter" ? HIGHLIGHTER_BASE_WIDTH : config.penWidth;
  const startTime = sample.timeStamp ?? 0;

  return {
    state: {
      ...state,
      phase: "drawing",
      activePointerId: sample.pointerId,
      activePointerType: pointerType,
      activeStroke: {
        id: idFactory(),
        tool,
        colorRole: config.colorRole,
        baseWidth,
        points: [
          {
            x: logicalPt.x,
            y: logicalPt.y,
            pressure: normalizePressure(sample.pressure, pointerType),
            t: 0,
          },
        ],
        startTime,
      },
      activeLassoPoints: [],
      isBarrelEraser: false,
    },
  };
}

export function handlePointerDown(
  state: PointerMachineState,
  sample: RawPointerSample,
  config: PointerContextConfig,
  strokes: readonly Stroke[],
  idFactory: () => string,
): PointerStepResult {
  if (sample.pointerType === "touch") {
    const nextTouches: Record<number, Point2D> = {
      ...state.touchPointers,
      [sample.pointerId]: { x: sample.x, y: sample.y },
    };
    const pair = getTwoTouchPoints(nextTouches);
    // Strict palm rejection: 1 touch finger never draws, never pans, and never interrupts an active pen stroke.
    if (!pair || state.phase === "drawing" || state.phase === "erasing") {
      return {
        state: {
          ...state,
          touchPointers: nextTouches,
        },
      };
    }
    const metrics = computeTwoTouchMetrics(pair[0], pair[1]);
    return {
      state: {
        ...state,
        phase: "touch_gesture",
        touchPointers: nextTouches,
        lastTwoTouch: metrics,
      },
    };
  }

  if (state.phase !== "idle") {
    return { state };
  }

  if (sample.pointerType === "pen") {
    return startDrawingOrErasing(
      state,
      sample,
      "pen",
      config,
      strokes,
      idFactory,
    );
  }

  if (sample.pointerType === "mouse") {
    const buttons = sample.buttons ?? 0;
    const isMiddle = sample.button === 1 || (buttons & 4) !== 0;
    const isPrimary = sample.button === 0 || (buttons & 1) !== 0;

    if (isMiddle || (config.spacePressed && isPrimary)) {
      return {
        state: {
          ...state,
          phase: "panning",
          activePointerId: sample.pointerId,
          activePointerType: "mouse",
          lastPanScreen: { x: sample.x, y: sample.y },
        },
      };
    }

    if (config.allowMouseDrawing && isPrimary) {
      return startDrawingOrErasing(
        state,
        sample,
        "mouse",
        config,
        strokes,
        idFactory,
      );
    }

    return { state };
  }

  return { state };
}

export function handlePointerMove(
  state: PointerMachineState,
  samples: readonly RawPointerSample[],
  config: PointerContextConfig,
  strokes: readonly Stroke[],
): PointerStepResult {
  if (samples.length === 0) {
    return { state };
  }

  const primary = samples[samples.length - 1];

  if (primary.pointerType === "touch") {
    if (!(primary.pointerId in state.touchPointers)) {
      return { state };
    }
    const nextTouches: Record<number, Point2D> = {
      ...state.touchPointers,
      [primary.pointerId]: { x: primary.x, y: primary.y },
    };
    const pair = getTwoTouchPoints(nextTouches);
    if (state.phase !== "touch_gesture" || !pair) {
      return {
        state: {
          ...state,
          touchPointers: nextTouches,
        },
      };
    }

    const nextMetrics = computeTwoTouchMetrics(pair[0], pair[1]);
    if (!state.lastTwoTouch) {
      return {
        state: {
          ...state,
          touchPointers: nextTouches,
          lastTwoTouch: nextMetrics,
        },
      };
    }

    const deltaCx = nextMetrics.cx - state.lastTwoTouch.cx;
    const deltaCy = nextMetrics.cy - state.lastTwoTouch.cy;
    const scale =
      state.lastTwoTouch.distance > 1e-3 && nextMetrics.distance > 1e-3
        ? nextMetrics.distance / state.lastTwoTouch.distance
        : 1;

    const zoomed = computeZoomAroundPoint(
      state.camera,
      nextMetrics.cx,
      nextMetrics.cy,
      state.camera.zoom * scale,
      deltaCx,
      deltaCy,
    );
    const clamped = clampCamera(
      zoomed,
      config.canvasHeight,
      config.viewportWidth,
      config.viewportHeight,
    );

    return {
      state: {
        ...state,
        touchPointers: nextTouches,
        lastTwoTouch: nextMetrics,
        camera: clamped,
      },
      cameraChanged: true,
    };
  }

  if (primary.pointerId !== state.activePointerId) {
    return { state };
  }

  if (state.phase === "panning" && state.lastPanScreen) {
    const dx = primary.x - state.lastPanScreen.x;
    const dy = primary.y - state.lastPanScreen.y;
    const nextCamera = clampCamera(
      {
        ...state.camera,
        scrollLeft: state.camera.scrollLeft - dx,
        scrollTop: state.camera.scrollTop - dy,
      },
      config.canvasHeight,
      config.viewportWidth,
      config.viewportHeight,
    );
    return {
      state: {
        ...state,
        lastPanScreen: { x: primary.x, y: primary.y },
        camera: nextCamera,
      },
      cameraChanged: true,
    };
  }

  if (state.phase === "erasing") {
    let prevLogical = state.lastEraserLogical;
    const newEraseIds: string[] = [];
    const seen = new Set(state.erasedStrokeIds);

    for (const s of samples) {
      const currLogical = screenToLogical(s.x, s.y, state.camera);
      const from = prevLogical ?? currLogical;
      const hits = hitTestStrokeEraser(strokes, from, currLogical);
      for (const id of hits) {
        if (!seen.has(id)) {
          seen.add(id);
          newEraseIds.push(id);
        }
      }
      prevLogical = currLogical;
    }

    return {
      state: {
        ...state,
        lastEraserLogical: prevLogical,
        erasedStrokeIds:
          newEraseIds.length > 0
            ? [...state.erasedStrokeIds, ...newEraseIds]
            : state.erasedStrokeIds,
      },
      eraseIds: newEraseIds.length > 0 ? newEraseIds : undefined,
    };
  }

  if (state.phase === "drawing") {
    if (state.activeStroke) {
      const pointerType = state.activePointerType ?? "pen";
      const nextPoints = [...state.activeStroke.points];
      for (const s of samples) {
        const logicalPt = screenToLogical(s.x, s.y, state.camera);
        const lastPt = nextPoints[nextPoints.length - 1];
        if (lastPt && lastPt.x === logicalPt.x && lastPt.y === logicalPt.y) {
          continue;
        }
        nextPoints.push({
          x: logicalPt.x,
          y: logicalPt.y,
          pressure: normalizePressure(s.pressure, pointerType),
          t: Math.max(
            0,
            (s.timeStamp ?? state.activeStroke.startTime) -
              state.activeStroke.startTime,
          ),
        });
      }

      return {
        state: {
          ...state,
          activeStroke: {
            ...state.activeStroke,
            points: nextPoints,
          },
        },
      };
    }

    if (config.activeTool === "lasso") {
      const nextLasso = [...state.activeLassoPoints];
      for (const s of samples) {
        const logicalPt = screenToLogical(s.x, s.y, state.camera);
        const lastPt = nextLasso[nextLasso.length - 1];
        if (
          !lastPt ||
          Math.hypot(logicalPt.x - lastPt.x, logicalPt.y - lastPt.y) >= 2
        ) {
          nextLasso.push(logicalPt);
        }
      }
      return {
        state: {
          ...state,
          activeLassoPoints: nextLasso,
        },
      };
    }
  }

  return { state };
}

export function handlePointerUp(
  state: PointerMachineState,
  sample: RawPointerSample,
  config: PointerContextConfig,
): PointerStepResult {
  if (sample.pointerType === "touch") {
    const nextTouches = { ...state.touchPointers };
    delete nextTouches[sample.pointerId];
    const remaining = Object.keys(nextTouches).length;
    if (state.phase === "touch_gesture" && remaining < 2) {
      return {
        state: {
          ...state,
          phase: "idle",
          touchPointers: nextTouches,
          lastTwoTouch: null,
        },
      };
    }
    return {
      state: {
        ...state,
        touchPointers: nextTouches,
      },
    };
  }

  if (sample.pointerId !== state.activePointerId) {
    return { state };
  }

  if (state.phase === "drawing") {
    if (state.activeStroke) {
      const pointerType = state.activePointerType ?? "pen";
      const logicalPt = screenToLogical(sample.x, sample.y, state.camera);
      const pts = [...state.activeStroke.points];
      const lastPt = pts[pts.length - 1];
      if (!lastPt || lastPt.x !== logicalPt.x || lastPt.y !== logicalPt.y) {
        pts.push({
          x: logicalPt.x,
          y: logicalPt.y,
          pressure: normalizePressure(sample.pressure, pointerType),
          t: Math.max(
            0,
            (sample.timeStamp ?? state.activeStroke.startTime) -
              state.activeStroke.startTime,
          ),
        });
      }

      const bbox = computeStrokeBbox(pts);
      const nextCanvasHeight = computeNextCanvasHeight(bbox, config.canvasHeight);
      const committedStroke: Stroke = {
        id: state.activeStroke.id,
        tool: state.activeStroke.tool,
        colorRole: state.activeStroke.colorRole,
        baseWidth: state.activeStroke.baseWidth,
        points: pts,
        bbox,
        converted: false,
      };

      return {
        state: {
          ...state,
          phase: "idle",
          activePointerId: null,
          activePointerType: null,
          activeStroke: null,
          activeLassoPoints: [],
          isBarrelEraser: false,
        },
        committedStroke,
        nextCanvasHeight,
      };
    }

    const logicalPt = screenToLogical(sample.x, sample.y, state.camera);
    const polygon = [...state.activeLassoPoints];
    const lastLassoPt = polygon[polygon.length - 1];
    if (
      !lastLassoPt ||
      Math.hypot(logicalPt.x - lastLassoPt.x, logicalPt.y - lastLassoPt.y) >= 2
    ) {
      polygon.push(logicalPt);
    }
    return {
      state: {
        ...state,
        phase: "idle",
        activePointerId: null,
        activePointerType: null,
        activeStroke: null,
        activeLassoPoints: [],
        isBarrelEraser: false,
      },
      completedLassoPolygon: polygon.length >= 3 ? polygon : undefined,
    };
  }

  if (state.phase === "erasing") {
    const erasedAny = state.erasedStrokeIds.length > 0;
    return {
      state: {
        ...state,
        phase: "idle",
        activePointerId: null,
        activePointerType: null,
        isBarrelEraser: false,
        lastEraserLogical: null,
        erasedStrokeIds: [],
      },
      erasedAny,
    };
  }

  if (state.phase === "panning") {
    return {
      state: {
        ...state,
        phase: "idle",
        activePointerId: null,
        activePointerType: null,
        lastPanScreen: null,
      },
    };
  }

  return { state };
}

export function handlePointerCancel(
  state: PointerMachineState,
  sample: Pick<RawPointerSample, "pointerId" | "pointerType">,
): PointerStepResult {
  if (sample.pointerType === "touch") {
    const nextTouches = { ...state.touchPointers };
    delete nextTouches[sample.pointerId];
    if (state.phase === "touch_gesture" && Object.keys(nextTouches).length < 2) {
      return {
        state: {
          ...state,
          phase: "idle",
          touchPointers: nextTouches,
          lastTwoTouch: null,
        },
      };
    }
    return {
      state: {
        ...state,
        touchPointers: nextTouches,
      },
    };
  }

  if (sample.pointerId !== state.activePointerId) {
    return { state };
  }

  return {
    state: {
      ...state,
      phase: "idle",
      activePointerId: null,
      activePointerType: null,
      activeStroke: null,
      activeLassoPoints: [],
      isBarrelEraser: false,
      lastEraserLogical: null,
      erasedStrokeIds: [],
      lastPanScreen: null,
    },
  };
}

export function handleWheel(
  state: PointerMachineState,
  deltaX: number,
  deltaY: number,
  ctrlOrMeta: boolean,
  focalScreenX: number,
  focalScreenY: number,
  config: Pick<
    PointerContextConfig,
    "canvasHeight" | "viewportWidth" | "viewportHeight"
  >,
): PointerStepResult {
  if (ctrlOrMeta) {
    const factor = Math.exp(-deltaY * 0.0015);
    const zoomed = computeZoomAroundPoint(
      state.camera,
      focalScreenX,
      focalScreenY,
      state.camera.zoom * factor,
    );
    return {
      state: {
        ...state,
        camera: clampCamera(
          zoomed,
          config.canvasHeight,
          config.viewportWidth,
          config.viewportHeight,
        ),
      },
      cameraChanged: true,
    };
  }

  const nextCamera = clampCamera(
    {
      ...state.camera,
      scrollLeft: state.camera.scrollLeft + deltaX,
      scrollTop: state.camera.scrollTop + deltaY,
    },
    config.canvasHeight,
    config.viewportWidth,
    config.viewportHeight,
  );

  return {
    state: {
      ...state,
      camera: nextCamera,
    },
    cameraChanged: true,
  };
}
