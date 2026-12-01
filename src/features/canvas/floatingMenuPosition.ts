import { logicalToScreen, type BBox, type CameraState } from "./geometry";

export interface Size2D {
  width: number;
  height: number;
}

export interface FloatingMenuPosition {
  left: number;
  top: number;
  placement: "below" | "above";
}

export const DEFAULT_MENU_SIZE: Size2D = {
  width: 460,
  height: 56,
};

export function computeFloatingMenuPosition(
  selectionLogicalBbox: BBox,
  camera: CameraState,
  containerSize: Size2D,
  menuSize: Size2D = DEFAULT_MENU_SIZE,
  padding = 8,
  gap = 10,
): FloatingMenuPosition {
  const topLeft = logicalToScreen(
    selectionLogicalBbox[0],
    selectionLogicalBbox[1],
    camera,
  );
  const bottomRight = logicalToScreen(
    selectionLogicalBbox[2],
    selectionLogicalBbox[3],
    camera,
  );

  const centerX = (topLeft.x + bottomRight.x) / 2;
  const maxLeft = Math.max(padding, containerSize.width - menuSize.width - padding);
  const left = Math.min(maxLeft, Math.max(padding, centerX - menuSize.width / 2));

  const belowTop = bottomRight.y + gap;
  const aboveTop = topLeft.y - menuSize.height - gap;
  const maxTop = Math.max(padding, containerSize.height - menuSize.height - padding);

  if (belowTop + menuSize.height <= containerSize.height - padding) {
    return {
      left: Math.round(left),
      top: Math.round(Math.max(padding, belowTop)),
      placement: "below",
    };
  }

  if (aboveTop >= padding) {
    return {
      left: Math.round(left),
      top: Math.round(Math.min(maxTop, aboveTop)),
      placement: "above",
    };
  }

  const spaceAbove = topLeft.y;
  const spaceBelow = containerSize.height - bottomRight.y;
  const placement: "below" | "above" = spaceAbove > spaceBelow ? "above" : "below";
  const preferredTop = placement === "above" ? aboveTop : belowTop;
  const clampedTop = Math.min(maxTop, Math.max(padding, preferredTop));

  return {
    left: Math.round(left),
    top: Math.round(clampedTop),
    placement,
  };
}
