import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../index.css";
import { resetMockIpcState } from "../../../shared/ipc";
import type { VaultNode } from "../../../shared/types";
import { VaultSidebar } from "../VaultSidebar";

const SAMPLE_TREE: VaultNode[] = [
  {
    name: "Calculo-I",
    relPath: "Calculo-I",
    isDir: true,
    children: [
      {
        name: "Limites.md",
        relPath: "Calculo-I/Limites.md",
        isDir: false,
      },
    ],
  },
  {
    name: "Boas-Vindas.md",
    relPath: "Boas-Vindas.md",
    isDir: false,
  },
];

describe("VaultSidebar (T5.4 tree, touch targets, inline CRUD without prompt/confirm)", () => {
  beforeEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    resetMockIpcState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it("renders hierarchical tree with touch rows, folder expand/collapse, active note highlight, and Abrir Vault trigger", () => {
    const onOpenVault = vi.fn();
    const onSelectNote = vi.fn();

    render(
      <VaultSidebar
        vaultName="MeuVault"
        tree={SAMPLE_TREE}
        activeNoteRelPath="Boas-Vindas.md"
        onOpenVault={onOpenVault}
        onSelectNote={onSelectNote}
      />,
    );

    const activeBtn = screen.getByTestId("vault-item-Boas-Vindas.md");
    expect(activeBtn.getAttribute("aria-current")).toBe("page");
    expect(activeBtn.parentElement!.classList.contains("is-active")).toBe(true);
    expect(activeBtn.parentElement!.classList.contains("touch-target-row")).toBe(
      true,
    );

    // Folder starts collapsed because active note is at root
    const folderBtn = screen.getByTestId("vault-item-Calculo-I");
    expect(folderBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("vault-item-Calculo-I/Limites.md")).toBeNull();

    // Expand folder
    fireEvent.click(folderBtn);
    expect(folderBtn.getAttribute("aria-expanded")).toBe("true");
    const childBtn = screen.getByTestId("vault-item-Calculo-I/Limites.md");
    fireEvent.click(childBtn);
    expect(onSelectNote).toHaveBeenCalledWith("Calculo-I/Limites.md");

    // Open Vault button
    fireEvent.click(screen.getByTestId("sidebar-open-vault-btn"));
    expect(onOpenVault).toHaveBeenCalledTimes(1);
  });

  it("performs inline create, rename, and two-step delete without window.prompt or window.confirm", async () => {
    const promptSpy = vi.spyOn(window, "prompt").mockImplementation(() => null);
    const confirmSpy = vi
      .spyOn(window, "confirm")
      .mockImplementation(() => false);

    const onSelectNote = vi.fn();
    const onCreateNote = vi.fn().mockResolvedValue(undefined);
    const onCreateFolder = vi.fn().mockResolvedValue(undefined);
    const onRenameEntry = vi.fn().mockResolvedValue(undefined);
    const onDeleteEntry = vi.fn().mockResolvedValue(undefined);
    const onTreeChanged = vi.fn().mockResolvedValue(undefined);

    render(
      <VaultSidebar
        vaultName="MeuVault"
        tree={SAMPLE_TREE}
        activeNoteRelPath="Boas-Vindas.md"
        onSelectNote={onSelectNote}
        onCreateNote={onCreateNote}
        onCreateFolder={onCreateFolder}
        onRenameEntry={onRenameEntry}
        onDeleteEntry={onDeleteEntry}
        onTreeChanged={onTreeChanged}
      />,
    );

    // Create Note with validation error first, then auto-append .md
    fireEvent.click(screen.getByTestId("sidebar-new-note-btn"));
    const createInput = screen.getByTestId("sidebar-root-create-input");
    fireEvent.change(createInput, { target: { value: "../escape" } });
    fireEvent.click(screen.getByTestId("sidebar-root-create-confirm"));
    expect(screen.getByText(/Caminho inválido/i)).toBeTruthy();
    expect(onCreateNote).not.toHaveBeenCalled();

    fireEvent.change(createInput, { target: { value: "Derivadas" } });
    fireEvent.click(screen.getByTestId("sidebar-root-create-confirm"));
    await waitFor(() => {
      expect(onCreateNote).toHaveBeenCalledWith("Derivadas.md");
    });
    expect(onSelectNote).toHaveBeenCalledWith("Derivadas.md");

    // Create Folder
    fireEvent.click(screen.getByTestId("sidebar-new-folder-btn"));
    fireEvent.change(screen.getByTestId("sidebar-root-create-input"), {
      target: { value: "Algebra" },
    });
    fireEvent.click(screen.getByTestId("sidebar-root-create-confirm"));
    await waitFor(() => {
      expect(onCreateFolder).toHaveBeenCalledWith("Algebra");
    });

    // Rename note via touch actions menu
    fireEvent.click(screen.getByTestId("vault-actions-btn-Boas-Vindas.md"));
    fireEvent.click(screen.getByTestId("vault-rename-btn-Boas-Vindas.md"));
    fireEvent.change(screen.getByTestId("vault-inline-input-Boas-Vindas.md"), {
      target: { value: "Inicio" },
    });
    fireEvent.click(screen.getByTestId("vault-inline-confirm-Boas-Vindas.md"));
    await waitFor(() => {
      expect(onRenameEntry).toHaveBeenCalledWith("Boas-Vindas.md", "Inicio.md");
    });

    // Delete note via two-step inline confirmation
    fireEvent.click(screen.getByTestId("vault-actions-btn-Boas-Vindas.md"));
    fireEvent.click(screen.getByTestId("vault-delete-btn-Boas-Vindas.md"));
    expect(screen.getByTestId("vault-delete-confirm-Boas-Vindas.md")).toBeTruthy();
    fireEvent.click(
      screen.getByTestId("vault-delete-confirm-btn-Boas-Vindas.md"),
    );
    await waitFor(() => {
      expect(onDeleteEntry).toHaveBeenCalledWith("Boas-Vindas.md");
    });

    expect(promptSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("catches rejections in handleOpenVaultClick and surfaces an error banner in the sidebar", async () => {
    const onOpenVault = vi
      .fn()
      .mockRejectedValue(new Error("Permissão negada ao abrir pasta"));

    render(
      <VaultSidebar
        vaultName={null}
        tree={[]}
        activeNoteRelPath={null}
        onOpenVault={onOpenVault}
        onSelectNote={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("sidebar-open-vault-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("sidebar-vault-error").textContent).toContain(
        "Permissão negada ao abrir pasta",
      );
    });
  });
});
