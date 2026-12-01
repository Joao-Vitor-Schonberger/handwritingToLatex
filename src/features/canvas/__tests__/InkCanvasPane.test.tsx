import { StrictMode, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ConversionResponse, NoteSidecar } from "../../../shared/types";
import {
  InkCanvasPane,
  SIDECAR_SAVE_DEBOUNCE_MS,
  type InkCanvasHandle,
} from "../InkCanvasPane";

function makeSidecar(
  noteRelPath = "Nota.md",
  overrides: Partial<NoteSidecar> = {},
): NoteSidecar {
  return {
    schemaVersion: 1,
    noteRelPath,
    canvasHeight: 1600,
    background: "dots",
    viewport: { scrollTop: 0, zoom: 1.0 },
    strokes: [],
    updatedAt: "2026-11-29T00:00:00.000Z",
    ...overrides,
  };
}

interface MockCanvasCtx {
  alphaCalls: number[];
  save: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  setTransform: ReturnType<typeof vi.fn>;
  clearRect: ReturnType<typeof vi.fn>;
  translate: ReturnType<typeof vi.fn>;
  scale: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  quadraticCurveTo: ReturnType<typeof vi.fn>;
  closePath: ReturnType<typeof vi.fn>;
  fill: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  arc: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  strokeRect: ReturnType<typeof vi.fn>;
  setLineDash: ReturnType<typeof vi.fn>;
  globalAlpha: number;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
}

function createMockCtx(): MockCanvasCtx {
  const alphaCalls: number[] = [];
  let currentAlpha = 1;
  return {
    alphaCalls,
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(() => {
      alphaCalls.push(currentAlpha);
    }),
    stroke: vi.fn(),
    arc: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    setLineDash: vi.fn(),
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    fillStyle: "#111827",
    strokeStyle: "#111827",
    lineWidth: 1,
  };
}

let resizeCallbacks: ResizeObserverCallback[] = [];
let mockCtxMap: Map<HTMLCanvasElement, MockCanvasCtx>;
let origResizeObserver: typeof ResizeObserver | undefined;

beforeEach(() => {
  resizeCallbacks = [];
  mockCtxMap = new Map();
  origResizeObserver = globalThis.ResizeObserver;

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    function (this: HTMLCanvasElement, type: string) {
      if (type !== "2d") return null;
      let ctx = mockCtxMap.get(this);
      if (!ctx) {
        ctx = createMockCtx();
        mockCtxMap.set(this, ctx);
      }
      return ctx as unknown as CanvasRenderingContext2D;
    },
  );

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset?.testid === "canvas-viewport") {
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          width: 800,
          height: 600,
          right: 800,
          bottom: 600,
          toJSON: () => ({}),
        } as DOMRect;
      }
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        width: 420,
        height: 52,
        right: 420,
        bottom: 52,
        toJSON: () => ({}),
      } as DOMRect;
    },
  );

  globalThis.ResizeObserver = class MockResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      resizeCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.ResizeObserver = origResizeObserver as typeof ResizeObserver;
});

function dispatchPointer(
  target: Document | Element | Node | Window,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: {
    pointerId: number;
    pointerType: "pen" | "touch" | "mouse";
    clientX: number;
    clientY: number;
    pressure?: number;
    button?: number;
    buttons?: number;
  },
) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event &
    Record<string, unknown>;
  ev.pointerId = init.pointerId;
  ev.pointerType = init.pointerType;
  ev.clientX = init.clientX;
  ev.clientY = init.clientY;
  ev.pressure = init.pressure ?? 0.5;
  ev.button = init.button ?? 0;
  ev.buttons =
    init.buttons ?? (type === "pointerup" || type === "pointercancel" ? 0 : 1);
  fireEvent(target, ev);
}

