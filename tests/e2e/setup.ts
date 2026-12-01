import "../../src/index.css";
import { clearMocks } from "@tauri-apps/api/mocks";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

export interface DrawCallRecord {
  method: string;
  args: unknown[];
}

export interface RecordingCanvas2DContext {
  readonly canvas: HTMLCanvasElement;
  readonly __drawCalls: DrawCallRecord[];
  resetDrawCalls: () => void;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  imageSmoothingEnabled: boolean;
  imageSmoothingQuality: ImageSmoothingQuality;
  save: () => void;
  restore: () => void;
  scale: (x: number, y: number) => void;
  translate: (x: number, y: number) => void;
  rotate: (angle: number) => void;
  transform: (
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ) => void;
  setTransform: (...args: unknown[]) => void;
  resetTransform: () => void;
  clearRect: (x: number, y: number, w: number, h: number) => void;
  fillRect: (x: number, y: number, w: number, h: number) => void;
  strokeRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  closePath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => void;
  bezierCurveTo: (
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ) => void;
  arc: (
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ) => void;
  arcTo: (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    radius: number,
  ) => void;
  ellipse: (
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ) => void;
  rect: (x: number, y: number, w: number, h: number) => void;
  roundRect: (
    x: number,
    y: number,
    w: number,
    h: number,
    radii?: number | DOMPointInit | Array<number | DOMPointInit>,
  ) => void;
  fill: (...args: unknown[]) => void;
  stroke: (...args: unknown[]) => void;
  clip: (...args: unknown[]) => void;
  isPointInPath: (...args: unknown[]) => boolean;
  isPointInStroke: (...args: unknown[]) => boolean;
  fillText: (text: string, x: number, y: number, maxWidth?: number) => void;
  strokeText: (text: string, x: number, y: number, maxWidth?: number) => void;
  measureText: (text: string) => TextMetrics;
  createPattern: (
    image: CanvasImageSource,
    repetition: string | null,
  ) => CanvasPattern | null;
  setLineDash: (segments: number[]) => void;
  getLineDash: () => number[];
  getImageData: (sx: number, sy: number, sw: number, sh: number) => ImageData;
  putImageData: (
    imagedata: ImageData,
    dx: number,
    dy: number,
    dirtyX?: number,
    dirtyY?: number,
    dirtyWidth?: number,
    dirtyHeight?: number,
  ) => void;
  createImageData: (sw: number, sh: number) => ImageData;
  drawImage: (...args: unknown[]) => void;
  createLinearGradient: (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ) => CanvasGradient;
  createRadialGradient: (
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ) => CanvasGradient;
}

const canvasContextCache = new WeakMap<
  HTMLCanvasElement,
  RecordingCanvas2DContext
>();

