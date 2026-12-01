import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "../index.css";
import { resetMockIpcState } from "../shared/ipc";
import { App } from "./App";

describe("SplitViewShell & Theme system", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    window.localStorage.clear();
    document.documentElement.setAttribute("data-theme", "light");
    resetMockIpcState();
  });

  afterEach(() => {
    cleanup();
  });

  it("applies required CSS theme tokens and 44px touch utilities from src/index.css", () => {
    render(<App />);
    const styles = Array.from(document.head.querySelectorAll("style"))
      .map((el) => el.textContent ?? "")
      .join("\n");
    const css = styles;
    expect(css).toContain("--bg-app:");
    expect(css).toContain("--bg-surface:");
    expect(css).toContain("--bg-canvas:");
    expect(css).toContain("--ink-neutral: #111827;");
    expect(css).toContain("--ink-neutral: #f3f4f6;");
    expect(css).toContain("--accent:");
    expect(css).toContain("--border:");
    expect(css).toContain("--text-primary:");
    expect(css).toContain("--text-muted:");
    expect(css).toContain(".touch-target");
    expect(css).toContain("min-width: 44px;");
    expect(css).toContain("min-height: 44px;");
    expect(css).toContain(".app-chrome");
    expect(css).toContain("user-select: none;");
    expect(css).toContain(".split-divider");
    expect(css).toContain("width: 24px;");
  });

  it("toggles Light/Dark themes and updates document data-theme attribute", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("model-status-btn").textContent).toContain(
        "Modelos: Offline Setup",
      );
    });

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    fireEvent.click(screen.getByTestId("toggle-theme-btn"));
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("switches among Canvas, Split, and Markdown modes and collapses sidebar", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("model-status-btn")).toBeTruthy();
    });

    expect(screen.getByTestId("vault-sidebar")).toBeTruthy();
    expect(screen.getByTestId("canvas-pane").style.display).toBe("flex");
    expect(screen.getByTestId("editor-pane").style.display).toBe("flex");
    expect(screen.getByTestId("split-divider")).toBeTruthy();

    fireEvent.click(screen.getByTestId("mode-canvas-btn"));
    expect(screen.getByTestId("canvas-pane").style.display).toBe("flex");
    expect(screen.getByTestId("editor-pane").style.display).toBe("none");
    expect(screen.queryByTestId("split-divider")).toBeNull();

    fireEvent.click(screen.getByTestId("mode-editor-btn"));
    expect(screen.getByTestId("canvas-pane").style.display).toBe("none");
    expect(screen.getByTestId("editor-pane").style.display).toBe("flex");

    fireEvent.click(screen.getByTestId("mode-split-btn"));
    expect(screen.getByTestId("split-divider")).toBeTruthy();

    fireEvent.click(screen.getByTestId("toggle-sidebar-btn"));
    expect(screen.queryByTestId("vault-sidebar")).toBeNull();
  });

  it("resizes panes cleanly on pointer drag and keyboard navigation of 24px splitter", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("split-divider")).toBeTruthy();
    });

    const workspace = screen.getByTestId("split-divider").parentElement!;
    Object.defineProperty(workspace, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        top: 0,
        right: 1000,
        bottom: 600,
        width: 1000,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    const divider = screen.getByTestId("split-divider");
    fireEvent.pointerDown(divider, { pointerId: 7, clientX: 500 });
    fireEvent.pointerMove(divider, { pointerId: 7, clientX: 700 });
    fireEvent.pointerUp(divider, { pointerId: 7, clientX: 700 });

    expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("70%");
    expect(screen.getByTestId("editor-pane").style.flexBasis).toBe("30%");

    fireEvent.keyDown(divider, { key: "ArrowLeft" });
    expect(screen.getByTestId("canvas-pane").style.flexBasis).toBe("65%");
  });

  it("defaults allowMouseDrawing to DEV env and toggles it via top-bar button", async () => {
    render(<App />);
    await waitFor(() => {
      expect(screen.getByTestId("toggle-mouse-dev-btn")).toBeTruthy();
    });

    const btn = screen.getByTestId("toggle-mouse-dev-btn");
    const expectedInitial = Boolean(import.meta.env.DEV);
    expect(btn.getAttribute("aria-pressed")).toBe(String(expectedInitial));

    fireEvent.click(btn);
    expect(btn.getAttribute("aria-pressed")).toBe(String(!expectedInitial));
  });
});
