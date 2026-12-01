import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../index.css";
import { resetMockIpcState } from "../../../shared/ipc";
import type { SearchHit } from "../../../shared/types";
import { QuickSearchModal } from "../QuickSearchModal";
import { VaultSidebar } from "../VaultSidebar";

describe("QuickSearchModal (T5.4 Ctrl+P / Ctrl+Shift+F / search button + jump)", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    resetMockIpcState();
  });

  afterEach(() => {
    cleanup();
  });

  it("opens via Ctrl+P, Ctrl+Shift+F, and magnifying glass button, queries searchVault, and jumps on hit selection", async () => {
    const onSelectNote = vi.fn();
    const hits: SearchHit[] = [
      {
        relPath: "Calculo-I/Limites.md",
        title: "Limites",
        snippet: "\\lim_{x \\to 0} \\frac{\\sin(x)}{x} = 1",
        lineNumber: 4,
      },
    ];
    const onSearchVault = vi.fn().mockResolvedValue(hits);

    render(
      <VaultSidebar
        vaultName="MeuVault"
        tree={[
          {
            name: "Boas-Vindas.md",
            relPath: "Boas-Vindas.md",
            isDir: false,
          },
        ]}
        activeNoteRelPath="Boas-Vindas.md"
        onSelectNote={onSelectNote}
        onSearchVault={onSearchVault}
      />,
    );

    // 1. Open via magnifying glass button (>= 44x44px)
    const searchBtn = screen.getByTestId("sidebar-quick-search-btn");
    expect(searchBtn.classList.contains("touch-target")).toBe(true);
    fireEvent.click(searchBtn);
    expect(screen.getByTestId("quick-search-modal")).toBeTruthy();

    // Close via Escape
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("quick-search-modal")).toBeNull();

    // 2. Open via Ctrl+P (preventing browser print dialog)
    const ctrlPEvent = createEvent.keyDown(window, { key: "p", ctrlKey: true });
    fireEvent(window, ctrlPEvent);
    expect(ctrlPEvent.defaultPrevented).toBe(true);
    expect(screen.getByTestId("quick-search-modal")).toBeTruthy();

    // Close via close button
    fireEvent.click(screen.getByTestId("quick-search-close-btn"));
    expect(screen.queryByTestId("quick-search-modal")).toBeNull();

    // 3. Open via Ctrl+Shift+F
    const ctrlShiftF = createEvent.keyDown(window, {
      key: "F",
      ctrlKey: true,
      shiftKey: true,
    });
    fireEvent(window, ctrlShiftF);
    expect(ctrlShiftF.defaultPrevented).toBe(true);

    const input = screen.getByTestId("quick-search-input");
    fireEvent.change(input, { target: { value: "Limites" } });

    await waitFor(() => {
      expect(onSearchVault).toHaveBeenCalledWith("Limites");
    });

    const hitRow = await screen.findByTestId(
      "quick-search-hit-Calculo-I/Limites.md",
    );
    expect(hitRow.classList.contains("touch-target-row")).toBe(true);
    expect(hitRow.textContent).toContain("Calculo-I/Limites.md");
    expect(hitRow.textContent).toContain("L4");

    fireEvent.click(hitRow);
    expect(onSelectNote).toHaveBeenCalledWith("Calculo-I/Limites.md", 4);
    expect(screen.queryByTestId("quick-search-modal")).toBeNull();
  });

  it("falls back to shared mock searchVault IPC and handles Enter keyboard selection", async () => {
    const onSelectNote = vi.fn();

    render(
      <VaultSidebar
        vaultName="MeuVault"
        tree={[]}
        activeNoteRelPath={null}
        onSelectNote={onSelectNote}
      />,
    );

    fireEvent.click(screen.getByTestId("sidebar-quick-search-btn"));
    const input = screen.getByTestId("quick-search-input");
    fireEvent.change(input, { target: { value: "mc^2" } });

    const hitRow = await screen.findByTestId("quick-search-hit-Boas-Vindas.md");
    expect(hitRow).toBeTruthy();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectNote).toHaveBeenCalledWith("Boas-Vindas.md", 5);
  });

  it("clears stale hits on query change so Enter during debounce/loading does not select stale note, and calls onClose once on Escape", async () => {
    const onClose = vi.fn();
    const onSelectNote = vi.fn();
    const onSearchVault = vi
      .fn<(q: string) => Promise<SearchHit[]>>()
      .mockImplementation(async (q) => {
        if (q === "old") {
          return [
            {
              relPath: "Old.md",
              title: "Old",
              snippet: "old content",
              lineNumber: 1,
            },
          ];
        }
        return [];
      });

    render(
      <QuickSearchModal
        isOpen={true}
        onOpen={vi.fn()}
        onClose={onClose}
        onSelectNote={onSelectNote}
        onSearchVault={onSearchVault}
      />,
    );

    const input = screen.getByTestId("quick-search-input");
    fireEvent.change(input, { target: { value: "old" } });

    await screen.findByTestId("quick-search-hit-Old.md");

    // Change query to a non-matching term and immediately press Enter before debounce completes
    fireEvent.change(input, { target: { value: "zzzz" } });
    expect(screen.queryByTestId("quick-search-hit-Old.md")).toBeNull();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelectNote).not.toHaveBeenCalled();

    // Pressing Escape inside the focused input invokes onClose exactly once
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
