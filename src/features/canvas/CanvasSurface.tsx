import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  BackgroundPattern,
  PenColorRole,
  Stroke,
  ToolKind,
  Viewport,
} from "../../shared/types";
import type { BBox, CameraState, Point2D } from "./geometry";
import {
  createInitialPointerMachineState,
  extractCoalescedSamples,
  handlePointerCancel,
  handlePointerDown,
  handlePointerMove,
  handlePointerUp,
  handleWheel,
  isEditableEventTarget,
  resetTransientPointerState,
  type PointerContextConfig,
  type PointerMachineState,
  type RawPointerSample,
} from "./pointerStateMachine";
import { renderActiveLayer, renderStaticLayer } from "./strokeRenderer";

export interface CanvasSurfaceProps {
  noteRelPath: string;
  strokes: Stroke[];
  background: BackgroundPattern;
  canvasHeight: number;
  viewport: Viewport;
  resetCameraNonce?: number;
  theme: "light" | "dark";
  activeTool: ToolKind;
  colorRole: PenColorRole;
  penWidth: number;
  allowMouseDrawing: boolean;
  highlightConverted: boolean;
  selectionBbox: BBox | null;
  onCommitStroke: (stroke: Stroke, nextCanvasHeight: number) => void;
  onEraseStrokes: (erasedIds: string[], isGestureStart: boolean) => void;
  onLassoComplete: (polygon: Point2D[]) => void;
  onViewportChange: (viewport: Viewport, camera: CameraState) => void;
  onContainerSizeChange?: (size: { width: number; height: number }) => void;
  onInteractionStart?: () => void;
}

