export interface PointerPointInput {
  x: number;
  y: number;
  pressure?: number;
  tiltX?: number;
  tiltY?: number;
}

export interface PenStrokeOptions {
  pointerId?: number;
  pressure?: number;
  barrelEraser?: boolean;
  coalescedChunks?: number;
  button?: number;
  buttons?: number;
}

export interface MouseDragOptions {
  pointerId?: number;
  button?: number;
  buttons?: number;
}

export interface TwoFingerTouchOptions {
  pointerId1?: number;
  pointerId2?: number;
}

export interface WheelOptions {
  ctrlKey?: boolean;
  deltaX?: number;
  clientX?: number;
  clientY?: number;
}

interface SyntheticPointerInit {
  pointerId: number;
  pointerType: "pen" | "touch" | "mouse";
  clientX: number;
  clientY: number;
  pressure: number;
  button: number;
  buttons: number;
  isPrimary: boolean;
  tiltX?: number;
  tiltY?: number;
}

export function createSyntheticPointerEvent(
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  init: SyntheticPointerInit,
  coalescedEvents?: PointerEvent[],
): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    pointerId: init.pointerId,
    pointerType: init.pointerType,
    clientX: init.clientX,
    clientY: init.clientY,
    pressure: init.pressure,
    button: init.button,
    buttons: init.buttons,
    isPrimary: init.isPrimary,
    tiltX: init.tiltX ?? 0,
    tiltY: init.tiltY ?? 0,
  });

  // jsdom may not preserve every PointerEvent field via constructor in all configs
  const ensureProp = <K extends keyof SyntheticPointerInit>(
    key: K,
    val: SyntheticPointerInit[K],
  ) => {
    if ((event as unknown as Record<string, unknown>)[key] !== val) {
      Object.defineProperty(event, key, {
        configurable: true,
        enumerable: true,
        value: val,
      });
    }
  };
  ensureProp("pointerType", init.pointerType);
  ensureProp("pointerId", init.pointerId);
  ensureProp("pressure", init.pressure);
  ensureProp("button", init.button);
  ensureProp("buttons", init.buttons);
  ensureProp("isPrimary", init.isPrimary);

  Object.defineProperty(event, "getCoalescedEvents", {
    configurable: true,
    value: () => coalescedEvents ?? [event],
  });

  return event;
}

export function drawPenStroke(
  target: Element,
  points: readonly PointerPointInput[],
  options: PenStrokeOptions = {},
): PointerEvent[] {
  if (points.length === 0) {
    return [];
  }
  const pointerId = options.pointerId ?? 1;
  const barrelEraser = Boolean(options.barrelEraser);
  const downButton = options.button ?? (barrelEraser ? 5 : 0);
  const activeButtons = options.buttons ?? (barrelEraser ? 32 : 1);
  const defaultPressure = options.pressure ?? 0.6;
  const chunkSize = Math.max(1, options.coalescedChunks ?? 1);
  const dispatched: PointerEvent[] = [];

  const first = points[0];
  const downEvent = createSyntheticPointerEvent("pointerdown", {
    pointerId,
    pointerType: "pen",
    clientX: first.x,
    clientY: first.y,
    pressure: first.pressure ?? defaultPressure,
    button: downButton,
    buttons: activeButtons,
    isPrimary: true,
    tiltX: first.tiltX,
    tiltY: first.tiltY,
  });
  target.dispatchEvent(downEvent);
  dispatched.push(downEvent);

  const middlePoints = points.slice(1);
  for (let i = 0; i < middlePoints.length; i += chunkSize) {
    const slice = middlePoints.slice(i, i + chunkSize);
    const lastInSlice = slice[slice.length - 1];
    const coalesced = slice.map((pt) =>
      createSyntheticPointerEvent("pointermove", {
        pointerId,
        pointerType: "pen",
        clientX: pt.x,
        clientY: pt.y,
        pressure: pt.pressure ?? defaultPressure,
        button: -1,
        buttons: activeButtons,
        isPrimary: true,
        tiltX: pt.tiltX,
        tiltY: pt.tiltY,
      }),
    );
    const moveEvent = createSyntheticPointerEvent(
      "pointermove",
      {
        pointerId,
        pointerType: "pen",
        clientX: lastInSlice.x,
        clientY: lastInSlice.y,
        pressure: lastInSlice.pressure ?? defaultPressure,
        button: -1,
        buttons: activeButtons,
        isPrimary: true,
        tiltX: lastInSlice.tiltX,
        tiltY: lastInSlice.tiltY,
      },
      coalesced,
    );
    target.dispatchEvent(moveEvent);
    dispatched.push(moveEvent);
  }

  const last = points[points.length - 1];
  const upEvent = createSyntheticPointerEvent("pointerup", {
    pointerId,
    pointerType: "pen",
    clientX: last.x,
    clientY: last.y,
    pressure: 0,
    button: downButton,
    buttons: 0,
    isPrimary: true,
    tiltX: last.tiltX,
    tiltY: last.tiltY,
  });
  target.dispatchEvent(upEvent);
  dispatched.push(upEvent);

  return dispatched;
}

