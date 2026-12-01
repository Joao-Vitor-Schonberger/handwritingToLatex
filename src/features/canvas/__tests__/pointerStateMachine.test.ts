import { describe, expect, it } from "vitest";
import type { Stroke } from "../../../shared/types";
import {
  createInitialPointerMachineState,
  extractCoalescedSamples,
  handlePointerDown,
  handlePointerMove,
  handlePointerUp,
  handleWheel,
  isBarrelEraserActive,
  isEditableEventTarget,
  normalizePressure,
  resetTransientPointerState,
  type PointerContextConfig,
} from "../pointerStateMachine";

function makeConfig(
  overrides: Partial<PointerContextConfig> = {},
): PointerContextConfig {
  return {
    activeTool: "pen",
    colorRole: "neutral",
    penWidth: 2.5,
    allowMouseDrawing: false,
    spacePressed: false,
    viewportWidth: 800,
    viewportHeight: 600,
    canvasHeight: 1600,
    ...overrides,
  };
}

let seq = 0;
const nextId = () => {
  seq += 1;
  return `stroke-${seq}`;
};

describe("pointerStateMachine", () => {
  it("strictly rejects 1-finger touch (zero strokes, zero pan, zero zoom)", () => {
    let state = createInitialPointerMachineState();
    const cfg = makeConfig({ allowMouseDrawing: true });

    const down = handlePointerDown(
      state,
      { pointerId: 10, pointerType: "touch", x: 100, y: 120 },
      cfg,
      [],
      nextId,
    );
    state = down.state;
    expect(state.phase).toBe("idle");
    expect(state.activeStroke).toBeNull();

    const move = handlePointerMove(
      state,
      [{ pointerId: 10, pointerType: "touch", x: 180, y: 200 }],
      cfg,
      [],
    );
    state = move.state;
    expect(state.phase).toBe("idle");
    expect(move.cameraChanged).toBeUndefined();
    expect(state.camera).toEqual({ scrollLeft: 0, scrollTop: 0, zoom: 1.0 });

    const up = handlePointerUp(
      state,
      { pointerId: 10, pointerType: "touch", x: 180, y: 200 },
      cfg,
    );
    expect(up.committedStroke).toBeUndefined();
    expect(up.state.phase).toBe("idle");
  });

  it("does not interrupt an active pen stroke if a palm touch lands mid-stroke", () => {
    let state = createInitialPointerMachineState();
    const cfg = makeConfig();

    state = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "pen", x: 50, y: 60, pressure: 0.4, timeStamp: 10 },
      cfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("drawing");

    // Palm rests on screen with 1 or even 2 touch pointers
    state = handlePointerDown(
      state,
      { pointerId: 99, pointerType: "touch", x: 300, y: 300 },
      cfg,
      [],
      nextId,
    ).state;
    state = handlePointerDown(
      state,
      { pointerId: 100, pointerType: "touch", x: 340, y: 320 },
      cfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("drawing");

    state = handlePointerMove(
      state,
      [{ pointerId: 1, pointerType: "pen", x: 120, y: 90, pressure: 0.8, timeStamp: 26 }],
      cfg,
      [],
    ).state;

    const up = handlePointerUp(
      state,
      { pointerId: 1, pointerType: "pen", x: 150, y: 110, pressure: 0.6, timeStamp: 40 },
      cfg,
    );
    expect(up.committedStroke).toBeDefined();
    expect(up.committedStroke?.points.length).toBe(3);
  });

  it("performs 2-finger centroid pan and pinch-zoom clamped to [0.5, 3.0]", () => {
    let state = createInitialPointerMachineState({
      scrollLeft: 0,
      scrollTop: 200,
      zoom: 1.0,
    });
    const cfg = makeConfig();

    state = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "touch", x: 200, y: 200 },
      cfg,
      [],
      nextId,
    ).state;
    state = handlePointerDown(
      state,
      { pointerId: 2, pointerType: "touch", x: 300, y: 200 },
      cfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("touch_gesture");

    // Pinch out 2x while shifting centroid (+20, -30) across two touch pointer moves
    const move1 = handlePointerMove(
      state,
      [{ pointerId: 1, pointerType: "touch", x: 170, y: 170 }],
      cfg,
      [],
    );
    const moveRes = handlePointerMove(
      move1.state,
      [{ pointerId: 2, pointerType: "touch", x: 370, y: 170 }],
      cfg,
      [],
    );
    state = moveRes.state;
    expect(moveRes.cameraChanged).toBe(true);
    expect(state.camera.zoom).toBeCloseTo(2.0, 2);

    // Extreme pinch-in clamps at 0.5
    state = handlePointerMove(
      state,
      [{ pointerId: 1, pointerType: "touch", x: 269, y: 170 }],
      cfg,
      [],
    ).state;
    state = handlePointerMove(
      state,
      [{ pointerId: 2, pointerType: "touch", x: 271, y: 170 }],
      cfg,
      [],
    ).state;
    expect(state.camera.zoom).toBe(0.5);

    // Lift one finger -> exits touch_gesture
    state = handlePointerUp(
      state,
      { pointerId: 1, pointerType: "touch", x: 269, y: 170 },
      cfg,
    ).state;
    expect(state.phase).toBe("idle");
  });

  it("extracts coalesced pen events, normalizes pressure, and auto-expands canvasHeight", () => {
    const samples = extractCoalescedSamples(
      {
        pointerId: 1,
        pointerType: "pen",
        clientX: 100,
        clientY: 1300,
        pressure: 0,
        timeStamp: 100,
        getCoalescedEvents: () => [
          { clientX: 110, clientY: 1310, pressure: 0.25, timeStamp: 104 },
          { clientX: 120, clientY: 1320, pressure: 0.75, timeStamp: 108 },
        ],
      },
      { left: 10, top: 20 },
    );
    expect(samples.length).toBe(2);
    expect(samples[0].x).toBe(100);
    expect(samples[0].y).toBe(1290);
    expect(normalizePressure(0, "pen")).toBe(0.5);
    expect(normalizePressure(1.4, "pen")).toBe(1);
    expect(normalizePressure(0.8, "mouse")).toBe(0.5);

    let state = createInitialPointerMachineState();
    const cfg = makeConfig({ canvasHeight: 1600 });
    state = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "pen", x: 100, y: 1250, pressure: 0.6, timeStamp: 100 },
      cfg,
      [],
      nextId,
    ).state;
    state = handlePointerMove(state, samples, cfg, []).state;
    const up = handlePointerUp(
      state,
      { pointerId: 1, pointerType: "pen", x: 130, y: 1350, pressure: 0.7, timeStamp: 112 },
      cfg,
    );
    expect(up.committedStroke?.points.length).toBe(4);
    expect(up.nextCanvasHeight).toBe(2800);
  });

  it("activates temporary barrel/rear eraser for button=5, buttons=32, and buttons=33", () => {
    expect(isBarrelEraserActive(5, 0)).toBe(true);
    expect(isBarrelEraserActive(0, 32)).toBe(true);
    expect(isBarrelEraserActive(0, 33)).toBe(true);
    expect(isBarrelEraserActive(0, 1)).toBe(false);

    const existingStroke: Stroke = {
      id: "target-1",
      tool: "pen",
      colorRole: "neutral",
      baseWidth: 2.5,
      points: [
        { x: 100, y: 100, pressure: 0.5, t: 0 },
        { x: 200, y: 100, pressure: 0.5, t: 10 },
      ],
      bbox: [100, 100, 200, 100],
      converted: false,
    };

    const cfg = makeConfig({ activeTool: "pen" });
    let state = createInitialPointerMachineState();
    const down = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "pen", x: 150, y: 100, button: 5, buttons: 32 },
      cfg,
      [existingStroke],
      nextId,
    );
    state = down.state;
    expect(state.phase).toBe("erasing");
    expect(down.eraseIds).toEqual(["target-1"]);

    const up = handlePointerUp(
      state,
      { pointerId: 1, pointerType: "pen", x: 150, y: 100, button: 5, buttons: 0 },
      cfg,
    );
    expect(up.erasedAny).toBe(true);
    expect(up.state.phase).toBe("idle");
  });

  it("gates mouse drawing behind allowMouseDrawing while keeping wheel/middle/Space+drag pan active", () => {
    let state = createInitialPointerMachineState();
    const lockedCfg = makeConfig({ allowMouseDrawing: false });

    // Left-click blocked when allowMouseDrawing=false
    const blockedDown = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "mouse", x: 50, y: 50, button: 0, buttons: 1 },
      lockedCfg,
      [],
      nextId,
    );
    expect(blockedDown.state.phase).toBe("idle");

    // Middle-button pan works even when allowMouseDrawing=false
    state = handlePointerDown(
      state,
      { pointerId: 2, pointerType: "mouse", x: 200, y: 200, button: 1, buttons: 4 },
      lockedCfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("panning");
    state = handlePointerMove(
      state,
      [{ pointerId: 2, pointerType: "mouse", x: 150, y: 160, button: 1, buttons: 4 }],
      lockedCfg,
      [],
    ).state;
    expect(state.camera.scrollTop).toBe(40);
    state = handlePointerUp(
      state,
      { pointerId: 2, pointerType: "mouse", x: 150, y: 160, button: 1, buttons: 0 },
      lockedCfg,
    ).state;

    // Space + Drag pan
    const spaceCfg = makeConfig({ allowMouseDrawing: false, spacePressed: true });
    state = handlePointerDown(
      state,
      { pointerId: 3, pointerType: "mouse", x: 200, y: 200, button: 0, buttons: 1 },
      spaceCfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("panning");
    state = handlePointerUp(
      state,
      { pointerId: 3, pointerType: "mouse", x: 200, y: 200, button: 0, buttons: 0 },
      spaceCfg,
    ).state;

    // Wheel scroll & Ctrl+Wheel zoom
    state = handleWheel(state, 0, 100, false, 400, 300, lockedCfg).state;
    expect(state.camera.scrollTop).toBe(140);
    state = handleWheel(state, 0, -200, true, 400, 300, lockedCfg).state;
    expect(state.camera.zoom).toBeGreaterThan(1.0);

    // Mouse drawing works when allowMouseDrawing=true
    const devCfg = makeConfig({ allowMouseDrawing: true });
    state = handlePointerDown(
      state,
      { pointerId: 4, pointerType: "mouse", x: 100, y: 100, button: 0, buttons: 1 },
      devCfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("drawing");
    const up = handlePointerUp(
      state,
      { pointerId: 4, pointerType: "mouse", x: 140, y: 140, button: 0, buttons: 0 },
      devCfg,
    );
    expect(up.committedStroke?.points[0].pressure).toBe(0.5);
  });

  it("ignores Spacebar pan shortcut when focus is inside editable targets", () => {
    const cm = document.createElement("div");
    cm.className = "cm-editor";
    const inner = document.createElement("div");
    cm.appendChild(inner);
    const input = document.createElement("input");
    const canvasDiv = document.createElement("div");

    expect(isEditableEventTarget(inner)).toBe(true);
    expect(isEditableEventTarget(input)).toBe(true);
    expect(isEditableEventTarget(canvasDiv)).toBe(false);
  });

  it("resetTransientPointerState clears touchPointers and active gestures while preserving camera", () => {
    const cfg = makeConfig();
    let state = createInitialPointerMachineState({
      scrollLeft: 45,
      scrollTop: 120,
      zoom: 1.5,
    });

    state = handlePointerDown(
      state,
      { pointerId: 1, pointerType: "touch", x: 100, y: 100 },
      cfg,
      [],
      nextId,
    ).state;
    state = handlePointerDown(
      state,
      { pointerId: 2, pointerType: "touch", x: 200, y: 100 },
      cfg,
      [],
      nextId,
    ).state;
    expect(state.phase).toBe("touch_gesture");
    expect(Object.keys(state.touchPointers)).toEqual(["1", "2"]);

    const reset = resetTransientPointerState(state);
    expect(reset.phase).toBe("idle");
    expect(reset.touchPointers).toEqual({});
    expect(reset.lastTwoTouch).toBeNull();
    expect(reset.activePointerId).toBeNull();
    expect(reset.activeStroke).toBeNull();
    expect(reset.camera).toEqual({ scrollLeft: 45, scrollTop: 120, zoom: 1.5 });
  });
});
