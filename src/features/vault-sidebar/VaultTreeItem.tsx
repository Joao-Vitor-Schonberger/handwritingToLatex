import { useState, type FormEvent } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import type { VaultNode } from "../../shared/types";
import {
  getParentRelPath,
  joinVaultRelPath,
  validateEntryName,
} from "./pathValidation";

export interface VaultTreeItemProps {
  node: VaultNode;
  depth: number;
  activeNoteRelPath: string | null;
  expandedFolders: ReadonlySet<string>;
  onToggleFolder: (relPath: string) => void;
  onSelectNote: (relPath: string) => void | Promise<void>;
  onCreateNoteInFolder: (folderRelPath: string, name: string) => Promise<void>;
  onCreateFolderInFolder: (
    folderRelPath: string,
    name: string,
  ) => Promise<void>;
  onRenameEntry: (oldRelPath: string, newRelPath: string) => Promise<void>;
  onDeleteEntry: (relPath: string) => Promise<void>;
}

type RowMode =
  | "idle"
  | "actions"
  | "rename"
  | "confirm-delete"
  | "create-note"
  | "create-folder";

export function VaultTreeItem({
  node,
  depth,
  activeNoteRelPath,
  expandedFolders,
  onToggleFolder,
  onSelectNote,
  onCreateNoteInFolder,
  onCreateFolderInFolder,
  onRenameEntry,
  onDeleteEntry,
}: VaultTreeItemProps) {
  const [mode, setMode] = useState<RowMode>("idle");
  const [inputValue, setInputValue] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isExpanded = node.isDir && expandedFolders.has(node.relPath);
  const isActive = !node.isDir && activeNoteRelPath === node.relPath;

  const openRename = () => {
    setInputValue(node.name);
    setErrorMsg(null);
    setMode("rename");
  };

  const openCreateInFolder = (kind: "create-note" | "create-folder") => {
    setInputValue("");
    setErrorMsg(null);
    if (!isExpanded) {
      onToggleFolder(node.relPath);
    }
    setMode(kind);
  };

  const handleRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const validation = validateEntryName(
      inputValue,
      node.isDir ? "folder" : "note",
    );
    if (!validation.ok) {
      setErrorMsg(validation.error);
      return;
    }
    const parent = getParentRelPath(node.relPath);
    const nextRelPath = joinVaultRelPath(parent, validation.normalizedName);
    if (nextRelPath === node.relPath) {
      setMode("idle");
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      await onRenameEntry(node.relPath, nextRelPath);
      setMode("idle");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao renomear.");
    } finally {
      setBusy(false);
    }
  };

  const handleCreateInFolderSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const kind = mode === "create-note" ? "note" : "folder";
    const validation = validateEntryName(inputValue, kind);
    if (!validation.ok) {
      setErrorMsg(validation.error);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      if (kind === "note") {
        await onCreateNoteInFolder(node.relPath, validation.normalizedName);
      } else {
        await onCreateFolderInFolder(node.relPath, validation.normalizedName);
      }
      setInputValue("");
      setMode("idle");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao criar item.");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await onDeleteEntry(node.relPath);
      setMode("idle");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erro ao excluir.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="inkmd-tree-node" data-testid={`vault-node-${node.relPath}`}>
      <div
        className={`inkmd-tree-row touch-target-row${isActive ? " is-active" : ""}`}
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        <button
          type="button"
          className="inkmd-tree-main-btn"
          aria-expanded={node.isDir ? isExpanded : undefined}
          aria-current={isActive ? "page" : undefined}
          data-testid={`vault-item-${node.relPath}`}
          onClick={() => {
            if (node.isDir) {
              onToggleFolder(node.relPath);
            } else {
              void onSelectNote(node.relPath);
            }
          }}
        >
          {node.isDir ? (
            <>
              {isExpanded ? (
                <ChevronDown size={16} aria-hidden="true" />
              ) : (
                <ChevronRight size={16} aria-hidden="true" />
              )}
              {isExpanded ? (
                <FolderOpen size={16} aria-hidden="true" />
              ) : (
                <Folder size={16} aria-hidden="true" />
              )}
            </>
          ) : (
            <FileText size={16} aria-hidden="true" />
          )}
          <span className="inkmd-tree-label" title={node.relPath}>
            {node.name}
          </span>
        </button>

        <button
          type="button"
          className="touch-target"
          aria-label={`Ações para ${node.name}`}
          aria-expanded={mode !== "idle"}
          data-testid={`vault-actions-btn-${node.relPath}`}
          onClick={() =>
            setMode((prev) => (prev === "idle" ? "actions" : "idle"))
          }
        >
          <MoreHorizontal size={16} aria-hidden="true" />
        </button>
      </div>

      {mode === "actions" && (
        <div
          className="inkmd-tree-row-actions"
          data-testid={`vault-actions-menu-${node.relPath}`}
        >
          {node.isDir && (
            <>
              <button
                type="button"
                className="touch-target inkmd-sidebar-btn"
                data-testid={`vault-new-note-in-${node.relPath}`}
                onClick={() => openCreateInFolder("create-note")}
              >
                <FilePlus size={15} aria-hidden="true" />
                <span>Nova Nota</span>
              </button>
              <button
                type="button"
                className="touch-target inkmd-sidebar-btn"
                data-testid={`vault-new-folder-in-${node.relPath}`}
                onClick={() => openCreateInFolder("create-folder")}
              >
                <FolderPlus size={15} aria-hidden="true" />
                <span>Nova Pasta</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="touch-target inkmd-sidebar-btn"
            data-testid={`vault-rename-btn-${node.relPath}`}
            onClick={openRename}
          >
            <Pencil size={15} aria-hidden="true" />
            <span>Renomear</span>
          </button>
          <button
            type="button"
            className="touch-target inkmd-sidebar-btn inkmd-sidebar-btn-danger"
            data-testid={`vault-delete-btn-${node.relPath}`}
            onClick={() => {
              setErrorMsg(null);
              setMode("confirm-delete");
            }}
          >
            <Trash2 size={15} aria-hidden="true" />
            <span>Excluir</span>
          </button>
        </div>
      )}

      {(mode === "rename" ||
        mode === "create-note" ||
        mode === "create-folder") && (
        <form
          className="inkmd-sidebar-inline-form"
          onSubmit={
            mode === "rename" ? handleRenameSubmit : handleCreateInFolderSubmit
          }
        >
          <label className="inkmd-sidebar-inline-label">
            {mode === "rename"
              ? `Renomear ${node.name}`
              : mode === "create-note"
                ? `Nova nota em ${node.relPath}`
                : `Nova pasta em ${node.relPath}`}
          </label>
          <input
            type="text"
            className="inkmd-sidebar-input"
            value={inputValue}
            autoFocus
            disabled={busy}
            aria-label={
              mode === "rename" ? "Novo nome" : "Nome do novo item"
            }
            data-testid={`vault-inline-input-${node.relPath}`}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setMode("idle");
              }
            }}
          />
          {errorMsg && <p className="inkmd-sidebar-error">{errorMsg}</p>}
          <div className="inkmd-sidebar-inline-buttons">
            <button
              type="submit"
              className="touch-target inkmd-sidebar-btn inkmd-sidebar-btn-primary"
              disabled={busy}
              data-testid={`vault-inline-confirm-${node.relPath}`}
            >
              <Check size={16} aria-hidden="true" />
              <span>Confirmar</span>
            </button>
            <button
              type="button"
              className="touch-target inkmd-sidebar-btn"
              disabled={busy}
              data-testid={`vault-inline-cancel-${node.relPath}`}
              onClick={() => setMode("idle")}
            >
              <X size={16} aria-hidden="true" />
              <span>Cancelar</span>
            </button>
          </div>
        </form>
      )}

      {mode === "confirm-delete" && (
        <div
          className="inkmd-sidebar-inline-form"
          data-testid={`vault-delete-confirm-${node.relPath}`}
        >
          <span className="inkmd-sidebar-inline-label">
            Excluir &ldquo;{node.name}&rdquo;?
          </span>
          {errorMsg && <p className="inkmd-sidebar-error">{errorMsg}</p>}
          <div className="inkmd-sidebar-inline-buttons">
            <button
              type="button"
              className="touch-target inkmd-sidebar-btn inkmd-sidebar-btn-danger"
              disabled={busy}
              data-testid={`vault-delete-confirm-btn-${node.relPath}`}
              onClick={() => void handleConfirmDelete()}
            >
              <Check size={16} aria-hidden="true" />
              <span>Confirmar Exclusão</span>
            </button>
            <button
              type="button"
              className="touch-target inkmd-sidebar-btn"
              disabled={busy}
              data-testid={`vault-delete-cancel-btn-${node.relPath}`}
              onClick={() => setMode("idle")}
            >
              <X size={16} aria-hidden="true" />
              <span>Cancelar</span>
            </button>
          </div>
        </div>
      )}

      {node.isDir && isExpanded && node.children && node.children.length > 0 && (
        <ul className="inkmd-sidebar-tree" role="group">
          {node.children.map((child) => (
            <VaultTreeItem
              key={child.relPath}
              node={child}
              depth={depth + 1}
              activeNoteRelPath={activeNoteRelPath}
              expandedFolders={expandedFolders}
              onToggleFolder={onToggleFolder}
              onSelectNote={onSelectNote}
              onCreateNoteInFolder={onCreateNoteInFolder}
              onCreateFolderInFolder={onCreateFolderInFolder}
              onRenameEntry={onRenameEntry}
              onDeleteEntry={onDeleteEntry}
            />
          ))}
        </ul>
      )}
    </li>
  );
}
