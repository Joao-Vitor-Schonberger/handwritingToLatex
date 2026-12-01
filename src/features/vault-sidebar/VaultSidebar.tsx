import "./vaultSidebar.css";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Check,
  FilePlus,
  FolderOpen,
  FolderPlus,
  Search,
  X,
} from "lucide-react";
import {
  createFolder,
  createNote,
  deleteEntry,
  isTauriRuntime,
  openVault,
  renameEntry,
} from "../../shared/ipc";
import type { SearchHit, VaultNode } from "../../shared/types";
import { joinVaultRelPath, validateEntryName } from "./pathValidation";
import { QuickSearchModal } from "./QuickSearchModal";
import { VaultTreeItem } from "./VaultTreeItem";

export interface VaultSidebarProps {
  vaultName: string | null;
  tree: VaultNode[];
  activeNoteRelPath: string | null;
  onOpenVault?: () => void | Promise<void>;
  onSelectNote: (relPath: string, lineNumber?: number) => void | Promise<void>;
  onCreateNote?: (relPath: string) => Promise<void>;
  onCreateFolder?: (relPath: string) => Promise<void>;
  onRenameEntry?: (oldRelPath: string, newRelPath: string) => Promise<void>;
  onDeleteEntry?: (relPath: string) => Promise<void>;
  onSearchVault?: (query: string) => Promise<SearchHit[]>;
  onTreeChanged?: () => void | Promise<void>;
  onOpenSearch?: () => void;
}

type RootCreateMode = "none" | "note" | "folder";

function collectParentFolders(relPath: string | null): string[] {
  if (!relPath || !relPath.includes("/")) {
    return [];
  }
  const parts = relPath.split("/").slice(0, -1);
  const paths: string[] = [];
  for (let i = 1; i <= parts.length; i += 1) {
    paths.push(parts.slice(0, i).join("/"));
  }
  return paths;
}

