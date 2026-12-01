import { describe, expect, it } from "vitest";
import { computeFloatingMenuPosition } from "../floatingMenuPosition";

describe("computeFloatingMenuPosition", () => {
  const container = { width: 800, height: 600 };
  const menu = { width: 420, height: 56 };
  const camera = { scrollLeft: 0, scrollTop: 0, zoom: 1.0 };

  it("places menu below selection when there is sufficient room", () => {
    const pos = computeFloatingMenuPosition(
      [200, 100, 400, 200],
      camera,
      container,
      menu,
    );
    expect(pos.placement).toBe("below");
    expect(pos.top).toBe(210);
    expect(pos.left).toBe(90);
  });

  it("flips menu above selection when bottom placement would clip", () => {
    const pos = computeFloatingMenuPosition(
      [250, 480, 450, 560],
      camera,
      container,
      menu,
    );
    expect(pos.placement).toBe("above");
    expect(pos.top).toBe(480 - 56 - 10);
    expect(pos.top + menu.height).toBeLessThanOrEqual(container.height - 8);
  });

  it("clamps horizontal position within container left and right margins", () => {
    const leftEdge = computeFloatingMenuPosition(
      [0, 100, 40, 150],
      camera,
      container,
      menu,
    );
    expect(leftEdge.left).toBe(8);

    const rightEdge = computeFloatingMenuPosition(
      [740, 100, 795, 150],
      camera,
      container,
      menu,
    );
    expect(rightEdge.left).toBe(800 - 420 - 8);
  });

  it("accounts for camera zoom and scrollTop/scrollLeft", () => {
    const zoomedCamera = { scrollLeft: 100, scrollTop: 200, zoom: 2.0 };
    // Logical [100, 150, 200, 200] -> screen [100, 100, 300, 200]
    const pos = computeFloatingMenuPosition(
      [100, 150, 200, 200],
      zoomedCamera,
      container,
      menu,
    );
    expect(pos.placement).toBe("below");
    expect(pos.top).toBe(210);
  });
});