function createRecordingCanvas2DContext(
  canvas: HTMLCanvasElement,
): RecordingCanvas2DContext {
  const drawCalls: DrawCallRecord[] = [];
  let lineDash: number[] = [];

  const record = (method: string, args: unknown[]) => {
    drawCalls.push({ method, args });
  };

  const makeGradient = (): CanvasGradient => ({
    addColorStop: () => {},
  });

  const ctx: RecordingCanvas2DContext = {
    canvas,
    __drawCalls: drawCalls,
    resetDrawCalls: () => {
      drawCalls.length = 0;
    },
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    shadowColor: "rgba(0, 0, 0, 0)",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "low",
    save: () => record("save", []),
    restore: () => record("restore", []),
    scale: (x, y) => record("scale", [x, y]),
    translate: (x, y) => record("translate", [x, y]),
    rotate: (angle) => record("rotate", [angle]),
    transform: (a, b, c, d, e, f) => record("transform", [a, b, c, d, e, f]),
    setTransform: (...args) => record("setTransform", args),
    resetTransform: () => record("resetTransform", []),
    clearRect: (x, y, w, h) => record("clearRect", [x, y, w, h]),
    fillRect: (x, y, w, h) => record("fillRect", [x, y, w, h]),
    strokeRect: (x, y, w, h) => record("strokeRect", [x, y, w, h]),
    beginPath: () => record("beginPath", []),
    closePath: () => record("closePath", []),
    moveTo: (x, y) => record("moveTo", [x, y]),
    lineTo: (x, y) => record("lineTo", [x, y]),
    quadraticCurveTo: (cpx, cpy, x, y) =>
      record("quadraticCurveTo", [cpx, cpy, x, y]),
    bezierCurveTo: (cp1x, cp1y, cp2x, cp2y, x, y) =>
      record("bezierCurveTo", [cp1x, cp1y, cp2x, cp2y, x, y]),
    arc: (x, y, radius, startAngle, endAngle, counterclockwise) =>
      record("arc", [x, y, radius, startAngle, endAngle, counterclockwise]),
    arcTo: (x1, y1, x2, y2, radius) =>
      record("arcTo", [x1, y1, x2, y2, radius]),
    ellipse: (x, y, rx, ry, rot, start, end, ccw) =>
      record("ellipse", [x, y, rx, ry, rot, start, end, ccw]),
    rect: (x, y, w, h) => record("rect", [x, y, w, h]),
    roundRect: (x, y, w, h, radii) =>
      record("roundRect", [x, y, w, h, radii]),
    fill: (...args) => record("fill", args),
    stroke: (...args) => record("stroke", args),
    clip: (...args) => record("clip", args),
    isPointInPath: () => false,
    isPointInStroke: () => false,
    fillText: (text, x, y, maxWidth) =>
      record("fillText", [text, x, y, maxWidth]),
    strokeText: (text, x, y, maxWidth) =>
      record("strokeText", [text, x, y, maxWidth]),
    measureText: (text: string) =>
      ({
        width: text.length * 8,
        actualBoundingBoxAscent: 8,
        actualBoundingBoxDescent: 2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.length * 8,
        fontBoundingBoxAscent: 10,
        fontBoundingBoxDescent: 2,
        emHeightAscent: 8,
        emHeightDescent: 2,
        hangingBaseline: 8,
        alphabeticBaseline: 0,
        ideographicBaseline: -2,
      }) as TextMetrics,
    createPattern: (_image, _repetition) => ({}) as CanvasPattern,
    setLineDash: (segments) => {
      lineDash = [...segments];
      record("setLineDash", [lineDash]);
    },
    getLineDash: () => [...lineDash],
    getImageData: (sx, sy, sw, sh) => {
      const width = Math.max(1, Math.floor(sw));
      const height = Math.max(1, Math.floor(sh));
      record("getImageData", [sx, sy, sw, sh]);
      return {
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
        colorSpace: "srgb",
      } as ImageData;
    },
    putImageData: (imagedata, dx, dy, ...rest) =>
      record("putImageData", [imagedata, dx, dy, ...rest]),
    createImageData: (sw, sh) => {
      const width = Math.max(1, Math.floor(sw));
      const height = Math.max(1, Math.floor(sh));
      return {
        width,
        height,
        data: new Uint8ClampedArray(width * height * 4),
        colorSpace: "srgb",
      } as ImageData;
    },
    drawImage: (...args) => record("drawImage", args),
    createLinearGradient: (x0, y0, x1, y1) => {
      record("createLinearGradient", [x0, y0, x1, y1]);
      return makeGradient();
    },
    createRadialGradient: (x0, y0, r0, x1, y1, r1) => {
      record("createRadialGradient", [x0, y0, r0, x1, y1, r1]);
      return makeGradient();
    },
  };

  return ctx;
}

if (typeof HTMLCanvasElement !== "undefined") {
  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    contextId: string,
  ): never {
    if (contextId === "2d") {
      let existing = canvasContextCache.get(this);
      if (!existing) {
        existing = createRecordingCanvas2DContext(this);
        canvasContextCache.set(this, existing);
      }
      return existing as unknown as never;
    }
    return null as unknown as never;
  };

  HTMLCanvasElement.prototype.toDataURL = function () {
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  };
}