function createStrokeId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function CanvasSurface({
  noteRelPath,
  strokes,
  background,
  canvasHeight,
  viewport,
  resetCameraNonce = 0,
  theme,
  activeTool,
  colorRole,
  penWidth,
  allowMouseDrawing,
  highlightConverted,
  selectionBbox,
  onCommitStroke,
  onEraseStrokes,
  onLassoComplete,
  onViewportChange,
  onContainerSizeChange,
  onInteractionStart,
}: CanvasSurfaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [containerSize, setContainerSize] = useState<{
    width: number;
    height: number;
  }>({ width: 0, height: 0 });
  const containerSizeRef = useRef(containerSize);
  containerSizeRef.current = containerSize;

  const machineRef = useRef<PointerMachineState>(
    createInitialPointerMachineState({
      scrollLeft: 0,
      scrollTop: viewport.scrollTop,
      zoom: viewport.zoom,
    }),
  );
  const lastNoteRef = useRef<string>(noteRelPath);
  const lastEmittedViewportRef = useRef<Viewport>(viewport);
  const lastResetCameraNonceRef = useRef<number>(resetCameraNonce);
  const spacePressedRef = useRef(false);
  const [isPanningUi, setIsPanningUi] = useState(false);
  const eraseSnapshotPushedRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);
  const drawActiveRef = useRef<() => void>(() => {});

  const getDpr = useCallback((): number => {
    if (
      typeof window !== "undefined" &&
      Number.isFinite(window.devicePixelRatio) &&
      window.devicePixelRatio > 0
    ) {
      return window.devicePixelRatio;
    }
    return 1;
  }, []);

  const drawStatic = useCallback(() => {
    const canvas = staticCanvasRef.current;
    const size = containerSizeRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    renderStaticLayer(ctx, {
      strokes,
      background,
      theme,
      camera: machineRef.current.camera,
      viewportWidth: size.width,
      viewportHeight: size.height,
      canvasHeight,
      dpr: getDpr(),
      highlightConverted,
    });
  }, [strokes, background, theme, canvasHeight, highlightConverted, getDpr]);

  const drawActive = useCallback(() => {
    const canvas = activeCanvasRef.current;
    const size = containerSizeRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) {
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    renderActiveLayer(ctx, {
      activeStroke: machineRef.current.activeStroke,
      activePointerType: machineRef.current.activePointerType,
      activeLassoPoints: machineRef.current.activeLassoPoints,
      selectionBbox,
      theme,
      camera: machineRef.current.camera,
      viewportWidth: size.width,
      viewportHeight: size.height,
      dpr: getDpr(),
    });
  }, [selectionBbox, theme, getDpr]);
  drawActiveRef.current = drawActive;

  const scheduleActiveRedraw = useCallback(() => {
    if (typeof requestAnimationFrame !== "function") {
      drawActive();
      return;
    }
    if (rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      drawActive();
    });
  }, [drawActive]);

  const syncCanvasBackingStore = useCallback(
    (width: number, height: number) => {
      if (width <= 0 || height <= 0) {
        return;
      }
      const dpr = getDpr();
      const pixelW = Math.round(width * dpr);
      const pixelH = Math.round(height * dpr);

      const staticCanvas = staticCanvasRef.current;
      const activeCanvas = activeCanvasRef.current;
      if (staticCanvas) {
        if (staticCanvas.width !== pixelW) staticCanvas.width = pixelW;
        if (staticCanvas.height !== pixelH) staticCanvas.height = pixelH;
      }
      if (activeCanvas) {
        if (activeCanvas.width !== pixelW) activeCanvas.width = pixelW;
        if (activeCanvas.height !== pixelH) activeCanvas.height = pixelH;
      }
    },
    [getDpr],
  );

  // Sync camera when switching notes or when viewport prop is externally updated (e.g. zoom reset)
  useEffect(() => {
    const noteChanged = lastNoteRef.current !== noteRelPath;
    if (noteChanged) {
      lastNoteRef.current = noteRelPath;
      lastResetCameraNonceRef.current = resetCameraNonce;
      machineRef.current = createInitialPointerMachineState({
        scrollLeft: 0,
        scrollTop: viewport.scrollTop,
        zoom: viewport.zoom,
      });
      lastEmittedViewportRef.current = viewport;
      onViewportChange(viewport, machineRef.current.camera);
      drawStatic();
      drawActive();
      return;
    }

    const resetRequested =
      resetCameraNonce !== lastResetCameraNonceRef.current;
    if (resetRequested) {
      lastResetCameraNonceRef.current = resetCameraNonce;
    }

    const prevEmitted = lastEmittedViewportRef.current;
    if (
      resetRequested ||
      viewport.zoom !== prevEmitted.zoom ||
      viewport.scrollTop !== prevEmitted.scrollTop
    ) {
      machineRef.current = {
        ...machineRef.current,
        camera: {
          ...machineRef.current.camera,
          scrollLeft: resetRequested ? 0 : machineRef.current.camera.scrollLeft,
          scrollTop: viewport.scrollTop,
          zoom: viewport.zoom,
        },
      };
      lastEmittedViewportRef.current = viewport;
      drawStatic();
      drawActive();
    }
  }, [
    noteRelPath,
    viewport,
    resetCameraNonce,
    onViewportChange,
    drawStatic,
    drawActive,
  ]);

  // Redraw static & active layers whenever props or containerSize update
  useEffect(() => {
    if (containerSize.width > 0 && containerSize.height > 0) {
      syncCanvasBackingStore(containerSize.width, containerSize.height);
      drawStatic();
      drawActive();
    }
  }, [containerSize, syncCanvasBackingStore, drawStatic, drawActive]);

  // Guarded ResizeObserver (ignores 0x0 hidden state in SplitViewShell "editor" mode)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const applySize = (w: number, h: number) => {
      if (w <= 0 || h <= 0) {
        return;
      }
      const rounded = { width: Math.round(w), height: Math.round(h) };
      setContainerSize((prev) => {
        if (prev.width === rounded.width && prev.height === rounded.height) {
          return prev;
        }
        return rounded;
      });
      onContainerSizeChange?.(rounded);
    };

    const rect = el.getBoundingClientRect();
    applySize(rect.width, rect.height);

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        applySize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [onContainerSizeChange]);

  // Cleanup RAF on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, []);

  // Spacebar tracking for Space + Drag pan (ignoring CodeMirror & form inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (
        isEditableEventTarget(e.target) ||
        isEditableEventTarget(document.activeElement)
      ) {
        return;
      }
      spacePressedRef.current = true;
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      spacePressedRef.current = false;
    };

    const onBlur = () => {
      spacePressedRef.current = false;
      const machine = machineRef.current;
      if (
        machine.phase !== "idle" ||
        Object.keys(machine.touchPointers).length > 0
      ) {
        machineRef.current = resetTransientPointerState(machine);
        setIsPanningUi(false);
        eraseSnapshotPushedRef.current = false;
        drawActiveRef.current();
      }
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        onBlur();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const getContextConfig = useCallback((): PointerContextConfig => {
    const size = containerSizeRef.current;
    return {
      activeTool,
      colorRole,
      penWidth,
      allowMouseDrawing,
      spacePressed: spacePressedRef.current,
      viewportWidth: size.width,
      viewportHeight: size.height,
      canvasHeight,
    };
  }, [activeTool, colorRole, penWidth, allowMouseDrawing, canvasHeight]);

  const emitCameraIfChanged = useCallback(
    (camera: CameraState) => {
      const nextViewport: Viewport = {
        scrollTop: Number(camera.scrollTop.toFixed(2)),
        zoom: Number(camera.zoom.toFixed(4)),
      };
      lastEmittedViewportRef.current = nextViewport;
      onViewportChange(nextViewport, camera);
      drawStatic();
      drawActive();
    },
    [onViewportChange, drawStatic, drawActive],
  );

  // Non-passive wheel listener for smooth scroll & Ctrl+Wheel zoom
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const focalX = e.clientX - rect.left;
      const focalY = e.clientY - rect.top;
      const res = handleWheel(
        machineRef.current,
        e.deltaX,
        e.deltaY,
        e.ctrlKey || e.metaKey,
        focalX,
        focalY,
        getContextConfig(),
      );
      machineRef.current = res.state;
      if (res.cameraChanged) {
        emitCameraIfChanged(res.state.camera);
      }
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
    };
  }, [getContextConfig, emitCameraIfChanged]);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      if (e.pointerType !== "touch") {
        onInteractionStart?.();
      }

      const prevPhase = machineRef.current.phase;
      if (prevPhase === "idle") {
        eraseSnapshotPushedRef.current = false;
      }

      const sample = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        pressure: e.pressure,
        button: e.button,
        buttons: e.buttons,
        timeStamp: e.timeStamp,
      };

      const res = handlePointerDown(
        machineRef.current,
        sample,
        getContextConfig(),
        strokes,
        createStrokeId,
      );
      machineRef.current = res.state;

      if (res.state.phase === "panning") {
        setIsPanningUi(true);
      }

      if (res.state.phase !== "idle" && e.pointerType !== "touch") {
        el.setPointerCapture?.(e.pointerId);
      }

      if (res.eraseIds && res.eraseIds.length > 0) {
        const isFirst = !eraseSnapshotPushedRef.current;
        eraseSnapshotPushedRef.current = true;
        onEraseStrokes(res.eraseIds, isFirst);
      }

      if (res.state.phase === "drawing") {
        drawActive();
      }
    },
    [
      getContextConfig,
      strokes,
      onEraseStrokes,
      onInteractionStart,
      drawActive,
    ],
  );

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();

      const samples = extractCoalescedSamples(e.nativeEvent, rect);
      const res = handlePointerMove(
        machineRef.current,
        samples,
        getContextConfig(),
        strokes,
      );
      machineRef.current = res.state;

      if (res.cameraChanged) {
        emitCameraIfChanged(res.state.camera);
        return;
      }

      if (res.eraseIds && res.eraseIds.length > 0) {
        const isFirst = !eraseSnapshotPushedRef.current;
        eraseSnapshotPushedRef.current = true;
        onEraseStrokes(res.eraseIds, isFirst);
      }

      if (res.state.phase === "drawing") {
        scheduleActiveRedraw();
      }
    },
    [
      getContextConfig,
      strokes,
      emitCameraIfChanged,
      onEraseStrokes,
      scheduleActiveRedraw,
    ],
  );

  const processPointerFinish = useCallback(
    (sample: RawPointerSample, cancelled: boolean) => {
      const el = containerRef.current;
      if (el?.hasPointerCapture?.(sample.pointerId)) {
        el.releasePointerCapture?.(sample.pointerId);
      }

      if (cancelled) {
        const res = handlePointerCancel(machineRef.current, {
          pointerId: sample.pointerId,
          pointerType: sample.pointerType,
        });
        machineRef.current = res.state;
        setIsPanningUi(res.state.phase === "panning");
        if (res.state.phase === "idle") {
          eraseSnapshotPushedRef.current = false;
        }
        drawActive();
        return;
      }

      const res = handlePointerUp(
        machineRef.current,
        sample,
        getContextConfig(),
      );
      machineRef.current = res.state;
      setIsPanningUi(res.state.phase === "panning");

      if (res.state.phase === "idle") {
        eraseSnapshotPushedRef.current = false;
      }

      if (res.committedStroke) {
        onCommitStroke(
          res.committedStroke,
          res.nextCanvasHeight ?? canvasHeight,
        );
      } else if (res.completedLassoPolygon) {
        onLassoComplete(res.completedLassoPolygon);
      }

      drawActive();
    },
    [
      getContextConfig,
      canvasHeight,
      onCommitStroke,
      onLassoComplete,
      drawActive,
    ],
  );

  // Window-level capture fallback so pointers lifting outside canvas-viewport (touch, or uncaptured pointers)
  // never leak into touchPointers or lock machineRef.current.phase in "touch_gesture".
  useEffect(() => {
    const onWindowPointerEnd = (e: PointerEvent, cancelled: boolean) => {
      const el = containerRef.current;
      const targetNode = e.target instanceof Node ? e.target : null;
      if (el && targetNode && el.contains(targetNode)) {
        return;
      }

      const machine = machineRef.current;
      const isTrackedTouch =
        e.pointerType === "touch" && e.pointerId in machine.touchPointers;
      const isTrackedActive =
        e.pointerType !== "touch" &&
        machine.phase !== "idle" &&
        machine.activePointerId === e.pointerId;

      if (!isTrackedTouch && !isTrackedActive) {
        return;
      }

      const rect = el?.getBoundingClientRect() ?? { left: 0, top: 0 };
      processPointerFinish(
        {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          pressure: e.pressure,
          button: e.button,
          buttons: e.buttons,
          timeStamp: e.timeStamp,
        },
        cancelled,
      );
    };

    const onWindowPointerUp = (e: PointerEvent) => onWindowPointerEnd(e, false);
    const onWindowPointerCancel = (e: PointerEvent) =>
      onWindowPointerEnd(e, true);

    window.addEventListener("pointerup", onWindowPointerUp, true);
    window.addEventListener("pointercancel", onWindowPointerCancel, true);
    return () => {
      window.removeEventListener("pointerup", onWindowPointerUp, true);
      window.removeEventListener("pointercancel", onWindowPointerCancel, true);
    };
  }, [processPointerFinish]);

  const finishPointer = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      processPointerFinish(
        {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
          pressure: e.pressure,
          button: e.button,
          buttons: e.buttons,
          timeStamp: e.timeStamp,
        },
        cancelled,
      );
    },
    [processPointerFinish],
  );

  const onLostPointerCapture = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const machine = machineRef.current;
      const isTrackedTouch =
        e.pointerType === "touch" && e.pointerId in machine.touchPointers;
      const isTrackedActive =
        e.pointerType !== "touch" &&
        machine.phase !== "idle" &&
        machine.activePointerId === e.pointerId;

      if (!isTrackedTouch && !isTrackedActive) {
        return;
      }

      const res = handlePointerCancel(machine, {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
      });
      machineRef.current = res.state;
      setIsPanningUi(res.state.phase === "panning");
      if (res.state.phase === "idle") {
        eraseSnapshotPushedRef.current = false;
      }
      drawActive();
    },
    [drawActive],
  );

  return (
    <div
      ref={containerRef}
      className="canvas-viewport touch-surface-none"
      data-testid="canvas-viewport"
      data-tool={activeTool}
      data-panning={isPanningUi ? "true" : "false"}
      tabIndex={0}
      aria-label="Área de desenho manuscrito"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onLostPointerCapture={onLostPointerCapture}
    >
      <canvas
        ref={staticCanvasRef}
        className="canvas-layer"
        data-testid="static-strokes-canvas"
      />
      <canvas
        ref={activeCanvasRef}
        className="canvas-layer canvas-layer-active"
        data-testid="active-stroke-canvas"
      />
    </div>
  );
}
