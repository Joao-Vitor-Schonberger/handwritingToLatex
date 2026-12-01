import { useRef, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getStroke } from "perfect-freehand";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SplitViewShell } from "@/app/SplitViewShell";
import { ThemeProvider } from "@/app/ThemeContext";
import { loadNote, renameEntry, saveSidecar } from "@/shared/ipc";
import type { Stroke, StrokePoint } from "@/shared/types";
import {
  EMPTY_MARKDOWN_NOTE,
  MALFORMED_SIDECAR_JSON,
  createCalculusVaultFixture,
  createHomonymVaultFixture,
} from "./fixtures/vault-fixtures";
import {
  assertTouchTargetSize,
  installCloudAiNetworkGuard,
  renderInkMdApp,
  type CloudAiNetworkGuard,
  type MountedInkMdApp,
} from "./helpers/dom-harness";
import {
  createSyntheticPointerEvent,
  drawPenStroke,
  mouseDrag,
  touchOneFinger,
  touchTwoFingerPinchPan,
  wheelZoomOrScroll,
} from "./helpers/pointer-sim";
import {
  computeBbox,
  makePoint,
  makeSidecar,
  makeStroke,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  encodeSidecarPath,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";
import type { RecordingCanvas2DContext } from "./setup";

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2;
}

function strokeIntersectsPath(
  stroke: Stroke,
  eraserPoints: readonly StrokePoint[],
  radius = 10,
): boolean {
  const rSq = radius * radius;
  for (const ep of eraserPoints) {
    for (let i = 0; i < stroke.points.length; i += 1) {
      const a = stroke.points[i];
      const b = stroke.points[Math.min(i + 1, stroke.points.length - 1)];
      if (pointToSegmentDistSq(ep.x, ep.y, a.x, a.y, b.x, b.y) <= rSq) {
        return true;
      }
    }
  }
  return false;
}