if (typeof globalThis.Path2D === "undefined") {
  class Path2DPolyfill {
    readonly commands: DrawCallRecord[] = [];
    readonly initialPath?: string;

    constructor(path?: string | Path2DPolyfill) {
      if (typeof path === "string") {
        this.initialPath = path;
        this.commands.push({ method: "constructor", args: [path] });
      } else if (path && Array.isArray(path.commands)) {
        this.commands.push(...path.commands);
      }
    }

    addPath(path: Path2DPolyfill, transform?: DOMMatrix2DInit): void {
      this.commands.push({ method: "addPath", args: [path, transform] });
    }
    closePath(): void {
      this.commands.push({ method: "closePath", args: [] });
    }
    moveTo(x: number, y: number): void {
      this.commands.push({ method: "moveTo", args: [x, y] });
    }
    lineTo(x: number, y: number): void {
      this.commands.push({ method: "lineTo", args: [x, y] });
    }
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      this.commands.push({
        method: "bezierCurveTo",
        args: [cp1x, cp1y, cp2x, cp2y, x, y],
      });
    }
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      this.commands.push({
        method: "quadraticCurveTo",
        args: [cpx, cpy, x, y],
      });
    }
    arc(
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      counterclockwise?: boolean,
    ): void {
      this.commands.push({
        method: "arc",
        args: [x, y, radius, startAngle, endAngle, counterclockwise],
      });
    }
    arcTo(
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      radius: number,
    ): void {
      this.commands.push({ method: "arcTo", args: [x1, y1, x2, y2, radius] });
    }
    ellipse(
      x: number,
      y: number,
      radiusX: number,
      radiusY: number,
      rotation: number,
      startAngle: number,
      endAngle: number,
      counterclockwise?: boolean,
    ): void {
      this.commands.push({
        method: "ellipse",
        args: [
          x,
          y,
          radiusX,
          radiusY,
          rotation,
          startAngle,
          endAngle,
          counterclockwise,
        ],
      });
    }
    rect(x: number, y: number, w: number, h: number): void {
      this.commands.push({ method: "rect", args: [x, y, w, h] });
    }
    roundRect(
      x: number,
      y: number,
      w: number,
      h: number,
      radii?: number | DOMPointInit | Array<number | DOMPointInit>,
    ): void {
      this.commands.push({ method: "roundRect", args: [x, y, w, h, radii] });
    }
  }
  (globalThis as unknown as { Path2D: unknown }).Path2D = Path2DPolyfill;
}

if (typeof globalThis.DOMMatrix === "undefined") {
  class DOMMatrixPolyfill {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    e = 0;
    f = 0;
    m11 = 1;
    m12 = 0;
    m13 = 0;
    m14 = 0;
    m21 = 0;
    m22 = 1;
    m23 = 0;
    m24 = 0;
    m31 = 0;
    m32 = 0;
    m33 = 1;
    m34 = 0;
    m41 = 0;
    m42 = 0;
    m43 = 0;
    m44 = 1;
    is2D = true;

    constructor(init?: string | number[]) {
      if (Array.isArray(init) && init.length >= 6) {
        [this.a, this.b, this.c, this.d, this.e, this.f] = init;
        this.m11 = this.a;
        this.m12 = this.b;
        this.m21 = this.c;
        this.m22 = this.d;
        this.m41 = this.e;
        this.m42 = this.f;
      }
    }

    get isIdentity(): boolean {
      return (
        this.a === 1 &&
        this.b === 0 &&
        this.c === 0 &&
        this.d === 1 &&
        this.e === 0 &&
        this.f === 0
      );
    }

    translate(tx = 0, ty = 0): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill([
        this.a,
        this.b,
        this.c,
        this.d,
        this.e + this.a * tx + this.c * ty,
        this.f + this.b * tx + this.d * ty,
      ]);
    }

    scale(sx = 1, sy = sx): DOMMatrixPolyfill {
      return new DOMMatrixPolyfill([
        this.a * sx,
        this.b * sx,
        this.c * sy,
        this.d * sy,
        this.e,
        this.f,
      ]);
    }

    multiply(other: DOMMatrix2DInit): DOMMatrixPolyfill {
      const oa = other.a ?? 1;
      const ob = other.b ?? 0;
      const oc = other.c ?? 0;
      const od = other.d ?? 1;
      const oe = other.e ?? 0;
      const of = other.f ?? 0;
      return new DOMMatrixPolyfill([
        this.a * oa + this.c * ob,
        this.b * oa + this.d * ob,
        this.a * oc + this.c * od,
        this.b * oc + this.d * od,
        this.a * oe + this.c * of + this.e,
        this.b * oe + this.d * of + this.f,
      ]);
    }

    transformPoint(point: { x?: number; y?: number } = {}): {
      x: number;
      y: number;
      z: number;
      w: number;
    } {
      const px = point.x ?? 0;
      const py = point.y ?? 0;
      return {
        x: this.a * px + this.c * py + this.e,
        y: this.b * px + this.d * py + this.f,
        z: 0,
        w: 1,
      };
    }
  }
  (globalThis as unknown as { DOMMatrix: unknown }).DOMMatrix =
    DOMMatrixPolyfill;
}

