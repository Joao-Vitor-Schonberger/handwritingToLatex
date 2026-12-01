import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../index.css";
import { resetMockIpcState } from "../../../shared/ipc";
import {
  MarkdownLiveEditor,
  type MarkdownLiveEditorHandle,
} from "../MarkdownLiveEditor";
import { TouchToolbar } from "../TouchToolbar";
import { installCodeMirrorJsdomPolyfills } from "./cmTestUtils";

describe("TouchToolbar (>= 44x44px, focus preservation, cursor placement)", () => {
  beforeEach(() => {
    installCodeMirrorJsdomPolyfills();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    resetMockIpcState();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders all required >=44x44px touch buttons, supports collapse, and prevents pointerDown focus theft", () => {
    const onAction = vi.fn();
    render(<TouchToolbar onAction={onAction} />);

    const expectedTestIds = [
      "touch-toolbar-toggle",
      "toolbar-btn-h1",
      "toolbar-btn-h2",
      "toolbar-btn-list",
      "toolbar-btn-link",
      "toolbar-btn-math-inline",
      "toolbar-btn-math-block",
      "toolbar-btn-superscript",
      "toolbar-btn-subscript",
      "toolbar-btn-frac",
      "toolbar-btn-sqrt",
      "toolbar-btn-equals",
      "toolbar-btn-space",
      "toolbar-btn-enter",
      "toolbar-btn-backspace",
      "toolbar-btn-undo",
      "toolbar-btn-redo",
    ];

    for (const id of expectedTestIds) {
      const btn = screen.getByTestId(id);
      expect(btn.classList.contains("touch-target")).toBe(true);
      const pointerDownEvent = createEvent.pointerDown(btn);
      fireEvent(btn, pointerDownEvent);
      expect(pointerDownEvent.defaultPrevented).toBe(true);
    }

    // Collapse & expand toggle
    const toggle = screen.getByTestId("touch-toolbar-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("toolbar-btn-frac")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("toolbar-btn-frac")).toBeTruthy();
  });

  it("mutates MarkdownLiveEditor cleanly, places cursor inside {}, and supports Backspace/Undo/Redo", () => {
    const editorRef = createRef<MarkdownLiveEditorHandle>();
    render(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="Toolbar.md"
        initialMarkdown=""
      />,
    );

    // Tap \frac{}{} -> inserts \frac{}{} with cursor inside first {}
    fireEvent.click(screen.getByTestId("toolbar-btn-frac"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{}{}");
    expect(editorRef.current!.getLastSelection()).toEqual({
      from: "\\frac{".length,
      to: "\\frac{".length,
    });

    // Inserting "=" right after puts "=" inside numerator {\frac{=}{}}
    fireEvent.click(screen.getByTestId("toolbar-btn-equals"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{=}{}");

    // Undo restores \frac{}{}
    fireEvent.click(screen.getByTestId("toolbar-btn-undo"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{}{}");

    // Redo restores \frac{=}{}
    fireEvent.click(screen.getByTestId("toolbar-btn-redo"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{=}{}");

    // Backspace deletes "="
    fireEvent.click(screen.getByTestId("toolbar-btn-backspace"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{}{}");

    // Space & Enter
    fireEvent.click(screen.getByTestId("toolbar-btn-space"));
    fireEvent.click(screen.getByTestId("toolbar-btn-enter"));
    expect(editorRef.current!.getMarkdown()).toBe("\\frac{ \n}{}");
  });
});
