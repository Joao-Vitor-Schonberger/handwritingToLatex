import { describe, expect, it } from "vitest";
import type { Stroke } from "../../../shared/types";
import {
  MAX_HISTORY_STEPS,
  canRedo,
  canUndo,
  clearNoteHistory,
  createEmptyHistoryState,
  pushSnapshot,
  redo,
  undo,
  type CanvasSnapshot,
} from "../undoHistory";

function snap(ids: string[], canvasHeight = 1600): CanvasSnapshot {
  const strokes: Stroke[] = ids.map((id) => ({
    id,
    tool: "pen",
    colorRole: "neutral",
    baseWidth: 2.5,
    points: [{ x: 10, y: 20, pressure: 0.5, t: 0 }],
    bbox: [10, 20, 10, 20],
    converted: false,
  }));
  return { strokes, canvasHeight };
}

describe("undoHistory per-note stack", () => {
  it("tracks undo/redo independently per noteRelPath", () => {
    let history = createEmptyHistoryState();
    history = pushSnapshot(history, "NotaA.md", snap([]));
    history = pushSnapshot(history, "NotaA.md", snap(["a1"]));
    history = pushSnapshot(history, "NotaB.md", snap([]));

    expect(canUndo(history, "NotaA.md")).toBe(true);
    expect(canUndo(history, "NotaB.md")).toBe(true);
    expect(canUndo(history, "NotaC.md")).toBe(false);

    const undoA1 = undo(history, "NotaA.md", snap(["a1", "a2"]));
    history = undoA1.state;
    expect(undoA1.snapshot?.strokes.map((s) => s.id)).toEqual(["a1"]);
    expect(canRedo(history, "NotaA.md")).toBe(true);
    expect(canRedo(history, "NotaB.md")).toBe(false);

    const redoA = redo(history, "NotaA.md", snap(["a1"]));
    history = redoA.state;
    expect(redoA.snapshot?.strokes.map((s) => s.id)).toEqual(["a1", "a2"]);
  });

  it("clears redo stack when a new snapshot is pushed after undo", () => {
    let history = createEmptyHistoryState();
    history = pushSnapshot(history, "Nota.md", snap([]));
    const undone = undo(history, "Nota.md", snap(["s1"]));
    history = undone.state;
    expect(canRedo(history, "Nota.md")).toBe(true);

    history = pushSnapshot(history, "Nota.md", snap(["s2"]));
    expect(canRedo(history, "Nota.md")).toBe(false);
  });

  it("clones snapshots defensively and caps history at MAX_HISTORY_STEPS", () => {
    let history = createEmptyHistoryState();
    const mutable = snap(["x1"]);
    history = pushSnapshot(history, "Nota.md", mutable);
    mutable.strokes[0].converted = true;

    const restored = undo(history, "Nota.md", snap(["x1", "x2"]));
    expect(restored.snapshot?.strokes[0].converted).toBe(false);

    let capped = createEmptyHistoryState();
    for (let i = 0; i < MAX_HISTORY_STEPS + 15; i += 1) {
      capped = pushSnapshot(capped, "Cap.md", snap([`s-${i}`]));
    }
    expect(capped["Cap.md"].undoStack.length).toBe(MAX_HISTORY_STEPS);

    const cleared = clearNoteHistory(capped, "Cap.md");
    expect(canUndo(cleared, "Cap.md")).toBe(false);
  });
});
