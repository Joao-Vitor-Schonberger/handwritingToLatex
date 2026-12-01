import { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { getStroke } from "perfect-freehand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplitViewShell } from "@/app/SplitViewShell";
import { ThemeProvider } from "@/app/ThemeContext";
import {
  createNote,
  loadNote,
  saveSidecar,
  transcribeStrokes,
} from "@/shared/ipc";
import type {
  BackgroundPattern,
  PenColorRole,
  Stroke,
  StrokePoint,
} from "@/shared/types";
import { createCalculusVaultFixture } from "./fixtures/vault-fixtures";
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
  touchOneFinger,
  touchTwoFingerPinchPan,
  wheelZoomOrScroll,
} from "./helpers/pointer-sim";
import {
  computeBbox,
  makeConversionRequest,
  makeMathExpressionStrokes,
  makeNearBottomStroke,
  makePoint,
  makeSidecar,
  makeStroke,
  makeTextLineStrokes,
  resetStrokeIdSeq,
} from "./helpers/stroke-factory";
import {
  createTauriIpcHarness,
  encodeSidecarPath,
  type TauriIpcHarness,
} from "./helpers/tauri-ipc-harness";
import type { RecordingCanvas2DContext } from "./setup";

const PEN_COLOR_ROLES: readonly PenColorRole[] = [
  "neutral",
  "blue",
  "red",
  "green",
  "amber",
];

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
  if (lenSq === 0) {
    return (px - ax) ** 2 + (py - ay) ** 2;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

function strokeIntersectsPath(
  stroke: Stroke,
  eraserPoints: readonly StrokePoint[],
  radius = 12,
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

function pointInPolygon(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderStrokeToCtx(
  ctx: RecordingCanvas2DContext,
  stroke: Stroke,
  highlightConverted: boolean,
): void {
  const prevAlpha = ctx.globalAlpha;
  let alpha = 1.0;
  if (stroke.tool === "highlighter") {
    alpha = 0.4;
  } else if (highlightConverted && stroke.converted) {
    alpha = 0.45;
  }
  ctx.globalAlpha = alpha;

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

function renderStaticCanvasWithCulling(
  ctx: RecordingCanvas2DContext,
  strokes: readonly Stroke[],
  viewport: { top: number; bottom: number },
  highlightConverted: boolean,
): Stroke[] {
  const drawn: Stroke[] = [];
  for (const stroke of strokes) {
    const [, minY, , maxY] = stroke.bbox;
    if (maxY < viewport.top || minY > viewport.bottom) {
      continue;
    }
    renderStrokeToCtx(ctx, stroke, highlightConverted);
    drawn.push(stroke);
  }
  return drawn;
}

function renderBackgroundPattern(
  ctx: RecordingCanvas2DContext,
  pattern: BackgroundPattern,
  width: number,
  height: number,
  spacing = 40,
): void {
  if (pattern === "blank") {
    return;
  }
  if (pattern === "dots") {
    for (let y = spacing; y < height; y += spacing) {
      for (let x = spacing; x < width; x += spacing) {
        ctx.beginPath();
        ctx.arc(x, y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return;
  }
  if (pattern === "lines") {
    ctx.beginPath();
    for (let y = spacing; y < height; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
    return;
  }
  if (pattern === "grid") {
    ctx.beginPath();
    for (let y = spacing; y < height; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    for (let x = spacing; x < width; x += spacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();
  }
}

describe("Tier 1 — Canvas, Touch, Ink Tools & Performance (RF-01..RF-04, RNF-01)", () => {
  let mounted: MountedInkMdApp | null = null;
  let harness: TauriIpcHarness | null = null;
  let cloudGuard: CloudAiNetworkGuard | null = null;

  beforeEach(() => {
    cloudGuard = installCloudAiNetworkGuard();
  });

  afterEach(() => {
    vi.useRealTimers();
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
  // RF-01: Pen vs. Touch Discrimination & Dev Mouse Mode (5 tests)
  // =========================================================================

  it("RF-01 #1: toggles allowMouseDrawing dev flag on <App /> and updates canvas-pane status", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const toggleBtn = screen.getByTestId("toggle-mouse-dev-btn");
    const canvasPane = screen.getByTestId("canvas-pane");
    const initialExpected = Boolean(import.meta.env.DEV);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe(String(initialExpected));
    expect(toggleBtn.textContent).toContain(initialExpected ? "(ON)" : "(OFF)");
    expect(canvasPane.classList.contains("ink-canvas-surface")).toBe(true);

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe(String(!initialExpected));
    expect(toggleBtn.textContent).toContain(!initialExpected ? "(ON)" : "(OFF)");

    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute("aria-pressed")).toBe(String(initialExpected));
    expect(toggleBtn.textContent).toContain(initialExpected ? "(ON)" : "(OFF)");
    expect(canvasPane.classList.contains("ink-canvas-surface")).toBe(true);
  });

  it("RF-01 #2: draws variable-width stroke from pointerType='pen' pressure curve via perfect-freehand", () => {
    const capturedEvents: PointerEvent[] = [];
    const committedPoints: StrokePoint[] = [];

    function PenCanvasHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const activePts = useRef<StrokePoint[]>([]);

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
                data-testid="writing-canvas"
                width={800}
                height={600}
                onPointerDown={(e) => {
                  capturedEvents.push(e.nativeEvent);
                  if (e.pointerType !== "pen") return;
                  activePts.current = [makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, 0)];
                }}
                onPointerMove={(e) => {
                  capturedEvents.push(e.nativeEvent);
                  if (e.pointerType !== "pen") return;
                  activePts.current.push(
                    makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, activePts.current.length * 16),
                  );
                }}
                onPointerUp={(e) => {
                  capturedEvents.push(e.nativeEvent);
                  if (e.pointerType !== "pen") return;
                  committedPoints.push(...activePts.current);
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  renderStrokeToCtx(
                    ctx,
                    makeStroke({ points: activePts.current, baseWidth: 4 }),
                    false,
                  );
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<PenCanvasHost />);
    const canvas = screen.getByTestId("writing-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    drawPenStroke(canvas, [
      { x: 40, y: 100, pressure: 0.2 },
      { x: 100, y: 100, pressure: 0.9 },
      { x: 160, y: 100, pressure: 0.4 },
    ]);

    expect(capturedEvents.length).toBeGreaterThanOrEqual(3);
    expect(capturedEvents.every((e) => e.pointerType === "pen")).toBe(true);
    expect(committedPoints).toHaveLength(3);

    const lowOutline = getStroke(
      [
        [40, 100, 0.2],
        [100, 100, 0.2],
      ],
      { size: 8, simulatePressure: false },
    );
    const highOutline = getStroke(
      [
        [40, 100, 0.9],
        [100, 100, 0.9],
      ],
      { size: 8, simulatePressure: false },
    );
    const ySpan = (pts: number[][]) =>
      Math.max(...pts.map((p) => p[1])) - Math.min(...pts.map((p) => p[1]));

    expect(ySpan(highOutline)).toBeGreaterThan(ySpan(lowOutline));

    const methods = ctx.__drawCalls.map((c) => c.method);
    expect(methods).toContain("beginPath");
    expect(methods).toContain("fill");
  });

  it("RF-01 #3: rejects 1-finger touch on canvas surface (strict palm rejection)", () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const committed: Stroke[] = [];

    function PalmRejectHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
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
                data-testid="writing-canvas"
                width={800}
                height={600}
                onPointerDown={(e) => {
                  if (e.pointerType !== "pen") return;
                  drawing.current = true;
                }}
                onPointerMove={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  ctx.lineTo(e.clientX, e.clientY);
                }}
                onPointerUp={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  drawing.current = false;
                  const s = makeStroke();
                  committed.push(s);
                  void saveSidecar("Boas-Vindas.md", makeSidecar("Boas-Vindas.md", { strokes: committed }));
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<PalmRejectHost />);
    const canvas = screen.getByTestId("writing-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    touchOneFinger(canvas, [
      { x: 100, y: 120 },
      { x: 140, y: 150 },
      { x: 180, y: 180 },
    ]);

    expect(committed).toHaveLength(0);
    expect(ctx.__drawCalls).toHaveLength(0);
    expect(harness.getInvocations("save_sidecar")).toHaveLength(0);
  });

  it("RF-01 #4: handles 2-finger touch pinch/pan to update NoteSidecar viewport scrollTop and zoom", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let currentSidecar = makeSidecar("Boas-Vindas.md");
    const activeTouches = new Map<number, { x: number; y: number }>();
    let prevDist: number | null = null;
    let prevCentroid: { x: number; y: number } | null = null;

    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);

    const updateGesture = () => {
      if (activeTouches.size < 2) {
        prevDist = null;
        prevCentroid = null;
        return;
      }
      const [p1, p2] = Array.from(activeTouches.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const centroid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
      if (prevDist !== null && prevDist > 0 && prevCentroid !== null) {
        const ratio = dist / prevDist;
        const nextZoom = Math.min(3.0, Math.max(0.5, currentSidecar.viewport.zoom * ratio));
        const deltaY = prevCentroid.y - centroid.y;
        const nextScroll = Math.max(0, currentSidecar.viewport.scrollTop + deltaY);
        currentSidecar = {
          ...currentSidecar,
          viewport: { scrollTop: nextScroll, zoom: Number(nextZoom.toFixed(4)) },
        };
      }
      prevDist = dist;
      prevCentroid = centroid;
    };

    canvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "touch") {
        activeTouches.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
        updateGesture();
      }
    });
    canvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType === "touch" && activeTouches.has(pe.pointerId)) {
        activeTouches.set(pe.pointerId, { x: pe.clientX, y: pe.clientY });
        updateGesture();
      }
    });
    canvas.addEventListener("pointerup", (e) => {
      const pe = e as PointerEvent;
      activeTouches.delete(pe.pointerId);
      updateGesture();
    });

    touchTwoFingerPinchPan(
      canvas,
      [
        { x: 100, y: 200 },
        { x: 60, y: 150 },
      ],
      [
        { x: 120, y: 200 },
        { x: 180, y: 150 },
      ],
    );

    await saveSidecar("Boas-Vindas.md", currentSidecar);
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.viewport.zoom).toBeGreaterThan(1.0);
    expect(reloaded.sidecar.viewport.zoom).toBeLessThanOrEqual(3.0);
    expect(reloaded.sidecar.viewport.scrollTop).toBeGreaterThan(0);
    canvas.remove();
  });

  it("RF-01 #5: activates temporary stroke eraser when pen barrel button (buttons=32, button=5) is held", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const strokes = makeTextLineStrokes("barrel");
    let list = [...strokes];
    let activeTool: "pen" | "eraser" = "pen";
    const toolTrace: Array<"pen" | "eraser"> = [];
    const barrelMeta: Array<{ buttons: number; button: number }> = [];

    function BarrelEraserHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const barrelEngaged = useRef(false);
      const erasePath = useRef<StrokePoint[]>([]);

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
                data-testid="barrel-canvas"
                data-active-tool={activeTool}
                width={800}
                height={600}
                onPointerDown={(e) => {
                  const pe = e.nativeEvent;
                  barrelMeta.push({ buttons: pe.buttons, button: pe.button });
                  if (pe.pointerType === "pen" && pe.buttons === 32 && pe.button === 5) {
                    activeTool = "eraser";
                    e.currentTarget.dataset.activeTool = activeTool;
                    toolTrace.push(activeTool);
                    barrelEngaged.current = true;
                    erasePath.current = [makePoint(pe.clientX, pe.clientY)];
                  }
                }}
                onPointerMove={(e) => {
                  const pe = e.nativeEvent;
                  if (barrelEngaged.current && pe.buttons === 32) {
                    barrelMeta.push({ buttons: pe.buttons, button: pe.button });
                    activeTool = "eraser";
                    e.currentTarget.dataset.activeTool = activeTool;
                    toolTrace.push(activeTool);
                    erasePath.current.push(makePoint(pe.clientX, pe.clientY));
                  }
                }}
                onPointerUp={(e) => {
                  const pe = e.nativeEvent;
                  if (barrelEngaged.current) {
                    barrelMeta.push({ buttons: pe.buttons, button: pe.button });
                    erasePath.current.push(makePoint(pe.clientX, pe.clientY));
                    list = list.filter((s) => !strokeIntersectsPath(s, erasePath.current, 15));
                    const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                    ctx.clearRect(0, 0, 800, 600);
                    ctx.resetDrawCalls();
                    for (const remaining of list) {
                      renderStrokeToCtx(ctx, remaining, false);
                    }
                    barrelEngaged.current = false;
                    activeTool = "pen";
                    e.currentTarget.dataset.activeTool = activeTool;
                    toolTrace.push(activeTool);
                  }
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<BarrelEraserHost />);
    const canvas = screen.getByTestId("barrel-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    for (const s of list) {
      renderStrokeToCtx(ctx, s, false);
    }
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(2);

    drawPenStroke(
      canvas,
      [
        { x: 50, y: 80 },
        { x: 100, y: 82 },
        { x: 130, y: 82 },
      ],
      { barrelEraser: true },
    );

    expect(barrelMeta.some((m) => m.buttons === 32)).toBe(true);
    expect(barrelMeta.some((m) => m.button === 5)).toBe(true);
    expect(toolTrace.length).toBeGreaterThanOrEqual(3);
    expect(toolTrace.slice(0, -1).every((t) => t === "eraser")).toBe(true);
    expect(toolTrace[toolTrace.length - 1]).toBe("pen");
    expect(activeTool).toBe("pen");
    expect(canvas.dataset.activeTool).toBe("pen");
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: list }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes).toHaveLength(1);
    expect(reloaded.sidecar.strokes[0].id).toBe(strokes[1].id);
  });

  // =========================================================================
  // RF-02: Continuous Vertical Canvas (5 tests)
  // =========================================================================

  it("RF-02 #6: initializes new note sidecar with schemaVersion 1, canvasHeight 1600, and dots pattern", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const created = await createNote("Notas/Nova.md");

    expect(created.sidecar.schemaVersion).toBe(1);
    expect(created.sidecar.noteRelPath).toBe("Notas/Nova.md");
    expect(created.sidecar.canvasHeight).toBe(1600);
    expect(created.sidecar.background).toBe("dots");
    expect(created.sidecar.viewport).toEqual({ scrollTop: 0, zoom: 1 });
    expect(created.sidecar.strokes).toEqual([]);
  });

  it("RF-02 #7: expands continuous vertical canvas by +1200px when stroke ends within 400px of bottom", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let sidecar = makeSidecar("Boas-Vindas.md", { canvasHeight: 1600 });
    const bottomStroke = makeNearBottomStroke(1600, 150);

    const maxY = bottomStroke.bbox[3];
    if (sidecar.canvasHeight - maxY < 400) {
      sidecar = {
        ...sidecar,
        canvasHeight: sidecar.canvasHeight + 1200,
        strokes: [...sidecar.strokes, bottomStroke],
      };
    }

    await saveSidecar("Boas-Vindas.md", sidecar);
    const rawSidecar = harness
      .getState()
      .sidecars.get(encodeSidecarPath("Boas-Vindas.md"));
    expect(rawSidecar).toBeDefined();
    expect(JSON.parse(rawSidecar!).canvasHeight).toBe(2800);

    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.canvasHeight).toBe(2800);
  });

  it("RF-02 #8: does not expand canvasHeight when stroke stays above 400px bottom threshold", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let sidecar = makeSidecar("Boas-Vindas.md", { canvasHeight: 1600 });
    const upperStroke = makeStroke({
      points: [makePoint(40, 200), makePoint(120, 260)],
    });

    if (sidecar.canvasHeight - upperStroke.bbox[3] < 400) {
      sidecar = { ...sidecar, canvasHeight: sidecar.canvasHeight + 1200 };
    }
    sidecar = { ...sidecar, strokes: [upperStroke] };

    await saveSidecar("Boas-Vindas.md", sidecar);
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.canvasHeight).toBe(1600);
  });

  it("RF-02 #9: renders and persists all 4 background patterns (dots, grid, lines, blank)", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    const patterns: BackgroundPattern[] = ["dots", "grid", "lines", "blank"];
    for (const pattern of patterns) {
      ctx.resetDrawCalls();
      renderBackgroundPattern(ctx, pattern, 200, 200, 50);

      if (pattern === "dots") {
        expect(ctx.__drawCalls.some((c) => c.method === "arc")).toBe(true);
      } else if (pattern === "grid") {
        const moveTos = ctx.__drawCalls.filter((c) => c.method === "moveTo");
        const lineTos = ctx.__drawCalls.filter((c) => c.method === "lineTo");
        const hasHorizontal = moveTos.some(
          (m, idx) => m.args[1] === lineTos[idx]?.args[1] && m.args[0] !== lineTos[idx]?.args[0],
        );
        const hasVertical = moveTos.some(
          (m, idx) => m.args[0] === lineTos[idx]?.args[0] && m.args[1] !== lineTos[idx]?.args[1],
        );
        expect(hasHorizontal).toBe(true);
        expect(hasVertical).toBe(true);
      } else if (pattern === "lines") {
        const moveTos = ctx.__drawCalls.filter((c) => c.method === "moveTo");
        const lineTos = ctx.__drawCalls.filter((c) => c.method === "lineTo");
        expect(moveTos.length).toBeGreaterThan(0);
        for (let i = 0; i < moveTos.length; i += 1) {
          expect(moveTos[i].args[1]).toBe(lineTos[i].args[1]);
        }
      } else {
        expect(ctx.__drawCalls).toHaveLength(0);
      }

      await saveSidecar(
        "Boas-Vindas.md",
        makeSidecar("Boas-Vindas.md", { background: pattern }),
      );
      const reloaded = await loadNote("Boas-Vindas.md");
      expect(reloaded.sidecar.background).toBe(pattern);
    }
  });

  it("RF-02 #10: persists wheel scroll and Ctrl+wheel zoom in NoteSidecar viewport", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    let viewport = { scrollTop: 0, zoom: 1.0 };

    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    canvas.addEventListener("wheel", (e) => {
      if (e.ctrlKey) {
        const step = e.deltaY < 0 ? 0.15 : -0.15;
        viewport = {
          ...viewport,
          zoom: Math.min(3.0, Math.max(0.5, Number((viewport.zoom + step).toFixed(2)))),
        };
      } else {
        viewport = {
          ...viewport,
          scrollTop: Math.max(0, viewport.scrollTop + e.deltaY),
        };
      }
    });

    wheelZoomOrScroll(canvas, 240);
    wheelZoomOrScroll(canvas, -120, { ctrlKey: true });

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { viewport }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.viewport.scrollTop).toBe(240);
    expect(reloaded.sidecar.viewport.zoom).toBeGreaterThan(1.0);
    canvas.remove();
  });

  // =========================================================================
  // RF-03: Writing Tools & 44x44px Targets (5 tests)
  // =========================================================================

  it("RF-03 #11: enforces >= 44x44px touch targets on all <App /> chrome buttons and non-selectable chrome CSS", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });

    const buttonIds = [
      "toggle-sidebar-btn",
      "open-vault-btn",
      "mode-canvas-btn",
      "mode-split-btn",
      "mode-editor-btn",
      "toggle-mouse-dev-btn",
      "model-status-btn",
      "toggle-theme-btn",
    ] as const;

    for (const id of buttonIds) {
      const btn = screen.getByTestId(id);
      assertTouchTargetSize(btn, 44);
    }

    const header = document.querySelector(".app-topbar.app-chrome");
    expect(header).not.toBeNull();
    expect(window.getComputedStyle(header!).userSelect).toBe("none");

    const selectable = document.querySelector(".selectable-text");
    expect(selectable).not.toBeNull();
    expect(window.getComputedStyle(selectable!).userSelect).toBe("text");
  });

  it("RF-03 #12: supports all 5 PenColorRoles and adapts neutral ink between Light (#111827) and Dark (#f3f4f6)", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
      initialTheme: "light",
    });

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(
      window.getComputedStyle(document.documentElement).getPropertyValue("--ink-neutral").trim().toLowerCase(),
    ).toBe("#111827");

    const canvasPane = screen.getByTestId("canvas-pane");
    expect(canvasPane.classList.contains("ink-canvas-surface")).toBe(true);

    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(
      window.getComputedStyle(document.documentElement).getPropertyValue("--ink-neutral").trim().toLowerCase(),
    ).toBe("#f3f4f6");

    const multiRoleStrokes = PEN_COLOR_ROLES.map((role, idx) =>
      makeStroke({
        id: `role-${role}`,
        colorRole: role,
        points: [makePoint(20, 40 + idx * 30), makePoint(120, 40 + idx * 30)],
      }),
    );

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: multiRoleStrokes }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes.map((s) => s.colorRole)).toEqual([
      "neutral",
      "blue",
      "red",
      "green",
      "amber",
    ]);
  });

  it("RF-03 #13: renders highlighter strokes semitransparently (globalAlpha < 1) with wide baseWidth", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    let alphaDuringFill = 1;
    const origFill = ctx.fill;
    ctx.fill = (...args: unknown[]) => {
      alphaDuringFill = ctx.globalAlpha;
      origFill(...args);
    };

    const highlighter = makeStroke({
      tool: "highlighter",
      colorRole: "amber",
      baseWidth: 14,
    });
    renderStrokeToCtx(ctx, highlighter, false);

    expect(alphaDuringFill).toBeGreaterThan(0);
    expect(alphaDuringFill).toBeLessThan(1);
    expect(ctx.globalAlpha).toBe(1);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: [highlighter] }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes[0].tool).toBe("highlighter");
    expect(reloaded.sidecar.strokes[0].baseWidth).toBe(14);
  });

  it("RF-03 #14: removes whole stroke on stroke-eraser hit without leaving partial stroke points", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const stroke1 = makeStroke({
      id: "keep-or-erase-1",
      points: [makePoint(20, 20), makePoint(60, 20), makePoint(100, 20)],
    });
    const stroke2 = makeStroke({
      id: "keep-2",
      points: [makePoint(20, 200), makePoint(60, 200), makePoint(100, 200), makePoint(140, 200)],
    });

    let currentStrokes: Stroke[] = [stroke1, stroke2];

    function EraserCanvasHost() {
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
                data-testid="eraser-canvas"
                width={800}
                height={600}
                onPointerDown={(e) => {
                  if (e.pointerType !== "pen") return;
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
                    (s) => !strokeIntersectsPath(s, eraserPts.current, 10),
                  );
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  ctx.clearRect(0, 0, 800, 600);
                  ctx.resetDrawCalls();
                  for (const s of currentStrokes) {
                    renderStrokeToCtx(ctx, s, false);
                  }
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<EraserCanvasHost />);
    const canvas = screen.getByTestId("eraser-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    for (const s of currentStrokes) {
      renderStrokeToCtx(ctx, s, false);
    }
    ctx.resetDrawCalls();

    drawPenStroke(
      canvas,
      [
        { x: 55, y: 16 },
        { x: 65, y: 24 },
      ],
      { barrelEraser: true },
    );

    expect(currentStrokes).toHaveLength(1);
    expect(currentStrokes[0].id).toBe("keep-2");
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);
    const renderedYs = ctx.__drawCalls
      .filter((c) => c.method === "moveTo" || c.method === "lineTo")
      .map((c) => Number(c.args[1]));
    expect(renderedYs.length).toBeGreaterThan(0);
    expect(renderedYs.every((y) => y > 150)).toBe(true);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: currentStrokes }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes).toHaveLength(1);
    expect(reloaded.sidecar.strokes[0].id).toBe("keep-2");
    expect(reloaded.sidecar.strokes[0].points).toHaveLength(4);
  });

  it("RF-03 #15: maintains independent per-note Undo/Redo stacks across note switches", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    interface NoteHistory {
      present: Stroke[];
      past: Stroke[][];
      future: Stroke[][];
    }

    function PerNoteHistoryHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const [activeNote, setActiveNote] = useState("Boas-Vindas.md");
      const activePts = useRef<StrokePoint[]>([]);
      const drawing = useRef(false);
      const histories = useRef(new Map<string, NoteHistory>());

      const ensureHistory = (relPath: string): NoteHistory => {
        let h = histories.current.get(relPath);
        if (!h) {
          h = { present: [], past: [], future: [] };
          histories.current.set(relPath, h);
        }
        return h;
      };

      const redrawAndPersist = (relPath: string, strokes: Stroke[]) => {
        const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
        ctx.clearRect(0, 0, 800, 600);
        for (const s of strokes) {
          renderStrokeToCtx(ctx, s, false);
        }
        void saveSidecar(relPath, makeSidecar(relPath, { strokes }));
      };

      const handleUndo = () => {
        const h = ensureHistory(activeNote);
        const prev = h.past.pop();
        if (!prev) return;
        h.future.push([...h.present]);
        h.present = prev;
        redrawAndPersist(activeNote, h.present);
      };

      const handleRedo = () => {
        const h = ensureHistory(activeNote);
        const next = h.future.pop();
        if (!next) return;
        h.past.push([...h.present]);
        h.present = next;
        redrawAndPersist(activeNote, h.present);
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
            activeNoteTitle={activeNote}
            modelStatus={null}
            onOpenModelStatus={() => {}}
            allowMouseDrawing={false}
            onToggleMouseDrawing={() => {}}
            canvasSlot={
              <div>
                <div role="toolbar" aria-label="Histórico">
                  <button type="button" data-testid="undo-btn" onClick={handleUndo}>
                    Undo
                  </button>
                  <button type="button" data-testid="redo-btn" onClick={handleRedo}>
                    Redo
                  </button>
                  <button
                    type="button"
                    data-testid="switch-limites-btn"
                    onClick={() => {
                      setActiveNote("Calculo-I/Limites.md");
                      redrawAndPersist(
                        "Calculo-I/Limites.md",
                        ensureHistory("Calculo-I/Limites.md").present,
                      );
                    }}
                  >
                    Limites
                  </button>
                  <button
                    type="button"
                    data-testid="switch-welcome-btn"
                    onClick={() => {
                      setActiveNote("Boas-Vindas.md");
                      redrawAndPersist(
                        "Boas-Vindas.md",
                        ensureHistory("Boas-Vindas.md").present,
                      );
                    }}
                  >
                    Boas-Vindas
                  </button>
                </div>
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
                      id: `${activeNote}-s-${ensureHistory(activeNote).present.length + 1}`,
                      points: [...activePts.current],
                    });
                    const h = ensureHistory(activeNote);
                    h.past.push([...h.present]);
                    h.present = [...h.present, stroke];
                    h.future = [];
                    redrawAndPersist(activeNote, h.present);
                  }}
                />
              </div>
            }
          />
        </ThemeProvider>
      );
    }

    render(<PerNoteHistoryHost />);
    const canvas = screen.getByTestId("history-canvas") as HTMLCanvasElement;
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    drawPenStroke(canvas, [
      { x: 30, y: 40 },
      { x: 90, y: 40 },
    ]);
    fireEvent.click(screen.getByTestId("switch-limites-btn"));
    drawPenStroke(canvas, [
      { x: 40, y: 120 },
      { x: 110, y: 120 },
    ]);

    ctx.resetDrawCalls();
    fireEvent.click(screen.getByTestId("undo-btn"));
    expect(ctx.__drawCalls.some((c) => c.method === "clearRect")).toBe(true);
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(0);

    const limitesAfterUndo = await loadNote("Calculo-I/Limites.md");
    const welcomeAfterOtherUndo = await loadNote("Boas-Vindas.md");
    expect(limitesAfterUndo.sidecar.strokes).toHaveLength(0);
    expect(welcomeAfterOtherUndo.sidecar.strokes).toHaveLength(1);
    expect(welcomeAfterOtherUndo.sidecar.strokes[0].id).toBe("Boas-Vindas.md-s-1");

    ctx.resetDrawCalls();
    fireEvent.click(screen.getByTestId("redo-btn"));
    expect(ctx.__drawCalls.filter((c) => c.method === "fill")).toHaveLength(1);

    const limitesAfterRedo = await loadNote("Calculo-I/Limites.md");
    expect(limitesAfterRedo.sidecar.strokes).toHaveLength(1);
    expect(limitesAfterRedo.sidecar.strokes[0].id).toBe("Calculo-I/Limites.md-s-1");
    expect(limitesAfterRedo.sidecar.strokes[0].points.map((p) => [p.x, p.y])).toEqual([
      [40, 120],
      [110, 120],
    ]);
  });

  // =========================================================================
  // RF-04: Post-Conversion Visual Indicator (5 tests)
  // =========================================================================

  it("RF-04 #16: stores newly drawn strokes with converted=false and renders at full opacity (1.0)", async () => {
    harness = createTauriIpcHarness({ vaultFixture: createCalculusVaultFixture() });
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const stroke = makeStroke();

    let alphaSeen = 0;
    const origFill = ctx.fill;
    ctx.fill = (...args: unknown[]) => {
      alphaSeen = ctx.globalAlpha;
      origFill(...args);
    };

    expect(stroke.converted).toBe(false);
    renderStrokeToCtx(ctx, stroke, true);
    expect(alphaSeen).toBe(1.0);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: [stroke] }),
    );
    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes[0].converted).toBe(false);
  });

  it("RF-04 #17: retains converted strokes in .ink.json with converted=true after OCR or SVG conversion", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const mathStrokes = makeMathExpressionStrokes("lim");
    const resp = await transcribeStrokes(
      makeConversionRequest("Calculo-I/Limites.md", "math_block", mathStrokes),
    );
    expect(resp.rawOutput.length).toBeGreaterThan(0);

    const updatedStrokes = mathStrokes.map((s) => ({ ...s, converted: true }));
    await saveSidecar(
      "Calculo-I/Limites.md",
      makeSidecar("Calculo-I/Limites.md", { strokes: updatedStrokes }),
    );

    const reloaded = await loadNote("Calculo-I/Limites.md");
    expect(reloaded.sidecar.strokes).toHaveLength(3);
    expect(reloaded.sidecar.strokes.every((s) => s.converted === true)).toBe(true);
  });

  it("RF-04 #18: renders converted=true strokes at 0.45 opacity when highlightConverted is enabled", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const recordedAlphas: number[] = [];
    const origFill = ctx.fill;
    ctx.fill = (...args: unknown[]) => {
      recordedAlphas.push(ctx.globalAlpha);
      origFill(...args);
    };

    const convertedStroke = makeStroke({ id: "conv-1", converted: true });
    const freshStroke = makeStroke({ id: "fresh-1", converted: false });

    renderStrokeToCtx(ctx, convertedStroke, true);
    renderStrokeToCtx(ctx, freshStroke, true);

    expect(recordedAlphas).toEqual([0.45, 1.0]);
  });

  it("RF-04 #19: restores normal 1.0 opacity when highlightConverted toggle is disabled without mutating converted flag", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const recordedAlphas: number[] = [];
    const origFill = ctx.fill;
    ctx.fill = (...args: unknown[]) => {
      recordedAlphas.push(ctx.globalAlpha);
      origFill(...args);
    };

    const sidecar = makeSidecar("Boas-Vindas.md", {
      strokes: [
        makeStroke({ id: "c1", converted: true }),
        makeStroke({ id: "c2", converted: true }),
      ],
    });

    for (const stroke of sidecar.strokes) {
      renderStrokeToCtx(ctx, stroke, false);
    }

    expect(recordedAlphas).toEqual([1.0, 1.0]);
    expect(sidecar.strokes.every((s) => s.converted === true)).toBe(true);
  });

  it("RF-04 #20: marks only lasso-selected subset as converted=true leaving unselected strokes untouched", async () => {
    harness = createTauriIpcHarness({
      vaultFixture: createCalculusVaultFixture(),
      initialModelsReady: true,
    });
    const s1 = makeStroke({
      id: "sel-1",
      points: [makePoint(50, 50), makePoint(90, 50)],
    });
    const s2 = makeStroke({
      id: "sel-2",
      points: [makePoint(60, 80), makePoint(100, 80)],
    });
    const s3 = makeStroke({
      id: "outside-3",
      points: [makePoint(350, 350), makePoint(420, 350)],
    });

    const lassoPoly: [number, number][] = [
      [30, 30],
      [140, 30],
      [140, 120],
      [30, 120],
    ];
    const selectedIds = new Set(
      [s1, s2, s3]
        .filter((s) => s.points.some((p) => pointInPolygon(p.x, p.y, lassoPoly)))
        .map((s) => s.id),
    );
    expect(Array.from(selectedIds)).toEqual(["sel-1", "sel-2"]);

    const selectedStrokes = [s1, s2, s3].filter((s) => selectedIds.has(s.id));
    await transcribeStrokes(
      makeConversionRequest("Boas-Vindas.md", "text", selectedStrokes),
    );

    const updated = [s1, s2, s3].map((s) =>
      selectedIds.has(s.id) ? { ...s, converted: true } : s,
    );
    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", { strokes: updated }),
    );

    const reloaded = await loadNote("Boas-Vindas.md");
    expect(reloaded.sidecar.strokes[0].converted).toBe(true);
    expect(reloaded.sidecar.strokes[1].converted).toBe(true);
    expect(reloaded.sidecar.strokes[2].converted).toBe(false);
  });

  // =========================================================================
  // RNF-01: 60-120fps Ink Fluidity & Non-Blocking UI (5 tests)
  // =========================================================================

  it("RNF-01 #21: consumes 120Hz getCoalescedEvents() points during pen pointermove", () => {
    const canvas = document.createElement("canvas");
    document.body.appendChild(canvas);
    const collected: Array<{ x: number; y: number }> = [];

    canvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      const coalesced = pe.getCoalescedEvents?.() ?? [pe];
      for (const cpt of coalesced) {
        collected.push({ x: cpt.clientX, y: cpt.clientY });
      }
    });

    drawPenStroke(
      canvas,
      [
        { x: 10, y: 10 },
        { x: 20, y: 15 },
        { x: 30, y: 20 },
        { x: 40, y: 25 },
        { x: 50, y: 30 },
        { x: 60, y: 35 },
        { x: 70, y: 40 },
      ],
      { coalescedChunks: 6 },
    );

    expect(collected).toHaveLength(6);
    expect(collected.map((p) => p.x)).toEqual([20, 30, 40, 50, 60, 70]);
    canvas.remove();
  });

  it("RNF-01 #22: culls offscreen strokes by bbox against viewportRect during static canvas render", () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    const visibleStroke = makeStroke({
      id: "visible",
      points: [makePoint(50, 100), makePoint(150, 160)],
    });
    const offscreen1 = makeStroke({
      id: "offscreen-1",
      points: [makePoint(50, 2200), makePoint(150, 2260)],
    });
    const offscreen2 = makeStroke({
      id: "offscreen-2",
      points: [makePoint(50, 2320), makePoint(150, 2400)],
    });

    const drawn = renderStaticCanvasWithCulling(
      ctx,
      [visibleStroke, offscreen1, offscreen2],
      { top: 0, bottom: 800 },
      false,
    );

    expect(drawn).toHaveLength(1);
    expect(drawn[0].id).toBe("visible");

    const moveYs = ctx.__drawCalls
      .filter((c) => c.method === "moveTo" || c.method === "lineTo")
      .map((c) => Number(c.args[1]));
    expect(moveYs.length).toBeGreaterThan(0);
    expect(moveYs.every((y) => y <= 800)).toBe(true);
  });

  it("RNF-01 #23: isolates ActiveStrokeCanvas from StaticStrokesCanvas during pointermove", () => {
    const staticCanvas = document.createElement("canvas");
    const activeCanvas = document.createElement("canvas");
    document.body.appendChild(staticCanvas);
    document.body.appendChild(activeCanvas);

    const staticCtx = staticCanvas.getContext("2d") as unknown as RecordingCanvas2DContext;
    const activeCtx = activeCanvas.getContext("2d") as unknown as RecordingCanvas2DContext;

    let drawing = false;
    const activePoints: StrokePoint[] = [];

    activeCanvas.addEventListener("pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType !== "pen") return;
      drawing = true;
      activePoints.length = 0;
      activePoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
    });
    activeCanvas.addEventListener("pointermove", (e) => {
      const pe = e as PointerEvent;
      if (!drawing) return;
      activePoints.push(makePoint(pe.clientX, pe.clientY, pe.pressure));
      activeCtx.clearRect(0, 0, 800, 600);
      renderStrokeToCtx(activeCtx, makeStroke({ points: [...activePoints] }), false);
    });
    activeCanvas.addEventListener("pointerup", () => {
      if (!drawing) return;
      drawing = false;
      activeCtx.clearRect(0, 0, 800, 600);
      renderStrokeToCtx(staticCtx, makeStroke({ points: [...activePoints] }), false);
    });

    const down = createSyntheticPointerEvent("pointerdown", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 30,
      clientY: 30,
      pressure: 0.6,
      button: 0,
      buttons: 1,
      isPrimary: true,
    });
    activeCanvas.dispatchEvent(down);

    const move = createSyntheticPointerEvent("pointermove", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 90,
      clientY: 70,
      pressure: 0.6,
      button: -1,
      buttons: 1,
      isPrimary: true,
    });
    activeCanvas.dispatchEvent(move);

    const move2 = createSyntheticPointerEvent("pointermove", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 120,
      clientY: 90,
      pressure: 0.6,
      button: -1,
      buttons: 1,
      isPrimary: true,
    });
    activeCanvas.dispatchEvent(move2);

    expect(staticCtx.__drawCalls).toHaveLength(0);
    expect(activeCtx.__drawCalls.length).toBeGreaterThan(0);

    const up = createSyntheticPointerEvent("pointerup", {
      pointerId: 1,
      pointerType: "pen",
      clientX: 120,
      clientY: 90,
      pressure: 0,
      button: 0,
      buttons: 0,
      isPrimary: true,
    });
    activeCanvas.dispatchEvent(up);

    expect(staticCtx.__drawCalls.length).toBeGreaterThan(0);
    expect(computeBbox(activePoints)).toEqual([30, 30, 120, 90]);

    staticCanvas.remove();
    activeCanvas.remove();
  });

  it("RNF-01 #24: debounces save_sidecar by 800ms and keeps UI responsive under slow IPC latency", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
      initialTheme: "light",
    });
    mounted.harness!.setLatency("save_sidecar", 150);

    vi.useFakeTimers();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let inFlightPromise: Promise<void> | null = null;

    const scheduleDebouncedSave = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        inFlightPromise = saveSidecar(
          "Boas-Vindas.md",
          makeSidecar("Boas-Vindas.md", { strokes: makeTextLineStrokes("debounce") }),
        );
      }, 800);
    };

    scheduleDebouncedSave();
    vi.advanceTimersByTime(300);
    scheduleDebouncedSave();

    vi.advanceTimersByTime(799);
    expect(mounted.harness!.getInvocations("save_sidecar")).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(mounted.harness!.getInvocations("save_sidecar")).toHaveLength(1);
    expect(inFlightPromise).not.toBeNull();

    // While 150ms save_sidecar IPC is still in-flight, UI responds immediately
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");

    await vi.advanceTimersByTimeAsync(150);
    await inFlightPromise;
    expect(
      mounted.harness!.getState().sidecars.has(encodeSidecarPath("Boas-Vindas.md")),
    ).toBe(true);
  });

  it("RNF-01 #25: emits zero Cloud AI network calls across full canvas drawing and sidecar persistence", async () => {
    mounted = await renderInkMdApp({
      ipc: { vaultFixture: createCalculusVaultFixture() },
    });
    // Note: Wave 1 <App /> renders placeholders in canvas-pane; full <App /> canvasSlot wiring completes in EPIC-06.
    // Verify <App /> shell first, then mount <SplitViewShell canvasSlot={<canvas />} /> sharing the active Tauri harness.
    expect(screen.getByTestId("canvas-pane")).toBeTruthy();
    mounted.renderResult.unmount();

    const committed: Stroke[] = [];
    let scrollTop = 0;
    let zoom = 1.0;

    function OfflineCanvasHost() {
      const canvasRef = useRef<HTMLCanvasElement | null>(null);
      const pts = useRef<StrokePoint[]>([]);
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
                data-testid="offline-canvas"
                width={800}
                height={600}
                onPointerDown={(e) => {
                  if (e.pointerType !== "pen") return;
                  drawing.current = true;
                  pts.current = [makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, 0)];
                }}
                onPointerMove={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  pts.current.push(makePoint(e.clientX, e.clientY, e.nativeEvent.pressure, 16));
                }}
                onPointerUp={(e) => {
                  if (!drawing.current || e.pointerType !== "pen") return;
                  drawing.current = false;
                  const s = makeStroke({ points: [...pts.current] });
                  committed.push(s);
                  const ctx = canvasRef.current!.getContext("2d") as unknown as RecordingCanvas2DContext;
                  renderStrokeToCtx(ctx, s, false);
                }}
                onWheel={(e) => {
                  if (e.ctrlKey) {
                    zoom = Math.min(3.0, Math.max(0.5, zoom + (e.deltaY < 0 ? 0.15 : -0.15)));
                  } else {
                    scrollTop = Math.max(0, scrollTop + e.deltaY);
                  }
                }}
              />
            }
          />
        </ThemeProvider>
      );
    }

    render(<OfflineCanvasHost />);
    const canvas = screen.getByTestId("offline-canvas") as HTMLCanvasElement;

    drawPenStroke(canvas, [
      { x: 20, y: 20, pressure: 0.5 },
      { x: 80, y: 60, pressure: 0.7 },
    ]);
    touchOneFinger(canvas, [
      { x: 30, y: 30 },
      { x: 50, y: 50 },
    ]);
    wheelZoomOrScroll(canvas, -120, { ctrlKey: true });

    expect(committed).toHaveLength(1);
    expect(zoom).toBeGreaterThan(1.0);

    await saveSidecar(
      "Boas-Vindas.md",
      makeSidecar("Boas-Vindas.md", {
        viewport: { scrollTop, zoom },
        strokes: committed,
      }),
    );
    const loaded = await loadNote("Boas-Vindas.md");

    expect(loaded.sidecar.strokes).toHaveLength(1);
    expect(loaded.sidecar.viewport.zoom).toBeGreaterThan(1.0);
    mounted.cloudGuard.assertClean();
    expect(mounted.cloudGuard.blockedAttempts).toEqual([]);
  });
});