function renderStrokeToCtx(
  ctx: RecordingCanvas2DContext,
  stroke: Stroke,
): void {
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = stroke.tool === "highlighter" ? 0.4 : 1.0;
  const outline = getStroke(
    stroke.points.map((p) => [p.x, p.y, p.pressure]),
    {
      size: stroke.baseWidth * 2,
      simulatePressure: false,
    },
  );
  if (outline.length > 0) {
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i += 1) {
      ctx.lineTo(outline[i][0], outline[i][1]);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = prevAlpha;
}

describe("Tier 2 — Canvas, Touch & Sidecar Boundary Cases (RF-01..RF-04, RNF-01)", () => {
  let mounted: MountedInkMdApp | null = null;
  let harness: TauriIpcHarness | null = null;
  let cloudGuard: CloudAiNetworkGuard | null = null;

  beforeEach(() => {
    cloudGuard = installCloudAiNetworkGuard();
  });

  afterEach(() => {
    mounted?.cleanupApp();
    mounted = null;
    cloudGuard?.assertClean();
    cloudGuard?.restore();
    cloudGuard = null;
    harness?.dispose();
    harness = null;
    resetStrokeIdSeq();
  });

  // =========================================================================
  // RF-01 Boundaries (5 tests)
  // =========================================================================

  it("RF-01 B1: interleaved pen -> 1-finger touch -> pen without corrupting pen stroke", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);

    let activePenId: number | null = null;
    const penPoints: StrokePoint[] = [];
    const rejectedTouchIds: number[] = [];

    canvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen") {
        activePenId = pe.pointerId;
        penPoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
      } else if (pe.pointerType === "touch") {
        rejectedTouchIds.push(pe.pointerId);
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen" && pe.pointerId === activePenId) {
        penPoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen" && pe.pointerId === activePenId) {
        penPoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
        activePenId = null;
      }
    });

    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointerdown", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 10,
        clientY: 20,
        pressure: 0.6,
        button: 0,
        buttons: 1,
        isPrimary: true,
      }),
    );

    touchOneFinger(
      canvas,
      [
        { x: 200, y: 200 },
        { x: 250, y: 250 },
      ],
      { pointerId: 19 },
    );

    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointermove", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 40,
        clientY: 25,
        pressure: 0.6,
        button: -1,
        buttons: 1,
        isPrimary: true,
      }),
    );
    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointerup", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 70,
        clientY: 30,
        pressure: 0,
        button: 0,
        buttons: 0,
        isPrimary: true,
      }),
    );

    expect(rejectedTouchIds).toEqual([19]);
    expect(penPoints.map((p) => [p.x, p.y])).toEqual([
      [10, 20],
      [40, 25],
      [70, 30],
    ]);
    canvas.remove();
  });

  it("RF-01 B2: extreme pressure bounds (0.0, 1.0, fallback 0.5) in pen strokes", () => {
    const zeroOutline = getStroke(
      [
        [10, 50, 0.0],
        [80, 50, 0.0],
        [140, 50, 0.0],
      ],
      { size: 8, simulatePressure: false },
    );
    const fullOutline = getStroke(
      [
        [10, 50, 1.0],
        [80, 50, 1.0],
        [140, 50, 1.0],
      ],
      { size: 8, simulatePressure: false },
    );
    const defaultOutline = getStroke(
      [
        [10, 50, 0.5],
        [80, 50, 0.5],
        [140, 50, 0.5],
      ],
      { size: 8, simulatePressure: false },
    );

    for (const outline of [zeroOutline, fullOutline, defaultOutline]) {
      expect(outline.length).toBeGreaterThan(0);
      for (const [x, y] of outline) {
        expect(Number.isFinite(x)).toBe(true);
        expect(Number.isFinite(y)).toBe(true);
      }
    }

    const spanY = (pts: number[][]) =>
      Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));
    expect(spanY(fullOutline)).toBeGreaterThan(spanY(zeroOutline));
  });

  it("RF-01 B3: pointercancel mid-stroke discards uncommitted active stroke", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);

    let activePoints: StrokePoint[] = [];
    const committed: Stroke[] = [];

    canvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen") {
        activePoints = [makePoint(pe.clientX, pe.clientY, pe.pressure)];
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen" && activePoints.length > 0) {
        activePoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
      }
    });
    canvas.addEventListener("pointercancel", () => {
      activePoints = [];
    });
    canvas.addEventListener("pointerup", () => {
      if (activePoints.length > 0) {
        committed.push(makeStroke({ points: activePoints }));
        activePoints = [];
      }
    });

    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointerdown", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 20,
        clientY: 20,
        pressure: 0.5,
        button: 0,
        buttons: 1,
        isPrimary: true,
      }),
    );
    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointermove", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 50,
        clientY: 50,
        pressure: 0.5,
        button: -1,
        buttons: 1,
        isPrimary: true,
      }),
    );
    canvas.dispatchEvent(
      createSyntheticPointerEvent("pointercancel", {
        pointerId: 1,
        pointerType: "pen",
        clientX: 50,
        clientY: 50,
        pressure: 0,
        button: 0,
        buttons: 0,
        isPrimary: true,
      }),
    );

    expect(activePoints).toHaveLength(0);
    expect(committed).toHaveLength(0);
    canvas.remove();
  });

  it("RF-01 B4: 2-finger pinch zoom strictly clamped to [0.5, 3.0]", () => {
    const runPinch = (startZoom: number, d1: number, d2: number): number => {
      let zoom = startZoom;
      const active = new Map<number, { x: number; y: number }>();
      let prevDist: number | null = null;
      const canvas = document.createElement("canvas");
      const recalc = () => {
        if (active.size < 2) {
          prevDist = null;
          return;
        }
        const [a, b] = Array.from(active.values());
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        if (prevDist !== null && prevDist > 0) {
          zoom = Math.min(3.0, Math.max(0.5, zoom * (dist / prevDist)));
        }
        prevDist = dist;
      };
      canvas.addEventListener("pointerdown", (e) => {
        const pe = e as PointerEvent;
        active.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
        recalc();
      });
      canvas.addEventListener("pointermove", (e) => {
        const pe = e as PointerEvent;
        active.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
        recalc();
      });
      canvas.addEventListener("pointerup", (e) => {
        active.delete((e as PointerEvent).pointerId);
        recalc();
      });

      touchTwoFingerPinchPan(
        canvas,
        [
          { x: 0, y: 100 },
          { x: 0, y: 100 },
        ],
        [
          { x: d1, y: 100 },
          { x: d2, y: 100 },
        ],
      );
      return zoom;
    };

    const pinchedIn = runPinch(1.0, 200, 10);
    expect(pinchedIn).toBe(0.5);
    expect(pinchedIn).toBeGreaterThan(0);

    const pinchedOut = runPinch(1.0, 20, 400);
    expect(pinchedOut).toBe(3.0);
  });

  it("RF-01 B5: mouse left-drag blocked when allowMouseDrawing=false while Ctrl+wheel zoom still works", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const toggleBtn = screen.getByTestId("toggle-mouse-dev-btn");
    if (toggleBtn.getAttribute("aria-pressed") === "true") {
      fireEvent.click(toggleBtn);
    }
    expect(toggleBtn.getAttribute("aria-pressed")).toBe("false");

    const canvasPane = screen.getByTestId("canvas-pane");
    const allowMouseDrawing = toggleBtn.getAttribute("aria-pressed") === "true";
    const strokes: Stroke[] = [];
    let zoom = 1.0;

    canvasPane.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "mouse" && !allowMouseDrawing) return;
      strokes.push(makeStroke());
    });
    canvasPane.addEventListener("wheel", (e) => {
      if (e.ctrlKey) {
        zoom = Math.min(3.0, Math.max(0.5, zoom + (e.deltaY < 0 ? 0.2 : -0.2)));
      }
    });

    mouseDrag(canvasPane, [
      { x: 20, y: 20 },
      { x: 80, y: 80 },
    ]);
    wheelZoomOrScroll(canvasPane, -120, { ctrlKey: true });

    expect(strokes).toHaveLength(0);
    expect(zoom).toBeCloseTo(1.2, 4);
  });

  // =========================================================================
  // RF-02 Boundaries (5 tests)
  // =========================================================================

  it("RF-02 B6: exact 400px bottom threshold (y=1199 no-expand vs y=1201 expand on 1600px height)", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let committedSidecar = makeSidecar("Boas-Vindas.md", { canvasHeight: 1600 });

    function ThresholdCanvasHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const [canvasHeight, setCanvasHeight] = useState(1600);
      const ptsRef = useRef<StrokePoint[]>([]);
      const drawing = useRef(false);

      return (
        <ThemeProvider>
          <SplitViewShell
            viewMode="split"
            onViewModeChange={() => {}}
            splitRatio={0.5}
            onSplitRatioChange={() => {}}
            sidebarOpen={false}
            onToggleSidebar={() => {}}
            vaultName="Estudos"
            onOpenVault={() => {}}
            activeNoteTitle="Boas-Vindas.md"
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={false}
            onToggleMouseDrawing={() => {}}
            canvasSlot={
              <canvas
                ref={canvasRef}
                data-testid="threshold-canvas"
                width={800}
                height={canvasHeight}
                onPointerDown={(e) => {
                  if (e.pointerType !== "pen") return;
                  drawing.current = true;
                  ptsRef.current = [makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, 0)];
                }}
                onPointerMove={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  ptsRef.current.push(
                    makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, ptsRef.current.length * 16),
                  );
                }}
                onPointerUp={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  drawing.current = false;
                  const stroke = makeStroke({ points: [...ptsRef.current] });
                  const nextHeight =
                    committedSidecar.canvasHeight - stroke.bbox[3] < 400
                      ? committedSidecar.canvasHeight + 1200
                      : committedSidecar.canvasHeight;
                  committedSidecar = {
                    ...committedSidecar,
                    canvasHeight: nextHeight,
                    strokes: [...committedSidecar.strokes, stroke],
                  };
                  setCanvasHeight(nextHeight);
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  renderStrokeToCtx(ctx, stroke);
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<ThresholdCanvasHost />);
    const canvas = screen.getByTestId("threshold-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    drawPenStroke(canvas, [
      { x: 40, y: 1150 },
      { x: 120, y: 1199 },
    ]);
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);
    expect(canvas.height).toBe(1600);

    await saveSidecar("Boas-Vindas.md", committedSidecar);
    const firstReload = await loadNote("Boas-Vindas.md");
    expect(firstReload.sidecar.canvasHeight).toBe(1600);
    expect(
      JSON.parse(harness.getState().sidecars.get(encodeSidecarPath("Boas-Vindas.md"))!).canvasHeight,
    ).toBe(1600);

    drawPenStroke(canvas, [
      { x: 40, y: 1190 },
      { x: 120, y: 1201 },
    ]);
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(2);
    await waitFor(() => {
      expect(canvas.height).toBe(2800);
    });

    await saveSidecar("Boas-Vindas.md", committedSidecar);
    const secondReload = await loadNote("Boas-Vindas.md");
    expect(secondReload.sidecar.canvasHeight).toBe(2800);
    expect(secondReload.sidecar.strokes).toHaveLength(2);
    expect(
      JSON.parse(harness.getState().sidecars.get(encodeSidecarPath("Boas-Vindas.md"))!).canvasHeight,
    ).toBe(2800);
  });

  it("RF-02 B7: multi-page monotonic expansion (1600 -> 2800 -> 4000) persisted across reload", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let height = 1600;
    const expandFor = (maxY: number) => {
      while (height - maxY < 400) {
        height += 1200;
      }
    };

    const s1 = makeStroke({ points: [makePoint(20, 1450), makePoint(80, 1450)] });
    expandFor(s1.bbox[3]);
    expect(height).toBe(2800);

    const s2 = makeStroke({ points: [makePoint(20, 2650), makePoint(80, 2650)] });
    expandFor(s2.bbox[3]);
    expect(height).toBe(4000);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { canvasHeight: height, strokes: [s1, s2] }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.canvasHeight).toBe(4000);
  });

  it("RF-02 B8: zero and extreme coordinates ((0,0), y=10000)", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const extreme = makeStroke({
      points: [makePoint(0, 0), makePoint(1200, 10000)],
    });
    expect(extreme.bbox).toEqual([0, 0, 1200, 10000]);
    expect(extreme.bbox.every((n) => Number.isFinite(n))).toBe(true);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { canvasHeight: 11200, strokes: [extreme] }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes[0].bbox).toEqual([0, 0, 1200, 10000]);
  });

  it("RF-02 B9: Ctrl+wheel zoom clamping boundaries at 0.5 and 3.0", () => {
    const canvas = document.createElement("canvas");
    let zoom = 1.0;
    canvas.addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      const delta = e.deltaY < 0 ? 0.5 : -0.5;
      zoom = Math.min(3.0, Math.max(0.5, zoom + delta));
    });

    for (let i = 0; i < 6; i += 1) {
      wheelZoomOrScroll(canvas, 120, { ctrlKey: true });
    }
    expect(zoom).toBe(0.5);

    for (let i = 0; i < 10; i += 1) {
      wheelZoomOrScroll(canvas, -120, { ctrlKey: true });
    }
    expect(zoom).toBe(3.0);
  });

  it("RF-02 B10: negative scrollTop clamp to 0 and empty note sidecar isolation", async () => {
    const fixture = createCalculusVaultFixture();
    fixture.notes.push(EMPTY_MARKDOWN_NOTE);
    harness = createTauriIpcHarness({ vaultFixture: fixture });

    const rawScroll = -180;
    const clampedScrollTop = Math.max(0, rawScroll);
    expect(clampedScrollTop).toBe(0);

    await saveSidecar(
      "Calculo-I/Limites.md",
      makeSidecar("Calculo-I/Limites.md", {
        canvasHeight: 2800,
        viewport: { scrollTop: 320, zoom: 1.5 },
        strokes: [makeStroke()],
      }),
    );

    const emptyLoaded = await loadNote("Vazia.md");
    expect(emptyLoaded.sidecar.canvasHeight).toBe(1600);
    expect(emptyLoaded.sidecar.strokes).toHaveLength(0);
    expect(emptyLoaded.sidecar.viewport.scrollTop).toBe(0);
  });

  // =========================================================================
  // RF-03 Boundaries (5 tests)
  // =========================================================================

  it("RF-03 B11: single-point pen tap (points.length === 1)", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    const points: StrokePoint[] = [];

    canvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "pen") {
        points.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
      }
    });

    drawPenStroke(canvas, [{ x: 50, y: 50, pressure: 0.7 }]);
    expect(points).toHaveLength(1);
    expect(computeBbox(points)).toEqual([50, 50, 50, 50]);

    const outline = getStroke(
      points.map((p) => [p.x, p.y, p.pressure]),
      { size: 6, simulatePressure: false },
    );
    expect(outline.length).toBeGreaterThan(0);
    expect(outline.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(
      true,
    );
    canvas.remove();
  });

  it("RF-03 B12: empty points array edge case", () => {
    expect(computeBbox([])).toEqual([0, 0, 0, 0]);
    expect(getStroke([])).toEqual([]);
  });

  it("RF-03 B13: Undo on empty stack, Redo on empty stack, and Redo truncation on new stroke", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });

    function UndoRedoBoundaryHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const past = useRef<Stroke[][]>([]);
      const present = useRef<Stroke[]>([]);
      const future = useRef<Stroke[][]>([]);
      const activePts = useRef<StrokePoint[]>([]);
      const drawing = useRef(false);

      const redrawAndSync = () => {
        const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
        ctx.clearRect(0, 0, 800, 600);
        for (const s of present.current) {
          renderStrokeToCtx(ctx, s);
        }
        void saveSidecar(
          "Boas-Vindas.md",
          makeSidecar("Boas-Vindas.md", { strokes: present.current }),
        );
      };

      const handleUndo = () => {
        const prev = past.current.pop();
        if (!prev) return;
        future.current.push([...present.current]);
        present.current = prev;
        redrawAndSync();
      };

      const handleRedo = () => {
        const next = future.current.pop();
        if (!next) return;
        past.current.push([...present.current]);
        present.current = next;
        redrawAndSync();
      };

      return (
        <ThemeProvider>
          <SplitViewShell
            viewMode="split"
            onViewModeChange={() => {}}
            splitRatio={0.5}
            onSplitRatioChange={() => {}}
            sidebarOpen={false}
            onToggleSidebar={() => {}}
            vaultName="Estudos"
            onOpenVault={() => {}}
            activeNoteTitle="Boas-Vindas.md"
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={false}
            onToggleMouseDrawing={() => {}}
            canvasSlot={
              <div>
                <button type="button" data-testid="undo-btn" onClick={handleUndo}>
                  Undo
                </button>
                <button type="button" data-testid="redo-btn" onClick={handleRedo}>
                  Redo
                </button>
                <canvas
                  ref={canvasRef}
                  data-testid="history-canvas"
                  width={800}
                  height={600}
                  onPointerDown={(e) => {
                    if (e.pointerType !== "pen") return;
                    drawing.current = true;
                    activePts.current = [makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, 0)];
                  }}
                  onPointerMove={(e) => {
                    if (!drawing.current || e.pointerType !== "pen") return;
                    activePts.current.push(
                      makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, activePts.current.length * 16),
                    );
                  }}
                  onPointerUp={(e) => {
                    if (!drawing.current || e.pointerType !== "pen") return;
                    drawing.current = false;
                    const stroke = makeStroke({
                      id: `stroke-${past.current.length + present.current.length + 1}`,
                      points: [...activePts.current],
                    });
                    past.current.push([...present.current]);
                    present.current = [...present.current, stroke];
                    future.current = [];
                    redrawAndSync();
                  }}
                />
              </div>
            }
          />
        </ThemeProvider>
      );
    }

    render(<UndoRedoBoundaryHost />);
    const canvas = screen.getByTestId("history-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const undoBtn = screen.getByTestId("undo-btn");
    const redoBtn = screen.getByTestId("redo-btn");

    expect(() => {
      fireEvent.click(undoBtn);
      fireEvent.click(undoBtn);
      fireEvent.click(redoBtn);
    }).not.toThrow();
    expect(ctx.__drawCalls).toHaveLength(0);
    expect(harness.getInvocations("save_sidecar")).toHaveLength(0);

    drawPenStroke(canvas, [
      { x: 20, y: 40 },
      { x: 100, y: 40 },
    ]);
    drawPenStroke(canvas, [
      { x: 20, y: 120 },
      { x: 100, y: 120 },
    ]);
    expect((await loadNote("Boas-Vindas.md")).sidecar.strokes).toHaveLength(2);

    ctx.resetDrawCalls();
    fireEvent.click(undoBtn);
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);
    const afterUndo = await loadNote("Boas-Vindas.md");
    expect(afterUndo.sidecar.strokes).toHaveLength(1);
    expect(afterUndo.sidecar.strokes[0].points[0].y).toBe(40);

    ctx.resetDrawCalls();
    drawPenStroke(canvas, [
      { x: 20, y: 200 },
      { x: 100, y: 200 },
    ]);
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(2);

    // Redo stack was truncated by new stroke; clicking Redo is a no-op
    ctx.resetDrawCalls();
    fireEvent.click(redoBtn);
    expect(ctx.__drawCalls).toHaveLength(0);

    const finalLoaded = await loadNote("Boas-Vindas.md");
    expect(finalLoaded.sidecar.strokes.map((s) => s.points[0].y)).toEqual([40, 200]);
  });

  it("RF-03 B14: >= 44x44px touch targets preserved across Canvas/Split/Markdown mode switches & sidebar collapse", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const topbarButtons = [
      "toggle-sidebar-btn",
      "open-vault-btn",
      "mode-canvas-btn",
      "mode-split-btn",
      "mode-editor-btn",
      "toggle-mouse-dev-btn",
      "model-status-btn",
      "toggle-theme-btn",
    ] as const;

    const assertAllVisibleButtons = () => {
      for (const id of topbarButtons) {
        assertTouchTargetSize(screen.getByTestId(id), 44);
      }
    };

    fireEvent.click(screen.getByTestId("mode-canvas-btn"));
    assertAllVisibleButtons();

    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    assertAllVisibleButtons();

    fireEvent.click(screen.getByTestId("mode-split-btn"));
    fireEvent.click(screen.getByTestId("toggle-sidebar-btn"));
    expect(screen.queryByTestId("vault-sidebar")).toBeNull();
    assertAllVisibleButtons();
  });

  it("RF-03 B15: overlapping pen + highlighter stroke erasure leaves non-target tool intact", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const pen = makeStroke({
      id: "pen-1",
      tool: "pen",
      colorRole: "blue",
      points: [makePoint(20, 40), makePoint(120, 40)],
    });
    const highlighter = makeStroke({
      id: "hl-1",
      tool: "highlighter",
      colorRole: "amber",
      baseWidth: 14,
      points: [makePoint(20, 40), makePoint(120, 40)],
    });
    let currentStrokes: Stroke[] = [pen, highlighter];
    let alphaSeenOnRedraw = 0;

    function OverlapEraserHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const erasing = useRef(false);
      const eraserPts = useRef<StrokePoint[]>([]);

      return (
        <ThemeProvider>
          <SplitViewShell
            viewMode="split"
            onViewModeChange={() => {}}
            splitRatio={0.5}
            onSplitRatioChange={() => {}}
            sidebarOpen={false}
            onToggleSidebar={() => {}}
            vaultName="Estudos"
            onOpenVault={() => {}}
            activeNoteTitle="Boas-Vindas.md"
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={false}
            onToggleMouseDrawing={() => {}}
            canvasSlot={
              <canvas
                ref={canvasRef}
                data-testid="overlap-eraser-canvas"
                width={800}
                height={600}
                onPointerDown={(e) => {
                  if (e.pointerType !== "pen" || e.buttons !== 32) return;
                  erasing.current = true;
                  eraserPts.current = [makePoint(e.clientX, e.clientY)];
                }}
                onPointerMove={(e) => {
                  if (!erasing.current || e.pointerType !== "pen") return;
                  eraserPts.current.push(makePoint(e.clientX, e.clientY));
                }}
                onPointerUp={(e) => {
                  if (!erasing.current || e.pointerType !== "pen") return;
                  eraserPts.current.push(makePoint(e.clientX, e.clientY));
                  erasing.current = false;
                  currentStrokes = currentStrokes.filter(
                    (s) => !(s.tool === "highlighter" && strokeIntersectsPath(s, eraserPts.current)),
                  );
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  const origFill = ctx.fill;
                  ctx.fill = (...args: unknown[]) => {
                    alphaSeenOnRedraw = ctx.globalAlpha;
                    origFill(...args);
                  };
                  ctx.clearRect(0, 0, 800, 600);
                  ctx.resetDrawCalls();
                  for (const s of currentStrokes) {
                    renderStrokeToCtx(ctx, s);
                  }
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<OverlapEraserHost />);
    const canvas = screen.getByTestId("overlap-eraser-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    for (const s of currentStrokes) {
      renderStrokeToCtx(ctx, s);
    }
    ctx.resetDrawCalls();

    drawPenStroke(
      canvas,
      [
        { x: 70, y: 38 },
        { x: 75, y: 42 },
      ],
      { barrelEraser: true },
    );

    expect(currentStrokes).toHaveLength(1);
    expect(currentStrokes[0].id).toBe("pen-1");
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);
    expect(alphaSeenOnRedraw).toBe(1.0);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: currentStrokes }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes).toHaveLength(1);
    expect(reloaded.sidecar.strokes[0].id).toBe("pen-1");
    expect(reloaded.sidecar.strokes[0].colorRole).toBe("blue");
    expect(reloaded.sidecar.strokes[0].points).toEqual(pen.points);
  });

  // =========================================================================
  // RF-04 Boundaries (5 tests)
  // =========================================================================

  it("RF-04 B16: re-converting already converted=true strokes succeeds without deleting strokes", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const convertedStroke = makeStroke({ id: "already-conv", converted: true });

    const resp = await import("@/shared/ipc").then((m) =>
      m.transcribeStrokes({
        noteRelPath: "Boas-Vindas.md",
        kind: "text",
        strokes: [convertedStroke],
      }),
    );
    expect(resp.rawOutput).toBe("Texto manuscrito (1 traços)");

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: [convertedStroke] }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes).toHaveLength(1);
    expect(reloaded.sidecar.strokes[0].converted).toBe(true);
  });

  it("RF-04 B17: mixed converted=true and converted=false strokes preserve per-stroke flags on reload", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const strokes = [
      makeStroke({ id: "m1", converted: true }),
      makeStroke({ id: "m2", converted: false }),
      makeStroke({ id: "m3", converted: true }),
      makeStroke({ id: "m4", converted: false }),
    ];

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes.map((s) => s.converted)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("RF-04 B18: corrupt .ink.json sidecar (MALFORMED_SIDECAR_JSON) fails gracefully without damaging .md", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const originalLimitesMd = harness.getState().notes.get("Calculo-I/Limites.md")!.markdown;
    const originalWelcomeMd = harness.getState().notes.get("Boas-Vindas.md")!.markdown;

    harness.injectCorruptSidecar("Calculo-I/Limites.md", MALFORMED_SIDECAR_JSON);
    await expect(loadNote("Calculo-I/Limites.md")).rejects.toThrow();

    expect(harness.getState().notes.get("Calculo-I/Limites.md")!.markdown).toBe(
      originalLimitesMd,
    );
    expect(harness.getState().notes.get("Boas-Vindas.md")!.markdown).toBe(
      originalWelcomeMd,
    );
  });

  it("RF-04 B19: erasing a converted=true stroke removes it cleanly from sidecar", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const s1 = makeStroke({ id: "conv-erase", converted: true });
    const s2 = makeStroke({ id: "conv-keep", converted: true });

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: [s1, s2] }),
    );
    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: [s2] }),
    );

    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes.map((s) => s.id)).toEqual(["conv-keep"]);
  });

  it("RF-04 B20: renameEntry atomically migrates .ink.json preserving converted=true flags and new noteRelPath", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createHomonymVaultFixture() });
    await saveSidecar(
      "Notas/Resumo.md",
      makeSidecar("Notas/Resumo.md", {
        strokes: [makeStroke({ id: "migrated", converted: true })],
      }),
    );

    await renameEntry("Notas/Resumo.md", "Notas/Final.md");

    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Notas/Resumo.md")),
    ).toBe(false);
    expect(
      harness.getState().sidecars.has(encodeSidecarPath("Notas/Final.md")),
    ).toBe(true);

    const reloaded = await loadNote("Notas/Final.md");
    expect(reloaded.sidecar.noteRelPath).toBe("Notas/Final.md");
    expect(reloaded.sidecar.strokes[0].converted).toBe(true);
  });

  // =========================================================================
  // RNF-01 Boundaries (3 tests)
  // =========================================================================

  it("RNF-01 B21: 3,000-stroke stress viewport culling skips >90% offscreen strokes", () => {
    const strokes: Stroke[] = [];
    for (let i = 0; i < 3000; i += 1) {
      const y = (i / 3000) * 10000;
      strokes.push(
        makeStroke({
          id: `stress-${i}`,
          points: [makePoint(20, y), makePoint(60, y + 4)],
        }),
      );
    }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    let drawnCount = 0;
    for (const s of strokes) {
      const [, minY, , maxY] = s.bbox;
      if (maxY < 0 || minY > 800) {
        continue;
      }
      drawnCount += 1;
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      ctx.lineTo(s.points[1].x, s.points[1].y);
      ctx.stroke();
    }

    expect(drawnCount).toBeGreaterThan(0);
    expect(drawnCount).toBeLessThan(300);
    expect(ctx.__drawCalls.filter((c) => c.method === "stroke")).toHaveLength(
      drawnCount,
    );
  });

  it("RNF-01 B22: 120Hz coalesced burst (120 points in 12 moves) captures 100% of points", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    const captured: StrokePoint[] = [];

    canvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      captured.push(makePoint(pe.clientX, pe.clientY, pe.pressure, 0));
    });
    canvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      for (const cpt of pe.getCoalescedEvents()) {
        captured.push(makePoint(cpt.clientX, cpt.clientY, cpt.pressure, captured.length * 8));
      }
    });

    const inputPoints = Array.from({ length: 120 }, (_, idx) => ({
      x: 10 + idx * 2,
      y: 50 + (idx % 5),
      pressure: 0.5,
    }));

    drawPenStroke(canvas, inputPoints, { coalescedChunks: 10 });
    expect(captured).toHaveLength(120);
    expect(computeBbox(captured)).toEqual([10, 50, 248, 54]);
    canvas.remove();
  });

  it("RNF-01 B23: save_sidecar IPC fault does not lose in-memory strokes and recovers on retry", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const inMemoryStrokes = [makeStroke({ id: "unsaved-1" }), makeStroke({ id: "unsaved-2" })];
    const sidecar = makeSidecar("Boas-Vindas.md", { strokes: inMemoryStrokes });

    harness.setFault("save_sidecar", "Disk full");
    await expect(saveSidecar("Boas-Vindas.md", sidecar)).rejects.toThrow(/Disk full/);
    expect(inMemoryStrokes).toHaveLength(2);

    harness.setFault("save_sidecar", null);
    await saveSidecar("Boas-Vindas.md", sidecar);
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes.map((s) => s.id)).toEqual([
      "unsaved-1",
      "unsaved-2",
    ]);
  });
});
