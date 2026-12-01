import type { Stroke } from "../../shared/types";

export const MAX_HISTORY_STEPS = 100;

export interface CanvasSnapshot {
  strokes: Stroke[];
  canvasHeight: number;
}

export interface NoteHistoryStack {
  undoStack: CanvasSnapshot[];
  redoStack: CanvasSnapshot[];
}

export type UndoHistoryState = Record<string, NoteHistoryStack>;

export function cloneSnapshot(snapshot: CanvasSnapshot): CanvasSnapshot {
  return {
    canvasHeight: snapshot.canvasHeight,
    strokes: snapshot.strokes.map((s) => ({
      ...s,
      bbox: [...s.bbox] as [number, number, number, number],
      points: s.points.map((p) => ({ ...p })),
    })),
  };
}

export function createEmptyHistoryState(): UndoHistoryState {
  return {};
}

function getStack(state: UndoHistoryState, noteRelPath: string): NoteHistoryStack {
  return state[noteRelPath] ?? { undoStack: [], redoStack: [] };
}

export function canUndo(state: UndoHistoryState, noteRelPath: string): boolean {
  return getStack(state, noteRelPath).undoStack.length > 0;
}

export function canRedo(state: UndoHistoryState, noteRelPath: string): boolean {
  return getStack(state, noteRelPath).redoStack.length > 0;
}

export function pushSnapshot(
  state: UndoHistoryState,
  noteRelPath: string,
  snapshot: CanvasSnapshot,
): UndoHistoryState {
  const stack = getStack(state, noteRelPath);
  const nextUndo = [...stack.undoStack, cloneSnapshot(snapshot)];
  if (nextUndo.length > MAX_HISTORY_STEPS) {
    nextUndo.splice(0, nextUndo.length - MAX_HISTORY_STEPS);
  }
  return {
    ...state,
    [noteRelPath]: {
      undoStack: nextUndo,
      redoStack: [],
    },
  };
}

export function undo(
  state: UndoHistoryState,
  noteRelPath: string,
  currentSnapshot: CanvasSnapshot,
): { state: UndoHistoryState; snapshot: CanvasSnapshot | null } {
  const stack = getStack(state, noteRelPath);
  if (stack.undoStack.length === 0) {
    return { state, snapshot: null };
  }
  const previous = stack.undoStack[stack.undoStack.length - 1];
  const nextUndo = stack.undoStack.slice(0, -1);
  const nextRedo = [...stack.redoStack, cloneSnapshot(currentSnapshot)];
  if (nextRedo.length > MAX_HISTORY_STEPS) {
    nextRedo.splice(0, nextRedo.length - MAX_HISTORY_STEPS);
  }

  return {
    state: {
      ...state,
      [noteRelPath]: {
        undoStack: nextUndo,
        redoStack: nextRedo,
      },
    },
    snapshot: cloneSnapshot(previous),
  };
}

export function redo(
  state: UndoHistoryState,
  noteRelPath: string,
  currentSnapshot: CanvasSnapshot,
): { state: UndoHistoryState; snapshot: CanvasSnapshot | null } {
  const stack = getStack(state, noteRelPath);
  if (stack.redoStack.length === 0) {
    return { state, snapshot: null };
  }
  const next = stack.redoStack[stack.redoStack.length - 1];
  const nextRedo = stack.redoStack.slice(0, -1);
  const nextUndo = [...stack.undoStack, cloneSnapshot(currentSnapshot)];
  if (nextUndo.length > MAX_HISTORY_STEPS) {
    nextUndo.splice(0, nextUndo.length - MAX_HISTORY_STEPS);
  }

  return {
    state: {
      ...state,
      [noteRelPath]: {
        undoStack: nextUndo,
        redoStack: nextRedo,
      },
    },
    snapshot: cloneSnapshot(next),
  };
}

export function clearNoteHistory(
  state: UndoHistoryState,
  noteRelPath: string,
): UndoHistoryState {
  if (!(noteRelPath in state)) {
    return state;
  }
  const next = { ...state };
  delete next[noteRelPath];
  return next;
}
