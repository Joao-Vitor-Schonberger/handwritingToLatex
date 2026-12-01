import { createElement } from "react";
import { fireEvent, render, screen, waitFor, type RenderResult } from "@testing-library/react";
import { expect, vi } from "vitest";
import { App } from "@/app/App";
import { resetMockIpcState } from "@/shared/ipc";
import {
  createTauriIpcHarness,
  type TauriIpcHarness,
  type TauriIpcHarnessOptions,
} from "./tauri-ipc-harness";

const FORBIDDEN_CLOUD_AI_HOSTS = [
  "openai.com",
  "generativelanguage.googleapis.com",
  "anthropic.com",
  "mathpix.com",
] as const;

export interface CloudAiNetworkGuard {
  readonly blockedAttempts: string[];
  assertClean: () => void;
  restore: () => void;
}

function isForbiddenCloudUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return FORBIDDEN_CLOUD_AI_HOSTS.some((host) => lower.includes(host));
}

export function installCloudAiNetworkGuard(): CloudAiNetworkGuard {
  const blockedAttempts: string[] = [];

  const originalFetch = globalThis.fetch;
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (isForbiddenCloudUrl(url)) {
        const msg = `Cloud AI network call forbidden in InkMD v1.0: ${url}`;
        blockedAttempts.push(msg);
        throw new Error(msg);
      }
      if (typeof originalFetch === "function") {
        return originalFetch(input, init);
      }
      throw new Error(`Unexpected fetch in offline test: ${url}`);
    });

  const originalXhrOpen =
    typeof XMLHttpRequest !== "undefined" ? XMLHttpRequest.prototype.open : null;
  const xhrOpenSpy =
    originalXhrOpen !== null
      ? vi
          .spyOn(XMLHttpRequest.prototype, "open")
          .mockImplementation(function (
            this: XMLHttpRequest,
            _method: string,
            url: string | URL,
          ) {
            const strUrl = String(url);
            if (isForbiddenCloudUrl(strUrl)) {
              const msg = `Cloud AI XHR call forbidden in InkMD v1.0: ${strUrl}`;
              blockedAttempts.push(msg);
              throw new Error(msg);
            }
            return (originalXhrOpen as (...args: unknown[]) => void).apply(
              this,
              Array.from(arguments),
            );
          })
      : null;

  return {
    blockedAttempts,
    assertClean: () => {
      expect(blockedAttempts).toEqual([]);
    },
    restore: () => {
      fetchSpy.mockRestore();
      xhrOpenSpy?.mockRestore();
    },
  };
}

export interface RenderInkMdAppOptions {
  mode?: "tauri-mock" | "browser-fallback";
  ipc?: TauriIpcHarnessOptions;
  initialTheme?: "light" | "dark";
}

export interface MountedInkMdApp {
  renderResult: RenderResult;
  harness: TauriIpcHarness | null;
  cloudGuard: CloudAiNetworkGuard;
  cleanupApp: () => void;
}

export async function renderInkMdApp(
  options: RenderInkMdAppOptions = {},
): Promise<MountedInkMdApp> {
  resetMockIpcState();
  if (typeof window !== "undefined") {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
      .__TAURI_EVENT_PLUGIN_INTERNALS__;
    window.localStorage.clear();
    if (options.initialTheme) {
      window.localStorage.setItem("inkmd:theme", options.initialTheme);
    }
  }
  const theme = options.initialTheme ?? "light";
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.style.colorScheme = theme;

  const harness =
    options.mode === "browser-fallback"
      ? null
      : createTauriIpcHarness(options.ipc);

  const cloudGuard = installCloudAiNetworkGuard();
  const renderResult = render(createElement(App));

  await waitFor(() => {
    const statusBtn = screen.getByTestId("model-status-btn");
    expect(statusBtn.textContent ?? "").not.toContain("Carregando...");
  });

  return {
    renderResult,
    harness,
    cloudGuard,
    cleanupApp: () => {
      cloudGuard.assertClean();
      cloudGuard.restore();
      renderResult.unmount();
      harness?.dispose();
    },
  };
}

export interface RectInput {
  left?: number;
  top?: number;
  width: number;
  height: number;
}

export function mockElementRect(el: Element, rect: RectInput): DOMRect {
  const left = rect.left ?? 0;
  const top = rect.top ?? 0;
  const width = rect.width;
  const height = rect.height;
  const domRect = {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, width, height }),
  } as DOMRect;

  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => domRect,
  });

  return domRect;
}

function parsePx(value: string | null | undefined): number {
  if (!value) return 0;
  const match = /^(-?\d+(?:\.\d+)?)px$/i.exec(value.trim());
  return match ? Number(match[1]) : 0;
}

export function assertTouchTargetSize(el: Element, minPx = 44): void {
  const rect = el.getBoundingClientRect();
  const computed = window.getComputedStyle(el);
  expect(computed.display).not.toBe("inline");
  expect(computed.display).not.toBe("none");

  if (rect.width > 0 || rect.height > 0) {
    expect(rect.width).toBeGreaterThanOrEqual(minPx);
    expect(rect.height).toBeGreaterThanOrEqual(minPx);
    return;
  }

  const effectiveWidth = Math.max(
    parsePx(computed.width),
    parsePx(computed.minWidth),
  );
  const effectiveHeight = Math.max(
    parsePx(computed.height),
    parsePx(computed.minHeight),
  );

  expect(effectiveWidth).toBeGreaterThanOrEqual(minPx);
  expect(effectiveHeight).toBeGreaterThanOrEqual(minPx);
}

export function expectAttr(
  el: Element,
  name: string,
  expected: string | null,
): void {
  expect(el.getAttribute(name)).toBe(expected);
}

export function expectPressed(el: Element, pressed: boolean): void {
  expect(el.getAttribute("aria-pressed")).toBe(String(pressed));
}

export function expectVisible(el: Element | null): asserts el is HTMLElement {
  expect(el).not.toBeNull();
  const htmlEl = el as HTMLElement;
  expect(htmlEl.style.display).not.toBe("none");
  expect(htmlEl.hidden).toBe(false);
}

export function expectHidden(el: Element | null): void {
  if (!el) {
    return;
  }
  const htmlEl = el as HTMLElement;
  const isHidden =
    htmlEl.style.display === "none" ||
    htmlEl.hidden ||
    window.getComputedStyle(htmlEl).display === "none";
  expect(isHidden).toBe(true);
}

export interface ShortcutModifiers {
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export function pressShortcut(
  target: Element | Document | Window,
  key: string,
  modifiers: ShortcutModifiers = {},
): boolean {
  return fireEvent.keyDown(target, {
    key,
    code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
    ctrlKey: Boolean(modifiers.ctrlKey),
    shiftKey: Boolean(modifiers.shiftKey),
    altKey: Boolean(modifiers.altKey),
    metaKey: Boolean(modifiers.metaKey),
    bubbles: true,
    cancelable: true,
  });
}

export function waitForAnimationFrame(): Promise<number> {
  return new Promise((resolve) => {
    globalThis.requestAnimationFrame((ts) => resolve(ts));
  });
}