export function VaultSidebar({
  vaultName,
  tree,
  activeNoteRelPath,
  onOpenVault,
  onSelectNote,
  onCreateNote,
  onCreateFolder,
  onRenameEntry,
  onDeleteEntry,
  onSearchVault,
  onTreeChanged,
  onOpenSearch,
}: VaultSidebarProps) {
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(collectParentFolders(activeNoteRelPath)),
  );
  const [createMode, setCreateMode] = useState<RootCreateMode>("none");
  const [createInput, setCreateInput] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    const parents = collectParentFolders(activeNoteRelPath);
    if (parents.length === 0) {
      return;
    }
    setExpandedFolders((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const p of parents) {
        if (!next.has(p)) {
          next.add(p);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [activeNoteRelPath]);

  const toggleFolder = useCallback((relPath: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
      }
      return next;
    });
  }, []);

  const handleOpenVaultClick = useCallback(async () => {
    setVaultError(null);
    try {
      if (onOpenVault) {
        await onOpenVault();
        return;
      }
      let selectedPath: string | null = "/demo-vault";
      if (isTauriRuntime()) {
        const picked = await openDialog({
          directory: true,
          multiple: false,
          title: "Selecionar pasta do Vault",
        });
        selectedPath = typeof picked === "string" ? picked : null;
      }
      if (!selectedPath) {
        return;
      }
      await openVault(selectedPath);
      await onTreeChanged?.();
    } catch (err) {
      setVaultError(
        err instanceof Error ? err.message : "Erro ao abrir Vault.",
      );
    }
  }, [onOpenVault, onTreeChanged]);

  const performCreateNote = useCallback(
    async (relPath: string) => {
      if (onCreateNote) {
        await onCreateNote(relPath);
      } else {
        await createNote(relPath);
      }
      await onTreeChanged?.();
      await onSelectNote(relPath);
    },
    [onCreateNote, onTreeChanged, onSelectNote],
  );

  const performCreateFolder = useCallback(
    async (relPath: string) => {
      if (onCreateFolder) {
        await onCreateFolder(relPath);
      } else {
        await createFolder(relPath);
      }
      await onTreeChanged?.();
    },
    [onCreateFolder, onTreeChanged],
  );

  const performRename = useCallback(
    async (oldRelPath: string, newRelPath: string) => {
      if (onRenameEntry) {
        await onRenameEntry(oldRelPath, newRelPath);
      } else {
        await renameEntry(oldRelPath, newRelPath);
      }
      await onTreeChanged?.();
    },
    [onRenameEntry, onTreeChanged],
  );

  const performDelete = useCallback(
    async (relPath: string) => {
      if (onDeleteEntry) {
        await onDeleteEntry(relPath);
      } else {
        await deleteEntry(relPath);
      }
      await onTreeChanged?.();
    },
    [onDeleteEntry, onTreeChanged],
  );

  const handleRootCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (createMode === "none") {
      return;
    }
    const validation = validateEntryName(createInput, createMode);
    if (!validation.ok) {
      setCreateError(validation.error);
      return;
    }

    setBusy(true);
    setCreateError(null);
    try {
      if (createMode === "note") {
        await performCreateNote(validation.normalizedName);
      } else {
        await performCreateFolder(validation.normalizedName);
      }
      setCreateInput("");
      setCreateMode("none");
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Erro ao criar item no Vault.",
      );
    } finally {
      setBusy(false);
    }
  };

  const triggerQuickSearch = useCallback(() => {
    if (onOpenSearch) {
      onOpenSearch();
    } else {
      setSearchOpen(true);
    }
  }, [onOpenSearch]);

  return (
    <div
      className="inkmd-vault-sidebar"
      data-testid="vault-sidebar-content"
    >
      <div className="inkmd-sidebar-header">
        <div className="inkmd-sidebar-title-row">
          <span
            className="inkmd-sidebar-vault-name"
            title={vaultName ?? "Nenhum Vault aberto"}
            data-testid="sidebar-vault-name"
          >
            {vaultName ?? "Vault Local"}
          </span>

          <button
            type="button"
            className="touch-target inkmd-sidebar-btn"
            aria-label="Busca rápida no Vault (Ctrl+P)"
            title="Busca rápida (Ctrl+P / Ctrl+Shift+F)"
            data-testid="sidebar-quick-search-btn"
            onClick={triggerQuickSearch}
          >
            <Search size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="inkmd-sidebar-actions">
          <button
            type="button"
            className="touch-target inkmd-sidebar-btn"
            data-testid="sidebar-open-vault-btn"
            onClick={() => void handleOpenVaultClick()}
          >
            <FolderOpen size={16} aria-hidden="true" />
            <span>Abrir Pasta como Vault</span>
          </button>

          <button
            type="button"
            className="touch-target inkmd-sidebar-btn"
            data-testid="sidebar-new-note-btn"
            onClick={() => {
              setCreateInput("");
              setCreateError(null);
              setCreateMode((prev) => (prev === "note" ? "none" : "note"));
            }}
          >
            <FilePlus size={16} aria-hidden="true" />
            <span>Nova Nota</span>
          </button>

          <button
            type="button"
            className="touch-target inkmd-sidebar-btn"
            data-testid="sidebar-new-folder-btn"
            onClick={() => {
              setCreateInput("");
              setCreateError(null);
              setCreateMode((prev) => (prev === "folder" ? "none" : "folder"));
            }}
          >
            <FolderPlus size={16} aria-hidden="true" />
            <span>Nova Pasta</span>
          </button>
        </div>
      </div>

      {vaultError && (
        <p
          className="inkmd-sidebar-error"
          role="alert"
          data-testid="sidebar-vault-error"
        >
          {vaultError}
        </p>
      )}

      {createMode !== "none" && (
        <form
          className="inkmd-sidebar-inline-form"
          data-testid="sidebar-root-create-form"
          onSubmit={handleRootCreateSubmit}
        >
          <label className="inkmd-sidebar-inline-label">
            {createMode === "note" ? "Nova Nota na raiz" : "Nova Pasta na raiz"}
          </label>
          <input
            type="text"
            className="inkmd-sidebar-input"
            placeholder={
              createMode === "note"
                ? "Ex: Derivadas.md"
                : "Ex: Calculo-II"
            }
            value={createInput}
            autoFocus
            disabled={busy}
            aria-label={
              createMode === "note" ? "Nome da nova nota" : "Nome da nova pasta"
            }
            data-testid="sidebar-root-create-input"
            onChange={(e) => setCreateInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setCreateMode("none");
              }
            }}
          />
          {createError && <p className="inkmd-sidebar-error">{createError}</p>}
          <div className="inkmd-sidebar-inline-buttons">
            <button
              type="submit"
              className="touch-target inkmd-sidebar-btn inkmd-sidebar-btn-primary"
              disabled={busy}
              data-testid="sidebar-root-create-confirm"
            >
              <Check size={16} aria-hidden="true" />
              <span>Criar</span>
            </button>
            <button
              type="button"
              className="touch-target inkmd-sidebar-btn"
              disabled={busy}
              data-testid="sidebar-root-create-cancel"
              onClick={() => setCreateMode("none")}
            >
              <X size={16} aria-hidden="true" />
              <span>Cancelar</span>
            </button>
          </div>
        </form>
      )}

      {tree.length === 0 ? (
        <div className="inkmd-sidebar-empty" data-testid="sidebar-empty-state">
          <span>Nenhuma nota encontrada neste Vault.</span>
          <button
            type="button"
            className="touch-target inkmd-sidebar-btn inkmd-sidebar-btn-primary"
            onClick={() => void handleOpenVaultClick()}
          >
            <FolderOpen size={16} aria-hidden="true" />
            <span>Abrir Vault</span>
          </button>
        </div>
      ) : (
        <ul
          className="inkmd-sidebar-tree"
          role="tree"
          aria-label="Arquivos do Vault"
          data-testid="vault-tree-list"
        >
          {tree.map((node) => (
            <VaultTreeItem
              key={node.relPath}
              node={node}
              depth={0}
              activeNoteRelPath={activeNoteRelPath}
              expandedFolders={expandedFolders}
              onToggleFolder={toggleFolder}
              onSelectNote={(relPath) => onSelectNote(relPath)}
              onCreateNoteInFolder={(folderRelPath, name) =>
                performCreateNote(joinVaultRelPath(folderRelPath, name))
              }
              onCreateFolderInFolder={(folderRelPath, name) =>
                performCreateFolder(joinVaultRelPath(folderRelPath, name))
              }
              onRenameEntry={performRename}
              onDeleteEntry={performDelete}
            />
          ))}
        </ul>
      )}

      {!onOpenSearch && (
        <QuickSearchModal
          isOpen={searchOpen}
          onOpen={() => setSearchOpen(true)}
          onClose={() => setSearchOpen(false)}
          onSelectNote={onSelectNote}
          onSearchVault={onSearchVault}
        />
      )}
    </div>
  );
}