if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserverPolyfill {
    private readonly targets = new Set<Element>();
    private readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    observe(target: Element): void {
      this.targets.add(target);
    }

    unobserve(target: Element): void {
      this.targets.delete(target);
    }

    disconnect(): void {
      this.targets.clear();
    }

    trigger(): void {
      const entries = Array.from(this.targets).map((target) => ({
        target,
        contentRect: target.getBoundingClientRect(),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      })) as unknown as ResizeObserverEntry[];
      this.callback(entries, this as unknown as ResizeObserver);
    }
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    ResizeObserverPolyfill;
}

if (typeof window !== "undefined" && typeof window.matchMedia === "undefined") {
  window.matchMedia = (query: string): MediaQueryList => {
    const isDark =
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-theme") === "dark";
    const matches =
      query.includes("prefers-color-scheme: dark") ? isDark : false;
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
  };
}

if (typeof Element !== "undefined") {
  const capturedPointers = new WeakMap<Element, Set<number>>();

  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = function (
      this: Element,
      pointerId: number,
    ): void {
      let set = capturedPointers.get(this);
      if (!set) {
        set = new Set<number>();
        capturedPointers.set(this, set);
      }
      set.add(pointerId);
    };
  }

  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = function (
      this: Element,
      pointerId: number,
    ): void {
      capturedPointers.get(this)?.delete(pointerId);
    };
  }

  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = function (
      this: Element,
      pointerId: number,
    ): boolean {
      return capturedPointers.get(this)?.has(pointerId) ?? false;
    };
  }

  if (!Element.prototype.scrollTo) {
    Element.prototype.scrollTo = function (
      this: Element,
      optionsOrX?: ScrollToOptions | number,
      y?: number,
    ): void {
      if (typeof optionsOrX === "number") {
        this.scrollLeft = optionsOrX;
        if (typeof y === "number") {
          this.scrollTop = y;
        }
      } else if (optionsOrX && typeof optionsOrX === "object") {
        if (typeof optionsOrX.left === "number") {
          this.scrollLeft = optionsOrX.left;
        }
        if (typeof optionsOrX.top === "number") {
          this.scrollTop = optionsOrX.top;
        }
      }
    };
  }

  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = function (): void {};
  }
}

if (typeof URL !== "undefined") {
  const blobUrls = new Set<string>();
  let blobCounter = 0;

  if (typeof URL.createObjectURL !== "function") {
    URL.createObjectURL = () => {
      blobCounter += 1;
      const url = `blob:inkmd-e2e/${blobCounter}`;
      blobUrls.add(url);
      return url;
    };
  }

  if (typeof URL.revokeObjectURL !== "function") {
    URL.revokeObjectURL = (url: string) => {
      blobUrls.delete(url);
    };
  }
}

if (typeof globalThis.requestAnimationFrame === "undefined") {
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback): number => {
    return globalThis.setTimeout(() => cb(Date.now()), 16) as unknown as number;
  };
}

if (typeof globalThis.cancelAnimationFrame === "undefined") {
  globalThis.cancelAnimationFrame = (handle: number): void => {
    globalThis.clearTimeout(handle);
  };
}

if (typeof globalThis.structuredClone === "undefined") {
  globalThis.structuredClone = <T>(value: T): T =>
    JSON.parse(JSON.stringify(value)) as T;
}

afterEach(() => {
  cleanup();
  clearMocks();
  if (typeof window !== "undefined") {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
      .__TAURI_EVENT_PLUGIN_INTERNALS__;
    window.localStorage.clear();
  }
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", "light");
    document.documentElement.style.colorScheme = "light";
  }
});
