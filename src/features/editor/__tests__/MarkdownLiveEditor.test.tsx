import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider, useTheme } from "../../../app/ThemeContext";
import { resetMockIpcState } from "../../../shared/ipc";
import {
  MarkdownLiveEditor,
  type MarkdownLiveEditorHandle,
} from "../MarkdownLiveEditor";
import { installCodeMirrorJsdomPolyfills } from "./cmTestUtils";

describe("MarkdownLiveEditor (T5.1 cursor persistence, debounced save, note switch, themes)", () => {
  beforeEach(() => {
    installCodeMirrorJsdomPolyfills();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    window.localStorage.clear();
    document.documentElement.setAttribute("data-theme", "light");
    resetMockIpcState();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it("inserts block and inline snippets at lastSelectionRange even while blurred and immediately renders KaTeX", () => {
    const editorRef = createRef<MarkdownLiveEditorHandle>();
    const { container } = render(
      <div>
        <button type="button" data-testid="canvas-steal-focus">
          Canvas
        </button>
        <MarkdownLiveEditor
          ref={editorRef}
          noteRelPath="Calculo.md"
          initialMarkdown="Intro"
          showTouchToolbar={false}
        />
      </div>,
    );

    // Move selection to end of "Intro", then steal DOM focus away from editor
    act(() => {
      editorRef.current!.goToLine(1);
      editorRef.current!.insertSnippetAtCursor("Texto", "inline");
    });
    expect(editorRef.current!.getMarkdown()).toBe("TextoIntro");

    // Steal focus onto external button
    screen.getByTestId("canvas-steal-focus").focus();
    expect(document.activeElement).toBe(
      screen.getByTestId("canvas-steal-focus"),
    );

    // Sequential blurred insertions preserve order and render block KaTeX immediately
    act(() => {
      editorRef.current!.insertSnippetAtCursor(" extra", "inline");
      editorRef.current!.insertSnippetAtCursor(
        "$$\n\\int_0^1 x^2 dx\n$$",
        "block",
      );
    });

    const md = editorRef.current!.getMarkdown();
    expect(md).toBe("Texto extra\n\n$$\n\\int_0^1 x^2 dx\n$$\n\nIntro");
    expect(container.querySelectorAll(".inkmd-math-block .katex").length).toBe(
      1,
    );
  });

  it("debounces saveMarkdown at 500ms, supports flushSave(), and flushes previous note before switching", async () => {
    vi.useFakeTimers();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const editorRef = createRef<MarkdownLiveEditorHandle>();

    const { rerender } = render(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="NotaA.md"
        initialMarkdown="Conteudo A"
        onSave={onSave}
        showTouchToolbar={false}
      />,
    );

    // Edit NotaA
    act(() => {
      editorRef.current!.insertSnippetAtCursor(" editado", "inline");
    });

    // Before 500ms, no save yet
    expect(onSave).not.toHaveBeenCalled();

    // Advance 500ms -> debounced save triggers for NotaA
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith("NotaA.md", " editadoConteudo A");

    // Edit NotaA again and switch immediately to NotaB before 500ms
    act(() => {
      editorRef.current!.insertSnippetAtCursor(" mais", "inline");
    });

    rerender(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="NotaB.md"
        initialMarkdown="Conteudo B"
        onSave={onSave}
        showTouchToolbar={false}
      />,
    );

    // Old NotaA dirty content must be flushed to NotaA.md, NEVER NotaB.md
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenNthCalledWith(
      2,
      "NotaA.md",
      " editado maisConteudo A",
    );
    expect(editorRef.current!.getMarkdown()).toBe("Conteudo B");

    // Advancing timers should NOT trigger a spurious save for NotaB
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(onSave).toHaveBeenCalledTimes(2);

    // Explicit flushSave test after editing NotaB
    act(() => {
      editorRef.current!.insertSnippetAtCursor(" alterado", "inline");
    });
    await act(async () => {
      await editorRef.current!.flushSave();
    });
    expect(onSave).toHaveBeenCalledTimes(3);
    expect(onSave).toHaveBeenNthCalledWith(3, "NotaB.md", " alteradoConteudo B");
  });

  it("adapts seamlessly to Light and Dark themes via ThemeProvider without losing content", () => {
    function ThemeToggleHarness() {
      const { toggleTheme } = useTheme();
      return (
        <div>
          <button
            type="button"
            data-testid="harness-toggle-theme"
            onClick={toggleTheme}
          >
            Toggle
          </button>
          <MarkdownLiveEditor
            noteRelPath="Tema.md"
            initialMarkdown="# Titulo"
            showTouchToolbar={false}
          />
        </div>
      );
    }

    render(
      <ThemeProvider initialTheme="light">
        <ThemeToggleHarness />
      </ThemeProvider>,
    );

    const editorEl = screen.getByTestId("markdown-live-editor");
    expect(editorEl.getAttribute("data-theme")).toBe("light");

    act(() => {
      screen.getByTestId("harness-toggle-theme").click();
    });

    expect(editorEl.getAttribute("data-theme")).toBe("dark");
    expect(editorEl.textContent).toContain("Titulo");
  });

  it("preserves auto-saved edits when toggling Light/Dark theme via ThemeProvider (regression)", async () => {
    vi.useFakeTimers();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const editorRef = createRef<MarkdownLiveEditorHandle>();

    function ThemePostSaveHarness() {
      const { toggleTheme } = useTheme();
      return (
        <div>
          <button
            type="button"
            data-testid="post-save-toggle-theme"
            onClick={toggleTheme}
          >
            Toggle
          </button>
          <MarkdownLiveEditor
            ref={editorRef}
            noteRelPath="TemaPersistente.md"
            initialMarkdown="# Original"
            onSave={onSave}
            showTouchToolbar={false}
          />
        </div>
      );
    }

    render(
      <ThemeProvider initialTheme="light">
        <ThemePostSaveHarness />
      </ThemeProvider>,
    );

    act(() => {
      editorRef.current!.insertSnippetAtCursor("Editado ", "inline");
    });
    expect(editorRef.current!.getMarkdown()).toBe("Editado # Original");

    // Complete 500ms debounced auto-save so editor is no longer dirty
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      "TemaPersistente.md",
      "Editado # Original",
    );

    // Toggling theme after auto-save must NOT revert document to initialMarkdown
    act(() => {
      screen.getByTestId("post-save-toggle-theme").click();
    });

    expect(screen.getByTestId("markdown-live-editor").getAttribute("data-theme")).toBe(
      "dark",
    );
    expect(editorRef.current!.getMarkdown()).toBe("Editado # Original");
  });

  it("never writes NotaB content into NotaA when flushSave rejects during note switch (regression)", async () => {
    let rejectNotaA!: (reason?: unknown) => void;
    const notaASavePromise = new Promise<void>((_, reject) => {
      rejectNotaA = reject;
    });
    const onSave = vi
      .fn<(noteRelPath: string, markdown: string) => Promise<void>>()
      .mockImplementationOnce(() => notaASavePromise)
      .mockResolvedValue(undefined);
    const onSaveError = vi.fn();
    const editorRef = createRef<MarkdownLiveEditorHandle>();

    const { rerender, unmount } = render(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="NotaA.md"
        initialMarkdown="Conteudo A"
        onSave={onSave}
        onSaveError={onSaveError}
        showTouchToolbar={false}
      />,
    );

    // Edit NotaA (dirty) and immediately switch to NotaB before 500ms
    act(() => {
      editorRef.current!.insertSnippetAtCursor("sujo ", "inline");
    });

    rerender(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="NotaB.md"
        initialMarkdown="Conteudo B"
        onSave={onSave}
        onSaveError={onSaveError}
        showTouchToolbar={false}
      />,
    );

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenNthCalledWith(1, "NotaA.md", "sujo Conteudo A");
    expect(editorRef.current!.getMarkdown()).toBe("Conteudo B");

    // Reject NotaA's in-flight save while NotaB is now active
    await act(async () => {
      rejectNotaA(new Error("Disco cheio"));
      await Promise.resolve();
    });

    expect(onSaveError).toHaveBeenCalledWith(
      "NotaA.md",
      expect.objectContaining({ message: "Disco cheio" }),
    );
    expect(screen.getByTestId("editor-save-status").textContent).toContain(
      "NotaA.md",
    );

    // Edit NotaB, flushSave, switch to NotaC, and unmount: NotaB's text must NEVER be saved to NotaA.md
    act(() => {
      editorRef.current!.insertSnippetAtCursor("novoB ", "inline");
    });
    await act(async () => {
      await editorRef.current!.flushSave();
    });

    rerender(
      <MarkdownLiveEditor
        ref={editorRef}
        noteRelPath="NotaC.md"
        initialMarkdown="Conteudo C"
        onSave={onSave}
        onSaveError={onSaveError}
        showTouchToolbar={false}
      />,
    );
    unmount();

    const notaACalls = onSave.mock.calls.filter(([path]) => path === "NotaA.md");
    expect(notaACalls).toEqual([["NotaA.md", "sujo Conteudo A"]]);
    expect(onSave).toHaveBeenCalledWith("NotaB.md", "novoB Conteudo B");
  });
});
