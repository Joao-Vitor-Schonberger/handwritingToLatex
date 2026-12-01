import { describe, expect, it } from "vitest";
import type { Stroke } from "../../shared/types";
import {
  HIGHLIGHTER_OPACITY,
  PEN_COLOR_HEX,
  SVG_EXPORT_PADDING,
  resolveStrokeCanvasColor,
  strokesToAdaptiveSvg,
} from "./index";

function makeStroke(overrides: Partial<Stroke> = {}): Stroke {
  const points = overrides.points ?? [
    { x: 500, y: 800, pressure: 0.6, t: 0 },
    { x: 540, y: 820, pressure: 0.7, t: 16 },
    { x: 590, y: 850, pressure: 0.5, t: 32 },
  ];
  return {
    id: overrides.id ?? "s-1",
    tool: overrides.tool ?? "pen",
    colorRole: overrides.colorRole ?? "neutral",
    baseWidth: overrides.baseWidth ?? 2.5,
    points,
    bbox: overrides.bbox ?? [500, 800, 590, 850],
    converted: overrides.converted ?? false,
  };
}

function parseSvg(svg: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const parseErrors = doc.getElementsByTagName("parsererror");
  expect(parseErrors.length).toBe(0);
  const root = doc.documentElement;
  expect(root.tagName.toLowerCase()).toBe("svg");
  return root as unknown as SVGSVGElement;
}

describe("strokesToAdaptiveSvg", () => {
  it("returns a valid empty 24x24 SVG when strokes array is empty", () => {
    const svg = strokesToAdaptiveSvg([]);
    const root = parseSvg(svg);
    expect(root.getAttribute("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(root.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(root.getAttribute("width")).toBe("24");
    expect(root.getAttribute("height")).toBe("24");
    expect(root.querySelectorAll("path").length).toBe(0);
  });

  it("maps neutral strokes to currentColor without hardcoding light/dark hex", () => {
    const svg = strokesToAdaptiveSvg([makeStroke({ colorRole: "neutral" })]);
    const root = parseSvg(svg);
    const paths = root.querySelectorAll("path");
    expect(paths.length).toBe(1);
    expect(paths[0].getAttribute("fill")).toBe("currentColor");
    expect(svg.toLowerCase()).not.toContain("#111827");
    expect(svg.toLowerCase()).not.toContain("#f3f4f6");
  });

  it("maps explicit color roles to semantic hex values", () => {
    const roles = ["blue", "red", "green", "amber"] as const;
    const strokes = roles.map((role, idx) =>
      makeStroke({
        id: `s-${role}`,
        colorRole: role,
        points: [
          { x: 10 + idx * 40, y: 10, pressure: 0.5, t: 0 },
          { x: 30 + idx * 40, y: 40, pressure: 0.5, t: 10 },
        ],
      }),
    );

    const svg = strokesToAdaptiveSvg(strokes);
    const root = parseSvg(svg);
    const paths = root.querySelectorAll("path");
    expect(paths.length).toBe(4);
    roles.forEach((role, idx) => {
      expect(paths[idx].getAttribute("fill")).toBe(PEN_COLOR_HEX[role]);
      expect(paths[idx].getAttribute("fill")).not.toBe("currentColor");
    });
  });

  it("applies fill-opacity=0.35 for highlighter strokes", () => {
    const svg = strokesToAdaptiveSvg([
      makeStroke({ tool: "highlighter", colorRole: "amber", baseWidth: 14 }),
    ]);
    const root = parseSvg(svg);
    const path = root.querySelector("path")!;
    expect(path.getAttribute("fill-opacity")).toBe(String(HIGHLIGHTER_OPACITY));
    expect(path.getAttribute("fill")).toBe(PEN_COLOR_HEX.amber);
  });

  it("translates coordinates by (-minX + 12, -minY + 12) and sets matching viewBox", () => {
    const svg = strokesToAdaptiveSvg([
      makeStroke({
        points: [
          { x: 1000, y: 2000, pressure: 0.6, t: 0 },
          { x: 1120, y: 2080, pressure: 0.6, t: 20 },
        ],
      }),
    ]);

    const root = parseSvg(svg);
    const viewBox = root.getAttribute("viewBox")!;
    const [vx, vy, vw, vh] = viewBox.split(" ").map(Number);
    expect(vx).toBe(0);
    expect(vy).toBe(0);
    expect(Number(root.getAttribute("width"))).toBe(vw);
    expect(Number(root.getAttribute("height"))).toBe(vh);
    expect(vw).toBeGreaterThan(120 + SVG_EXPORT_PADDING * 2 - 5);
    expect(vh).toBeGreaterThan(80 + SVG_EXPORT_PADDING * 2 - 5);

    const d = root.querySelector("path")!.getAttribute("d")!;
    const coords = d.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    expect(coords.length).toBeGreaterThan(4);
    for (let i = 0; i < coords.length; i += 2) {
      const x = coords[i];
      const y = coords[i + 1];
      expect(x).toBeGreaterThanOrEqual(SVG_EXPORT_PADDING - 0.1);
      expect(x).toBeLessThanOrEqual(vw - SVG_EXPORT_PADDING + 0.1);
      expect(y).toBeGreaterThanOrEqual(SVG_EXPORT_PADDING - 0.1);
      expect(y).toBeLessThanOrEqual(vh - SVG_EXPORT_PADDING + 0.1);
    }
  });

  it("renders a valid closed path for a single-point tap stroke", () => {
    const svg = strokesToAdaptiveSvg([
      makeStroke({
        points: [{ x: 200, y: 300, pressure: 0.5, t: 0 }],
        bbox: [200, 300, 200, 300],
      }),
    ]);
    const root = parseSvg(svg);
    const path = root.querySelector("path");
    expect(path).not.toBeNull();
    expect(path!.getAttribute("d")).toContain("M ");
    expect(path!.getAttribute("d")).toContain("Z");
  });

  it("resolves neutral canvas ink according to light/dark theme", () => {
    expect(resolveStrokeCanvasColor("neutral", "light")).toBe("#111827");
    expect(resolveStrokeCanvasColor("neutral", "dark")).toBe("#f3f4f6");
  });
});