export function touchOneFinger(
  target: Element,
  points: readonly PointerPointInput[],
  options: { pointerId?: number } = {},
): PointerEvent[] {
  if (points.length === 0) {
    return [];
  }
  const pointerId = options.pointerId ?? 10;
  const dispatched: PointerEvent[] = [];

  const first = points[0];
  const down = createSyntheticPointerEvent("pointerdown", {
    pointerId,
    pointerType: "touch",
    clientX: first.x,
    clientY: first.y,
    pressure: first.pressure ?? 0.5,
    button: 0,
    buttons: 1,
    isPrimary: true,
  });
  target.dispatchEvent(down);
  dispatched.push(down);

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    const move = createSyntheticPointerEvent("pointermove", {
      pointerId,
      pointerType: "touch",
      clientX: pt.x,
      clientY: pt.y,
      pressure: pt.pressure ?? 0.5,
      button: -1,
      buttons: 1,
      isPrimary: true,
    });
    target.dispatchEvent(move);
    dispatched.push(move);
  }

  const last = points[points.length - 1];
  const up = createSyntheticPointerEvent("pointerup", {
    pointerId,
    pointerType: "touch",
    clientX: last.x,
    clientY: last.y,
    pressure: 0,
    button: 0,
    buttons: 0,
    isPrimary: true,
  });
  target.dispatchEvent(up);
  dispatched.push(up);

  return dispatched;
}

