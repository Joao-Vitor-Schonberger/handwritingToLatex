export {
  CanvasSurface,
  type CanvasSurfaceProps,
} from "./CanvasSurface";
export {
  CanvasToolbar,
  type CanvasToolbarProps,
} from "./CanvasToolbar";
export {
  DEFAULT_MENU_SIZE,
  computeFloatingMenuPosition,
  type FloatingMenuPosition,
  type Size2D,
} from "./floatingMenuPosition";
export {
  CANVAS_GROWTH_INCREMENT,
  CANVAS_GROWTH_THRESHOLD,
  INITIAL_CANVAS_HEIGHT,
  MAX_ZOOM,
  MIN_ZOOM,
  bboxesIntersect,
  clampZoom,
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
  segmentIntersectsPolygon,
  segmentsIntersect,
  type BBox,
  type CameraState,
  type Point2D,
  type TwoTouchMetrics,
} from "./geometry";
export {
  InkCanvasPane,
  SIDECAR_SAVE_DEBOUNCE_MS,
  type InkCanvasHandle,
  type InkCanvasPaneProps,
} from "./InkCanvasPane";
export {
  LassoFloatingMenu,
  type LassoFloatingMenuProps,
} from "./LassoFloatingMenu";
export {
  clampCamera,
  createInitialPointerMachineState,
  extractCoalescedSamples,
  handlePointerCancel,
  handlePointerDown,
  handlePointerMove,
  handlePointerUp,
  handleWheel,
  isBarrelEraserActive,
  isEditableEventTarget,
  normalizePressure,
  resetTransientPointerState,
  type ActiveStrokeDraft,
  type MachinePhase,
  type PointerContextConfig,
  type PointerMachineState,
  type PointerStepResult,
  type RawPointerSample,
} from "./pointerStateMachine";
export {
  computeStrokeAlpha,
  drawBackgroundPattern,
  drawOutlineToContext,
  renderActiveLayer,
  renderStaticLayer,
  type ActiveLayerRenderParams,
  type StaticLayerRenderParams,
} from "./strokeRenderer";
export {
  MAX_HISTORY_STEPS,
  canRedo,
  canUndo,
  clearNoteHistory,
  cloneSnapshot,
  createEmptyHistoryState,
  pushSnapshot,
  redo,
  undo,
  type CanvasSnapshot,
  type NoteHistoryStack,
  type UndoHistoryState,
} from "./undoHistory";