describe("InkCanvasPane", () => {
  it("renders empty state when sidecar is null", () => {
    render(
      <InkCanvasPane
        sidecar={null}
        theme="light"
        allowMouseDrawing={true}
      />,
    );
    expect(screen.getByTestId("ink-canvas-empty")).toBeTruthy();
  });

  it("enforces touch-action: none, touch-target buttons, HiDPI scaling, and 0x0 ResizeObserver guard", () => {
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: 2,
    });

    render(
      <InkCanvasPane
        sidecar={makeSidecar()}
        theme="light"
        allowMouseDrawing={false}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");
    expect(viewport.className).toContain("touch-surface-none");

    const staticCanvas = screen.getByTestId(
      "static-strokes-canvas",
    ) as HTMLCanvasElement;
    expect(staticCanvas.width).toBe(1600);
    expect(staticCanvas.height).toBe(1200);

    // Simulate SplitViewShell switching to "editor" mode (display: none -> 0x0 ResizeObserver)
    act(() => {
      for (const cb of resizeCallbacks) {
        cb(
          [
            {
              contentRect: { width: 0, height: 0 } as DOMRectReadOnly,
              target: viewport,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          {} as ResizeObserver,
        );
      }
    });
    expect(staticCanvas.width).toBe(1600);
    expect(staticCanvas.height).toBe(1200);

    // Toolbar buttons all have >= 44x44 .touch-target class
    const toolbar = screen.getByTestId("canvas-toolbar");
    const buttons = toolbar.querySelectorAll("button");
    expect(buttons.length).toBeGreaterThan(10);
    buttons.forEach((btn) => {
      expect(btn.className).toContain("touch-target");
    });
  });

  it("debounces sidecar save by 800ms and flushes immediately on note switch", async () => {
    vi.useFakeTimers();
    const onSaveSidecar = vi.fn().mockResolvedValue(undefined);
    const ref = createRef<InkCanvasHandle>();

    const { rerender } = render(
      <InkCanvasPane
        ref={ref}
        sidecar={makeSidecar("Nota1.md")}
        theme="light"
        allowMouseDrawing={true}
        onSaveSidecar={onSaveSidecar}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 50,
      clientY: 50,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 120,
      clientY: 80,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 140,
      clientY: 90,
    });

    await act(async () => {
      vi.advanceTimersByTime(SIDECAR_SAVE_DEBOUNCE_MS - 1);
    });
    expect(onSaveSidecar).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(onSaveSidecar).toHaveBeenCalledTimes(1);
    expect(onSaveSidecar.mock.calls[0][0].strokes.length).toBe(1);

    // Draw a second stroke, then switch note before 800ms elapses -> flushes Nota1 immediately
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 2,
      pointerType: "pen",
      clientX: 60,
      clientY: 160,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 2,
      pointerType: "pen",
      clientX: 90,
      clientY: 180,
    });

    rerender(
      <InkCanvasPane
        ref={ref}
        sidecar={makeSidecar("Nota2.md")}
        theme="light"
        allowMouseDrawing={true}
        onSaveSidecar={onSaveSidecar}
      />,
    );

    expect(onSaveSidecar).toHaveBeenCalledTimes(2);
    expect(onSaveSidecar.mock.calls[1][0].noteRelPath).toBe("Nota1.md");
    expect(onSaveSidecar.mock.calls[1][0].strokes.length).toBe(2);

    await ref.current?.flushPendingSave();
  });

  it("supports dev mouse drawing, undo/redo, lasso conversion spinner, converted 0.45 opacity, and SVG export", async () => {
    const onSidecarChange = vi.fn();
    const onConvertedOutput = vi.fn();

    let resolveOcr!: (val: ConversionResponse) => void;
    const onTranscribeSelection = vi.fn(
      () =>
        new Promise<ConversionResponse>((resolve) => {
          resolveOcr = resolve;
        }),
    );
    const onExportSvgAsset = vi
      .fn()
      .mockResolvedValue("![[assets/nota-diag-abc123.svg]]");

    render(
      <InkCanvasPane
        sidecar={makeSidecar("Nota.md")}
        theme="light"
        allowMouseDrawing={true}
        onSidecarChange={onSidecarChange}
        onTranscribeSelection={onTranscribeSelection}
        onExportSvgAsset={onExportSvgAsset}
        onConvertedOutput={onConvertedOutput}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");

    // 1. Draw stroke with mouse in Dev mode
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 150,
      clientY: 120,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 180,
      clientY: 130,
    });

    expect(onSidecarChange).toHaveBeenCalled();
    expect(onSidecarChange.mock.calls.at(-1)![0].strokes.length).toBe(1);

    // 2. Undo & Redo
    fireEvent.click(screen.getByTestId("canvas-undo-btn"));
    expect(onSidecarChange.mock.calls.at(-1)![0].strokes.length).toBe(0);

    fireEvent.click(screen.getByTestId("canvas-redo-btn"));
    expect(onSidecarChange.mock.calls.at(-1)![0].strokes.length).toBe(1);

    // 3. Switch to Lasso and select the stroke
    fireEvent.click(screen.getByTestId("tool-lasso-btn"));
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 220,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 220,
      clientY: 180,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 2,
      pointerType: "mouse",
      clientX: 60,
      clientY: 180,
    });

    const menu = screen.getByTestId("lasso-floating-menu");
    expect(menu).toBeTruthy();

    // 4. Trigger Texto conversion -> spinner visible immediately & buttons disabled
    fireEvent.click(screen.getByTestId("lasso-convert-text-btn"));
    expect(screen.getByTestId("lasso-loading-spinner")).toBeTruthy();
    expect(
      (screen.getByTestId("lasso-convert-text-btn") as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await act(async () => {
      resolveOcr({
        kind: "text",
        rawOutput: "Olá InkMD",
        formattedMarkdown: "Olá InkMD",
        warnings: [],
        elapsedMs: 14,
      });
    });

    expect(onConvertedOutput).toHaveBeenCalledWith("Olá InkMD", "text");
    const updatedSidecar = onSidecarChange.mock.calls.at(-1)![0] as NoteSidecar;
    expect(updatedSidecar.strokes[0].converted).toBe(true);

    // Verify StaticStrokesCanvas rendered converted stroke with 0.45 opacity
    const staticCanvas = screen.getByTestId(
      "static-strokes-canvas",
    ) as HTMLCanvasElement;
    const staticCtx = mockCtxMap.get(staticCanvas)!;
    expect(staticCtx.alphaCalls).toContain(0.45);

    // 5. Re-select and trigger SVG export
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 3,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 3,
      pointerType: "mouse",
      clientX: 220,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 3,
      pointerType: "mouse",
      clientX: 220,
      clientY: 180,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 3,
      pointerType: "mouse",
      clientX: 60,
      clientY: 180,
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId("lasso-convert-svg-btn"));
    });

    expect(onExportSvgAsset).toHaveBeenCalledTimes(1);
    expect(onExportSvgAsset.mock.calls[0][1]).toContain('fill="currentColor"');
    expect(onConvertedOutput).toHaveBeenCalledWith(
      "![[assets/nota-diag-abc123.svg]]",
      "svg",
    );
  });

  it("warns non-blockingly when user runs OCR on a highlighter-only selection", () => {
    const onTranscribeSelection = vi.fn();
    const onError = vi.fn();

    render(
      <InkCanvasPane
        sidecar={makeSidecar("Nota.md", {
          strokes: [
            {
              id: "hl-1",
              tool: "highlighter",
              colorRole: "amber",
              baseWidth: 14,
              points: [
                { x: 100, y: 100, pressure: 0.5, t: 0 },
                { x: 180, y: 100, pressure: 0.5, t: 10 },
              ],
              bbox: [100, 100, 180, 100],
              converted: false,
            },
          ],
        })}
        theme="light"
        allowMouseDrawing={true}
        onTranscribeSelection={onTranscribeSelection}
        onError={onError}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");
    fireEvent.click(screen.getByTestId("tool-lasso-btn"));

    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 220,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 220,
      clientY: 160,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 60,
      clientY: 160,
    });

    fireEvent.click(screen.getByTestId("lasso-convert-text-btn"));
    expect(onTranscribeSelection).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("lasso-feedback-message")).toBeTruthy();
  });

  it("clears off-viewport touch pointerup on window so 1-finger touch remains rejected and pen works", () => {
    const onSidecarChange = vi.fn();

    render(
      <InkCanvasPane
        sidecar={makeSidecar("Nota.md")}
        theme="light"
        allowMouseDrawing={false}
        onSidecarChange={onSidecarChange}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");

    // 1. 1-finger touch lands inside canvas-viewport, then lifts on window (outside canvas-viewport)
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 101,
      pointerType: "touch",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(window, "pointerup", {
      pointerId: 101,
      pointerType: "touch",
      clientX: 100,
      clientY: 10,
    });

    // 2. Subsequent 1-finger touch must NOT pair with a ghost pointer to pan/zoom or draw
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 102,
      pointerType: "touch",
      clientX: 200,
      clientY: 200,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 102,
      pointerType: "touch",
      clientX: 260,
      clientY: 250,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 102,
      pointerType: "touch",
      clientX: 260,
      clientY: 250,
    });
    expect(onSidecarChange).not.toHaveBeenCalled();

    // 3. Pen drawing works immediately
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 103,
      pointerType: "pen",
      clientX: 80,
      clientY: 90,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 103,
      pointerType: "pen",
      clientX: 120,
      clientY: 130,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 103,
      pointerType: "pen",
      clientX: 140,
      clientY: 150,
    });

    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    expect(onSidecarChange.mock.calls[0][0].strokes.length).toBe(1);

    // 4. 2-finger touch gesture where one finger slides onto CanvasToolbar before lifting
    const toolbar = screen.getByTestId("canvas-toolbar");
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 104,
      pointerType: "touch",
      clientX: 120,
      clientY: 120,
    });
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 105,
      pointerType: "touch",
      clientX: 220,
      clientY: 120,
    });
    // Lift finger 104 over toolbar (outside canvas-viewport) -> exits touch_gesture
    dispatchPointer(toolbar, "pointerup", {
      pointerId: 104,
      pointerType: "touch",
      clientX: 120,
      clientY: 10,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 105,
      pointerType: "touch",
      clientX: 220,
      clientY: 120,
    });

    // Pen drawing works immediately after 2-finger off-viewport lift
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 106,
      pointerType: "pen",
      clientX: 160,
      clientY: 160,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 106,
      pointerType: "pen",
      clientX: 200,
      clientY: 190,
    });
    expect(onSidecarChange).toHaveBeenCalledTimes(2);
    expect(onSidecarChange.mock.calls[1][0].strokes.length).toBe(2);
  });

  it("resets touch_gesture on window blur so pen drawing is never deadlocked", () => {
    const onSidecarChange = vi.fn();

    render(
      <InkCanvasPane
        sidecar={makeSidecar("Nota.md")}
        theme="light"
        allowMouseDrawing={false}
        onSidecarChange={onSidecarChange}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");

    // Start 2-finger touch gesture (enters phase === "touch_gesture")
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 201,
      pointerType: "touch",
      clientX: 150,
      clientY: 200,
    });
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 202,
      pointerType: "touch",
      clientX: 250,
      clientY: 200,
    });

    // Window loses focus before fingers lift
    fireEvent.blur(window);

    // Next 1-finger touch must still be strictly rejected (touchPointers was cleared)
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 203,
      pointerType: "touch",
      clientX: 180,
      clientY: 220,
    });
    dispatchPointer(viewport, "pointermove", {
      pointerId: 203,
      pointerType: "touch",
      clientX: 240,
      clientY: 280,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 203,
      pointerType: "touch",
      clientX: 240,
      clientY: 280,
    });
    expect(onSidecarChange).not.toHaveBeenCalled();

    // Pen stroke succeeds immediately (not stuck in "touch_gesture")
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 204,
      pointerType: "pen",
      clientX: 50,
      clientY: 60,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 204,
      pointerType: "pen",
      clientX: 90,
      clientY: 95,
    });

    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    expect(onSidecarChange.mock.calls[0][0].strokes.length).toBe(1);
  });

  it("emits onSidecarChange exactly once per Undo and Redo under React StrictMode", () => {
    const onSidecarChange = vi.fn();

    render(
      <StrictMode>
        <InkCanvasPane
          sidecar={makeSidecar("Nota.md")}
          theme="light"
          allowMouseDrawing={true}
          onSidecarChange={onSidecarChange}
        />
      </StrictMode>,
    );

    const viewport = screen.getByTestId("canvas-viewport");

    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 40,
      clientY: 40,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 100,
      clientY: 80,
    });

    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    expect(onSidecarChange.mock.calls[0][0].strokes.length).toBe(1);

    onSidecarChange.mockClear();
    fireEvent.click(screen.getByTestId("canvas-undo-btn"));
    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    expect(onSidecarChange.mock.calls[0][0].strokes.length).toBe(0);

    onSidecarChange.mockClear();
    fireEvent.click(screen.getByTestId("canvas-redo-btn"));
    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    expect(onSidecarChange.mock.calls[0][0].strokes.length).toBe(1);
  });

  it("syncs scrollLeft: 0 into CanvasSurface when Zoom Reset is clicked", () => {
    const onSidecarChange = vi.fn();

    render(
      <InkCanvasPane
        sidecar={makeSidecar("Nota.md")}
        theme="light"
        allowMouseDrawing={true}
        onSidecarChange={onSidecarChange}
      />,
    );

    const viewport = screen.getByTestId("canvas-viewport");

    // Pan horizontally via wheel (scrollLeft += 120) and zoom via Ctrl+Wheel
    fireEvent.wheel(viewport, { deltaX: 120, deltaY: 0, ctrlKey: false });
    fireEvent.wheel(viewport, {
      deltaX: 0,
      deltaY: -100,
      ctrlKey: true,
      clientX: 400,
      clientY: 300,
    });

    // Click zoom reset (100%) -> should reset both zoom=1.0 and scrollLeft=0 inside CanvasSurface
    fireEvent.click(screen.getByTestId("canvas-zoom-reset-btn"));

    // Draw at screen (100, 100); if scrollLeft was synced to 0 and zoom to 1.0, logical point is (100, 100)
    onSidecarChange.mockClear();
    dispatchPointer(viewport, "pointerdown", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 100,
      clientY: 100,
    });
    dispatchPointer(viewport, "pointerup", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 150,
      clientY: 140,
    });

    expect(onSidecarChange).toHaveBeenCalledTimes(1);
    const committed = onSidecarChange.mock.calls[0][0] as NoteSidecar;
    expect(committed.viewport.zoom).toBe(1.0);
    expect(committed.strokes[0].points[0].x).toBe(100);
    expect(committed.strokes[0].points[0].y).toBeCloseTo(
      100 + committed.viewport.scrollTop,
      2,
    );
  });
});
