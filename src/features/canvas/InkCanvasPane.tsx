import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PEN_WIDTH_PRESETS,
  strokesToAdaptiveSvg,
} from "../../lib/svg-exporter";
import {
  cancelTranscription as cancelTranscriptionIpc,
  saveSidecar as saveSidecarIpc,
  saveSvgAsset as saveSvgAssetIpc,
  transcribeStrokes as transcribeStrokesIpc,
} from "../../shared/ipc";
import type {
  BackgroundPattern,
  ConversionKind,
  ConversionRequest,
  ConversionResponse,
  NoteSidecar,
  PenColorRole,
  Stroke,
  ToolKind,
  Viewport,
} from "../../shared/types";
import { CanvasSurface } from "./CanvasSurface";
import { CanvasToolbar } from "./CanvasToolbar";
import {
  LassoFloatingMenu,
  type PendingInvalidLatex,
} from "./LassoFloatingMenu";
import { validateLatexWithKatex } from "../editor/latexValidation";
import {
  computeSelectionBBox,
  findStrokesInLasso,
  type CameraState,
  type Point2D,
} from "./geometry";
import {
  canRedo as canRedoHistory,
  canUndo as canUndoHistory,
  createEmptyHistoryState,
  pushSnapshot,
  redo as redoHistory,
  undo as undoHistory,
  type UndoHistoryState,
} from "./undoHistory";
import "./canvas.css";

export const SIDECAR_SAVE_DEBOUNCE_MS = 800;

export interface InkCanvasHandle {
  flushPendingSave: () => Promise<void>;
}

export interface InkCanvasPaneProps {
  /** Active note sidecar loaded via loadNote(); null when no note is open */
  sidecar: NoteSidecar | null;
  /** Current theme ("light" | "dark") from ThemeContext */
  theme: "light" | "dark";
  /** Dev toggle from SplitViewShell top bar */
  allowMouseDrawing: boolean;
  /** Whether already-converted strokes render at 0.45 opacity */
  highlightConverted?: boolean;
  onHighlightConvertedChange?: (next: boolean) => void;
  /** Called immediately on local stroke/viewport/height/background mutations */
  onSidecarChange?: (nextSidecar: NoteSidecar) => void;
  /** Called after 800ms debounce (and flushed on note switch/unmount); defaults to saveSidecar IPC */
  onSaveSidecar?: (sidecar: NoteSidecar) => Promise<void>;
  /** Called when user triggers Texto / $Inline$ / $$Bloco$$; defaults to transcribeStrokes IPC */
  onTranscribeSelection?: (
    request: ConversionRequest,
  ) => Promise<ConversionResponse>;
  /** Called when user triggers SVG; defaults to saveSvgAsset IPC */
  onExportSvgAsset?: (noteRelPath: string, svgContent: string) => Promise<string>;
  /** Delivers formatted Markdown/LaTeX or ![[assets/...svg]] to insert at editor cursor */
  onConvertedOutput?: (formattedMarkdown: string, kind: ConversionKind) => void;
  /** Optional error surface */
  onError?: (message: string) => void;
}