export function touchTwoFingerPinchPan(
  target: Element,
  finger1Points: readonly PointerPointInput[],
  finger2Points: readonly PointerPointInput[],
  options: TwoFingerTouchOptions = {},
): PointerEvent[] {
  if (finger1Points.length === 0 || finger2Points.length === 0) {
    return [];
  }
  const pointerId1 = options.pointerId1 ?? 11;
  const pointerId2 = options.pointerId2 ?? 12;
  const dispatched: PointerEvent[] = [];

  const f1Start = finger1Points[0];
  const f2Start = finger2Points[0];

  const down1 = createSyntheticPointerEvent("pointerdown", {
    pointerId: pointerId1,
    pointerType: "touch",
    clientX: f1Start.x,
    clientY: f1Start.y,
    pressure: f1Start.pressure ?? 0.5,
    button: 0,
    buttons: 1,
    isPrimary: true,
  });
  target.dispatchEvent(down1);
  dispatched.push(down1);

  const down2 = createSyntheticPointerEvent("pointerdown", {
    pointerId: pointerId2,
    pointerType: "touch",
    clientX: f2Start.x,
    clientY: f2Start.y,
    pressure: f2Start.pressure ?? 0.5,
    button: 0,
    buttons: 1,
    isPrimary: false,
  });
  target.dispatchEvent(down2);
  dispatched.push(down2);

  const steps = Math.max(finger1Points.length, finger2Points.length);
  for (let i = 1; i < steps; i += 1) {
    if (i < finger1Points.length) {
      const pt1 = finger1Points[i];
      const move1 = createSyntheticPointerEvent("pointermove", {
        pointerId: pointerId1,
        pointerType: "touch",
        clientX: pt1.x,
        clientY: pt1.y,
        pressure: pt1.pressure ?? 0.5,
        button: -1,
        buttons: 1,
        isPrimary: true,
      });
      target.dispatchEvent(move1);
      dispatched.push(move1);
    }
    if (i < finger2Points.length) {
      const pt2 = finger2Points[i];
      const move2 = createSyntheticPointerEvent("pointermove", {
        pointerId: pointerId2,
        pointerType: "touch",
        clientX: pt2.x,
        clientY: pt2.y,
        pressure: pt2.pressure ?? 0.5,
        button: -1,
        buttons: 1,
        isPrimary: false,
      });
      target.dispatchEvent(move2);
      dispatched.push(move2);
    }
  }

  const f1End = finger1Points[finger1Points.length - 1];
  const f2End = finger2Points[finger2Points.length - 1];

  const up1 = createSyntheticPointerEvent("pointerup", {
    pointerId: pointerId1,
    pointerType: "touch",
    clientX: f1End.x,
    clientY: f1End.y,
    pressure: 0,
    button: 0,
    buttons: 0,
    isPrimary: true,
  });
  target.dispatchEvent(up1);
  dispatched.push(up1);

  const up2 = createSyntheticPointerEvent("pointerup", {
    pointerId: pointerId2,
    pointerType: "touch",
    clientX: f2End.x,
    clientY: f2End.y,
    pressure: 0,
    button: 0,
    buttons: 0,
    isPrimary: false,
  });
  target.dispatchEvent(up2);
  dispatched.push(up2);

  return dispatched;
}

export function mouseDrag(
  target: Element,
  points: readonly PointerPointInput[],
  options: MouseDragOptions = {},
): PointerEvent[] {
  if (points.length === 0) {
    return [];
  }
  const pointerId = options.pointerId ?? 2;
  const button = options.button ?? 0;
  const buttons = options.buttons ?? 1;
  const dispatched: PointerEvent[] = [];

  const first = points[0];
  const down = createSyntheticPointerEvent("pointerdown", {
    pointerId,
    pointerType: "mouse",
    clientX: first.x,
    clientY: first.y,
    pressure: first.pressure ?? 0.5,
    button,
    buttons,
    isPrimary: true,
  });
  target.dispatchEvent(down);
  dispatched.push(down);

  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    const move = createSyntheticPointerEvent("pointermove", {
      pointerId,
      pointerType: "mouse",
      clientX: pt.x,
      clientY: pt.y,
      pressure: pt.pressure ?? 0.5,
      button: -1,
      buttons,
      isPrimary: true,
    });
    target.dispatchEvent(move);
    dispatched.push(move);
  }

  const last = points[points.length - 1];
  const up = createSyntheticPointerEvent("pointerup", {
    pointerId,
    pointerType: "mouse",
    clientX: last.x,
    clientY: last.y,
    pressure: 0,
    button,
    buttons: 0,
    isPrimary: true,
  });
  target.dispatchEvent(up);
  dispatched.push(up);

  return dispatched;
}

export function wheelZoomOrScroll(
  target: Element,
  deltaY: number,
  options: WheelOptions = {},
): WheelEvent {
  const event = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    deltaY,
    deltaX: options.deltaX ?? 0,
    ctrlKey: Boolean(options.ctrlKey),
    clientX: options.clientX ?? 0,
    clientY: options.clientY ?? 0,
  });
  target.dispatchEvent(event);
  return event;
}