export const InkCanvasPane = forwardRef<InkCanvasHandle, InkCanvasPaneProps>(
  function InkCanvasPane(
    {
      sidecar,
      theme,
      allowMouseDrawing,
      highlightConverted: controlledHighlightConverted,
      onHighlightConvertedChange,
      onSidecarChange,
      onSaveSidecar,
      onTranscribeSelection,
      onExportSvgAsset,
      onConvertedOutput,
      onError,
    },
    ref,
  ) {
    const [localSidecar, setLocalSidecar] = useState<NoteSidecar | null>(sidecar);
    const localSidecarRef = useRef<NoteSidecar | null>(sidecar);
    const lastEmittedSidecarRef = useRef<NoteSidecar | null>(null);

    const [activeTool, setActiveTool] = useState<ToolKind>("pen");
    const [colorRole, setColorRole] = useState<PenColorRole>("neutral");
    const [penWidth, setPenWidth] = useState<number>(PEN_WIDTH_PRESETS[1]);
    const [internalHighlight, setInternalHighlight] = useState(true);
    const highlightConverted =
      controlledHighlightConverted !== undefined
        ? controlledHighlightConverted
        : internalHighlight;

    const [historyState, setHistoryState] = useState<UndoHistoryState>(
      createEmptyHistoryState,
    );
    const historyStateRef = useRef<UndoHistoryState>(historyState);
    const [resetCameraNonce, setResetCameraNonce] = useState(0);
    const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);
    const [isConverting, setIsConverting] = useState(false);
    const [elapsedSeconds, setElapsedSeconds] = useState(0);
    const [lassoFeedback, setLassoFeedback] = useState<string | null>(null);
    const [pendingInvalidLatex, setPendingInvalidLatex] =
      useState<PendingInvalidLatex | null>(null);
    const requestIdRef = useRef(0);
    const conversionTimerRef = useRef<ReturnType<typeof setInterval> | null>(
      null,
    );
    const [containerSize, setContainerSize] = useState({
      width: 800,
      height: 600,
    });
    const [camera, setCamera] = useState<CameraState>(() => ({
      scrollLeft: 0,
      scrollTop: sidecar?.viewport.scrollTop ?? 0,
      zoom: sidecar?.viewport.zoom ?? 1.0,
    }));

    const dirtySidecarRef = useRef<NoteSidecar | null>(null);
    const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const saveSidecarFnRef = useRef(onSaveSidecar);
    saveSidecarFnRef.current = onSaveSidecar;
    const mountedRef = useRef(true);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    const persistSidecarNow = useCallback(async (target: NoteSidecar) => {
      const saver =
        saveSidecarFnRef.current ??
        ((sc: NoteSidecar) => saveSidecarIpc(sc.noteRelPath, sc));
      await saver(target);
    }, []);

    const flushPendingSave = useCallback(async () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      const pending = dirtySidecarRef.current;
      if (!pending) {
        return;
      }
      dirtySidecarRef.current = null;
      try {
        await persistSidecarNow(pending);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Erro ao salvar traços do canvas.";
        onError?.(msg);
      }
    }, [persistSidecarNow, onError]);

    useImperativeHandle(
      ref,
      () => ({
        flushPendingSave,
      }),
      [flushPendingSave],
    );

    const scheduleDebouncedSave = useCallback(
      (next: NoteSidecar) => {
        dirtySidecarRef.current = next;
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current);
        }
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          const pending = dirtySidecarRef.current;
          if (!pending) return;
          dirtySidecarRef.current = null;
          void persistSidecarNow(pending).catch((err) => {
            const msg =
              err instanceof Error
                ? err.message
                : "Erro ao salvar traços do canvas.";
            onError?.(msg);
          });
        }, SIDECAR_SAVE_DEBOUNCE_MS);
      },
      [persistSidecarNow, onError],
    );

    const stopConversionTimer = useCallback(() => {
      if (conversionTimerRef.current !== null) {
        clearInterval(conversionTimerRef.current);
        conversionTimerRef.current = null;
      }
      setElapsedSeconds(0);
    }, []);

    const startConversionTimer = useCallback(() => {
      stopConversionTimer();
      const startedAt = Date.now();
      conversionTimerRef.current = setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
      }, 500);
    }, [stopConversionTimer]);

    // Clean up conversion timer on unmount
    useEffect(() => {
      return () => {
        if (conversionTimerRef.current !== null) {
          clearInterval(conversionTimerRef.current);
          conversionTimerRef.current = null;
        }
      };
    }, []);

    // Sync incoming sidecar prop and flush pending saves when switching notes
    const prevPropRelPathRef = useRef<string | null>(sidecar?.noteRelPath ?? null);
    useEffect(() => {
      const nextRelPath = sidecar?.noteRelPath ?? null;
      const prevRelPath = prevPropRelPathRef.current;

      if (prevRelPath !== nextRelPath) {
        prevPropRelPathRef.current = nextRelPath;
        requestIdRef.current += 1;
        stopConversionTimer();
        void flushPendingSave();
        setSelectedStrokeIds([]);
        setLassoFeedback(null);
        setPendingInvalidLatex(null);
        setIsConverting(false);
        localSidecarRef.current = sidecar;
        setLocalSidecar(sidecar);
        setCamera({
          scrollLeft: 0,
          scrollTop: sidecar?.viewport.scrollTop ?? 0,
          zoom: sidecar?.viewport.zoom ?? 1.0,
        });
        return;
      }

      if (sidecar !== lastEmittedSidecarRef.current) {
        localSidecarRef.current = sidecar;
        setLocalSidecar(sidecar);
      }
    }, [sidecar, flushPendingSave, stopConversionTimer]);

    // Flush pending save on unmount
    useEffect(() => {
      return () => {
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        const pending = dirtySidecarRef.current;
        if (pending) {
          dirtySidecarRef.current = null;
          void persistSidecarNow(pending).catch(() => {
            // Unmounting; avoid unhandled rejection
          });
        }
      };
    }, [persistSidecarNow]);

    const applySidecarUpdate = useCallback(
      (
        updater: (prev: NoteSidecar) => NoteSidecar,
        options: { scheduleSave?: boolean } = { scheduleSave: true },
      ) => {
        const current = localSidecarRef.current;
        if (!current) return;
        const next: NoteSidecar = {
          ...updater(current),
          updatedAt: new Date().toISOString(),
        };
        localSidecarRef.current = next;
        lastEmittedSidecarRef.current = next;
        setLocalSidecar(next);
        onSidecarChange?.(next);
        if (options.scheduleSave !== false) {
          scheduleDebouncedSave(next);
        }
      },
      [onSidecarChange, scheduleDebouncedSave],
    );

    const handleHighlightToggle = useCallback(
      (next: boolean) => {
        if (controlledHighlightConverted === undefined) {
          setInternalHighlight(next);
        }
        onHighlightConvertedChange?.(next);
      },
      [controlledHighlightConverted, onHighlightConvertedChange],
    );

    const handleCommitStroke = useCallback(
      (stroke: Stroke, nextCanvasHeight: number) => {
        const current = localSidecarRef.current;
        if (!current) return;

        const nextHistory = pushSnapshot(
          historyStateRef.current,
          current.noteRelPath,
          {
            strokes: current.strokes,
            canvasHeight: current.canvasHeight,
          },
        );
        historyStateRef.current = nextHistory;
        setHistoryState(nextHistory);
        setSelectedStrokeIds([]);
        setLassoFeedback(null);

        applySidecarUpdate((prev) => ({
          ...prev,
          canvasHeight: nextCanvasHeight,
          strokes: [...prev.strokes, stroke],
        }));
      },
      [applySidecarUpdate],
    );

    const handleEraseStrokes = useCallback(
      (erasedIds: string[], isGestureStart: boolean) => {
        const current = localSidecarRef.current;
        if (!current || erasedIds.length === 0) return;

        const eraseSet = new Set(erasedIds);
        if (isGestureStart) {
          const nextHistory = pushSnapshot(
            historyStateRef.current,
            current.noteRelPath,
            {
              strokes: current.strokes,
              canvasHeight: current.canvasHeight,
            },
          );
          historyStateRef.current = nextHistory;
          setHistoryState(nextHistory);
        }

        setSelectedStrokeIds((prev) => prev.filter((id) => !eraseSet.has(id)));

        applySidecarUpdate((prev) => ({
          ...prev,
          strokes: prev.strokes.filter((s) => !eraseSet.has(s.id)),
        }));
      },
      [applySidecarUpdate],
    );

    const handleLassoComplete = useCallback((polygon: Point2D[]) => {
      const current = localSidecarRef.current;
      if (!current) return;
      const matched = findStrokesInLasso(current.strokes, polygon);
      setSelectedStrokeIds(matched.map((s) => s.id));
      setLassoFeedback(null);
    }, []);

    const handleViewportChange = useCallback(
      (nextViewport: Viewport, nextCamera: CameraState) => {
        setCamera(nextCamera);
        const current = localSidecarRef.current;
        if (!current) return;
        if (
          current.viewport.scrollTop === nextViewport.scrollTop &&
          current.viewport.zoom === nextViewport.zoom
        ) {
          return;
        }
        applySidecarUpdate((prev) => ({
          ...prev,
          viewport: nextViewport,
        }));
      },
      [applySidecarUpdate],
    );

    const handleBackgroundChange = useCallback(
      (background: BackgroundPattern) => {
        applySidecarUpdate((prev) => ({
          ...prev,
          background,
        }));
      },
      [applySidecarUpdate],
    );

    const handleUndo = useCallback(() => {
      const current = localSidecarRef.current;
      if (!current) return;
      const res = undoHistory(historyStateRef.current, current.noteRelPath, {
        strokes: current.strokes,
        canvasHeight: current.canvasHeight,
      });
      if (!res.snapshot) {
        return;
      }
      const snap = res.snapshot;
      historyStateRef.current = res.state;
      setHistoryState(res.state);
      setSelectedStrokeIds([]);
      setLassoFeedback(null);
      applySidecarUpdate((prev) => ({
        ...prev,
        strokes: snap.strokes,
        canvasHeight: snap.canvasHeight,
      }));
    }, [applySidecarUpdate]);

    const handleRedo = useCallback(() => {
      const current = localSidecarRef.current;
      if (!current) return;
      const res = redoHistory(historyStateRef.current, current.noteRelPath, {
        strokes: current.strokes,
        canvasHeight: current.canvasHeight,
      });
      if (!res.snapshot) {
        return;
      }
      const snap = res.snapshot;
      historyStateRef.current = res.state;
      setHistoryState(res.state);
      setSelectedStrokeIds([]);
      setLassoFeedback(null);
      applySidecarUpdate((prev) => ({
        ...prev,
        strokes: snap.strokes,
        canvasHeight: snap.canvasHeight,
      }));
    }, [applySidecarUpdate]);

    const handleResetZoom = useCallback(() => {
      const current = localSidecarRef.current;
      if (!current) return;
      const nextViewport: Viewport = {
        scrollTop: current.viewport.scrollTop,
        zoom: 1.0,
      };
      setCamera((prev) => ({ ...prev, scrollLeft: 0, zoom: 1.0 }));
      setResetCameraNonce((n) => n + 1);
      applySidecarUpdate((prev) => ({
        ...prev,
        viewport: nextViewport,
      }));
    }, [applySidecarUpdate]);

    const selectedStrokes = useMemo(() => {
      if (!localSidecar || selectedStrokeIds.length === 0) {
        return [];
      }
      const idSet = new Set(selectedStrokeIds);
      return localSidecar.strokes.filter((s) => idSet.has(s.id));
    }, [localSidecar, selectedStrokeIds]);

    const selectionBbox = useMemo(
      () => computeSelectionBBox(selectedStrokes),
      [selectedStrokes],
    );

    const handleDeleteSelection = useCallback(() => {
      const current = localSidecarRef.current;
      if (!current || selectedStrokeIds.length === 0) return;

      const deleteSet = new Set(selectedStrokeIds);
      const nextHistory = pushSnapshot(
        historyStateRef.current,
        current.noteRelPath,
        {
          strokes: current.strokes,
          canvasHeight: current.canvasHeight,
        },
      );
      historyStateRef.current = nextHistory;
      setHistoryState(nextHistory);
      setSelectedStrokeIds([]);
      setLassoFeedback(null);

      applySidecarUpdate((prev) => ({
        ...prev,
        strokes: prev.strokes.filter((s) => !deleteSet.has(s.id)),
      }));
    }, [selectedStrokeIds, applySidecarUpdate]);

    const commitConvertedSelection = useCallback(
      (
        formattedMarkdown: string,
        kind: ConversionKind,
        idsToMark: Set<string>,
      ) => {
        onConvertedOutput?.(formattedMarkdown, kind);
        const latest = localSidecarRef.current;
        if (!latest) return;

        const nextHistory = pushSnapshot(
          historyStateRef.current,
          latest.noteRelPath,
          {
            strokes: latest.strokes,
            canvasHeight: latest.canvasHeight,
          },
        );
        historyStateRef.current = nextHistory;
        setHistoryState(nextHistory);
        applySidecarUpdate((prev) => ({
          ...prev,
          strokes: prev.strokes.map((s) =>
            idsToMark.has(s.id) ? { ...s, converted: true } : s,
          ),
        }));
        setPendingInvalidLatex(null);
        setSelectedStrokeIds([]);
      },
      [applySidecarUpdate, onConvertedOutput],
    );

    const handleConvertSelection = useCallback(
      async (kind: ConversionKind) => {
        const current = localSidecarRef.current;
        if (!current || selectedStrokes.length === 0) {
          return;
        }
        if (isConverting && kind !== "svg") {
          return;
        }

        const notePathAtStart = current.noteRelPath;
        const idsToMark = new Set(selectedStrokes.map((s) => s.id));
        const reqId = ++requestIdRef.current;

        if (kind !== "svg") {
          const ocrStrokes = selectedStrokes.filter((s) => s.tool === "pen");
          if (ocrStrokes.length === 0) {
            const msg =
              "Selecione traços de caneta para transcrição (marca-texto é ignorado pelo OCR).";
            setLassoFeedback(msg);
            onError?.(msg);
            return;
          }

          setIsConverting(true);
          setLassoFeedback(null);
          setPendingInvalidLatex(null);
          startConversionTimer();
          try {
            const transcribeFn = onTranscribeSelection ?? transcribeStrokesIpc;
            const response = await transcribeFn({
              noteRelPath: notePathAtStart,
              kind,
              strokes: ocrStrokes,
            });
            if (!mountedRef.current || requestIdRef.current !== reqId) return;
            if (localSidecarRef.current?.noteRelPath !== notePathAtStart) return;

            if (kind === "math_inline" || kind === "math_block") {
              const validation = validateLatexWithKatex(response.rawOutput);
              if (!validation.valid) {
                setPendingInvalidLatex({
                  kind,
                  rawOutput: response.rawOutput,
                  formattedMarkdown: response.formattedMarkdown,
                  error: validation.error,
                });
                return;
              }
            }

            commitConvertedSelection(
              response.formattedMarkdown,
              kind,
              idsToMark,
            );
          } catch (err) {
            if (!mountedRef.current || requestIdRef.current !== reqId) return;
            const msg =
              typeof err === "string" && err.trim().length > 0
                ? err
                : err instanceof Error
                  ? err.message
                  : "Falha ao converter traços selecionados.";
            setLassoFeedback(msg);
            onError?.(msg);
          } finally {
            if (mountedRef.current && requestIdRef.current === reqId) {
              stopConversionTimer();
              setIsConverting(false);
            }
          }
          return;
        }

        setIsConverting(true);
        setLassoFeedback(null);
        setPendingInvalidLatex(null);
        startConversionTimer();
        try {
          const svgContent = strokesToAdaptiveSvg(selectedStrokes);
          const exportFn = onExportSvgAsset ?? saveSvgAssetIpc;
          const markdownEmbed = await exportFn(notePathAtStart, svgContent);
          if (!mountedRef.current || requestIdRef.current !== reqId) return;
          if (localSidecarRef.current?.noteRelPath !== notePathAtStart) return;

          commitConvertedSelection(markdownEmbed, "svg", idsToMark);
        } catch (err) {
          if (!mountedRef.current || requestIdRef.current !== reqId) return;
          const msg =
            err instanceof Error ? err.message : "Falha ao exportar diagrama SVG.";
          setLassoFeedback(msg);
          onError?.(msg);
        } finally {
          if (mountedRef.current && requestIdRef.current === reqId) {
            stopConversionTimer();
            setIsConverting(false);
          }
        }
      },
      [
        selectedStrokes,
        isConverting,
        onTranscribeSelection,
        onExportSvgAsset,
        onError,
        commitConvertedSelection,
        startConversionTimer,
        stopConversionTimer,
      ],
    );

    const handleCancelConversion = useCallback(() => {
      requestIdRef.current += 1;
      stopConversionTimer();
      setIsConverting(false);
      setLassoFeedback("Conversão cancelada.");
      void cancelTranscriptionIpc();
    }, [stopConversionTimer]);

    const handleInsertPendingAnyway = useCallback(() => {
      if (!pendingInvalidLatex || selectedStrokes.length === 0) return;
      const idsToMark = new Set(selectedStrokes.map((s) => s.id));
      commitConvertedSelection(
        pendingInvalidLatex.formattedMarkdown,
        pendingInvalidLatex.kind,
        idsToMark,
      );
    }, [pendingInvalidLatex, selectedStrokes, commitConvertedSelection]);

    const handleRetryPending = useCallback(() => {
      if (!pendingInvalidLatex) return;
      const retryKind = pendingInvalidLatex.kind;
      setPendingInvalidLatex(null);
      void handleConvertSelection(retryKind);
    }, [pendingInvalidLatex, handleConvertSelection]);

    const handleFallbackSvg = useCallback(() => {
      setPendingInvalidLatex(null);
      void handleConvertSelection("svg");
    }, [handleConvertSelection]);

    const handleInteractionStart = useCallback(() => {
      if (selectedStrokeIds.length > 0 && !isConverting) {
        setSelectedStrokeIds([]);
        setLassoFeedback(null);
        setPendingInvalidLatex(null);
      }
    }, [selectedStrokeIds.length, isConverting]);

    if (!localSidecar) {
      return (
        <div
          className="ink-canvas-pane"
          data-testid="ink-canvas-empty"
        >
          <div className="canvas-empty-state">
            Abra ou crie uma nota para começar a escrever à mão.
          </div>
        </div>
      );
    }

    const canUndo = canUndoHistory(historyState, localSidecar.noteRelPath);
    const canRedo = canRedoHistory(historyState, localSidecar.noteRelPath);

    return (
      <div className="ink-canvas-pane" data-testid="ink-canvas-pane">
        <CanvasToolbar
          activeTool={activeTool}
          onToolChange={setActiveTool}
          colorRole={colorRole}
          onColorRoleChange={setColorRole}
          penWidth={penWidth}
          onPenWidthChange={setPenWidth}
          background={localSidecar.background}
          onBackgroundChange={handleBackgroundChange}
          highlightConverted={highlightConverted}
          onHighlightConvertedChange={handleHighlightToggle}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          zoom={camera.zoom}
          onResetZoom={handleResetZoom}
          theme={theme}
        />

        <div className="canvas-stage">
          <CanvasSurface
            noteRelPath={localSidecar.noteRelPath}
            strokes={localSidecar.strokes}
            background={localSidecar.background}
            canvasHeight={localSidecar.canvasHeight}
            viewport={localSidecar.viewport}
            resetCameraNonce={resetCameraNonce}
            theme={theme}
            activeTool={activeTool}
            colorRole={colorRole}
            penWidth={penWidth}
            allowMouseDrawing={allowMouseDrawing}
            highlightConverted={highlightConverted}
            selectionBbox={selectionBbox}
            onCommitStroke={handleCommitStroke}
            onEraseStrokes={handleEraseStrokes}
            onLassoComplete={handleLassoComplete}
            onViewportChange={handleViewportChange}
            onContainerSizeChange={setContainerSize}
            onInteractionStart={handleInteractionStart}
          />

          {selectionBbox && selectedStrokes.length > 0 && (
            <LassoFloatingMenu
              selectionBbox={selectionBbox}
              camera={camera}
              containerSize={containerSize}
              isConverting={isConverting}
              elapsedSeconds={elapsedSeconds}
              feedbackMessage={lassoFeedback}
              pendingInvalidLatex={pendingInvalidLatex}
              onConvert={handleConvertSelection}
              onDelete={handleDeleteSelection}
              onCancel={handleCancelConversion}
              onFallbackSvg={handleFallbackSvg}
              onInsertAnyway={handleInsertPendingAnyway}
              onRetry={handleRetryPending}
            />
          )}
        </div>
      </div>
    );
  },
);
