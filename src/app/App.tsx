import { useCallback, useEffect, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  InkCanvasPane,
  type InkCanvasHandle,
} from "../features/canvas";
import {
  MarkdownLiveEditor,
  validateLatexWithKatex,
  type MarkdownLiveEditorHandle,
} from "../features/editor";
import {
  ModelSetupModal,
  useModelSetup,
} from "../features/model-setup";
import {
  QuickSearchModal,
  VaultSidebar,
} from "../features/vault-sidebar";
import {
  createFolder,
  createNote,
  deleteEntry,
  isTauriRuntime,
  listWikilinkTargets,
  loadAppConfig,
  loadNote,
  loadWorkspaceState,
  openVault,
  renameEntry,
  saveAppConfig,
  saveMarkdown,
  saveSidecar,
  saveSvgAsset,
  saveWorkspaceState,
  searchVault,
  transcribeStrokes,
} from "../shared/ipc";
import type {
  ConversionRequest,
  ConversionResponse,
  NotePayload,
  NoteSidecar,
  VaultNode,
} from "../shared/types";
import { SplitViewShell, type ViewMode } from "./SplitViewShell";
import { ThemeProvider, useTheme } from "./ThemeContext";

interface ToastMessage {
  id: number;
  kind: "error" | "warning" | "info";
  message: string;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  if (typeof err === "string" && err.trim()) {
    return err;
  }
  return fallback;
}

function extractVaultName(vaultPath: string): string {
  const parts = vaultPath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? vaultPath;
}

function collectAllNotePaths(nodes: VaultNode[]): string[] {
  const rootFiles: string[] = [];
  const nestedFiles: string[] = [];

  for (const node of nodes) {
    if (!node.isDir) {
      rootFiles.push(node.relPath);
    }
  }
  const walk = (items: VaultNode[]) => {
    for (const item of items) {
      if (item.isDir && item.children) {
        for (const child of item.children) {
          if (!child.isDir) {
            nestedFiles.push(child.relPath);
          }
        }
        walk(item.children);
      }
    }
  };
  walk(nodes);

  return [...rootFiles, ...nestedFiles];
}

function normalizeNoteTarget(target: string): string {
  const clean = target.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  return clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
}

function resolveWikilinkInTree(
  nodes: VaultNode[],
  rawTarget: string,
): string | null {
  const allNotes = collectAllNotePaths(nodes);
  const trimmed = rawTarget.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!trimmed) {
    return null;
  }
  const withExt = normalizeNoteTarget(trimmed);
  const withExtLower = withExt.toLowerCase();

  const exact = allNotes.find((p) => p.toLowerCase() === withExtLower);
  if (exact) {
    return exact;
  }

  const targetBase = withExtLower.split("/").pop() ?? withExtLower;
  const byBase = allNotes.find((p) => {
    const base = (p.split("/").pop() ?? p).toLowerCase();
    return base === targetBase;
  });
  return byBase ?? null;
}

function InkMdShell() {
  const { theme, setTheme } = useTheme();

  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [splitRatio, setSplitRatio] = useState<number>(0.5);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [allowMouseDrawing, setAllowMouseDrawing] = useState<boolean>(() =>
    Boolean(import.meta.env.DEV),
  );
  const [highlightConverted, setHighlightConverted] = useState<boolean>(true);

  const [vaultPath, setVaultPath] = useState<string | null>(null);
  const [vaultName, setVaultName] = useState<string | null>(null);
  const [vaultTree, setVaultTree] = useState<VaultNode[]>([]);
  const [activeNote, setActiveNote] = useState<NotePayload | null>(null);
  const [quickSearchOpen, setQuickSearchOpen] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const canvasRef = useRef<InkCanvasHandle | null>(null);
  const editorRef = useRef<MarkdownLiveEditorHandle | null>(null);

  const vaultPathRef = useRef<string | null>(null);
  vaultPathRef.current = vaultPath;
  const activeNoteRef = useRef<NotePayload | null>(null);
  activeNoteRef.current = activeNote;
  const allowMouseRef = useRef<boolean>(allowMouseDrawing);
  allowMouseRef.current = allowMouseDrawing;
  const workspaceHydratedRef = useRef<boolean>(false);
  const savedSvgCacheRef = useRef<Map<string, string>>(new Map());
  const toastSeqRef = useRef<number>(1);
  const mountedRef = useRef<boolean>(true);

  const modelSetup = useModelSetup({ autoOpenWhenNotReady: true });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pushToast = useCallback(
    (kind: ToastMessage["kind"], message: string) => {
      const id = toastSeqRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      setTimeout(() => {
        if (mountedRef.current) {
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }
      }, 4500);
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const flushAllPendingSaves = useCallback(async () => {
    await Promise.allSettled([
      canvasRef.current?.flushPendingSave(),
      editorRef.current?.flushSave(),
    ]);
  }, []);

  const selectNoteInternal = useCallback(
    async (relPath: string, lineNumber?: number) => {
      await flushAllPendingSaves();
      const payload = await loadNote(relPath);
      if (!mountedRef.current) {
        return;
      }
      setActiveNote(payload);
      if (typeof lineNumber === "number" && lineNumber > 0) {
        requestAnimationFrame(() => {
          editorRef.current?.goToLine(lineNumber);
        });
      }
    },
    [flushAllPendingSaves],
  );

  const handleSelectNote = useCallback(
    async (relPath: string, lineNumber?: number) => {
      try {
        await selectNoteInternal(relPath, lineNumber);
      } catch (err) {
        pushToast(
          "error",
          formatErrorMessage(err, `Não foi possível abrir '${relPath}'.`),
        );
      }
    },
    [pushToast, selectNoteInternal],
  );

  const openVaultByPath = useCallback(
    async (nextPath: string, options?: { restoreSession?: boolean }) => {
      const restoreSession = options?.restoreSession ?? true;
      await flushAllPendingSaves();
      workspaceHydratedRef.current = false;

      const tree = await openVault(nextPath);
      if (!mountedRef.current) {
        return;
      }

      setVaultPath(nextPath);
      setVaultName(extractVaultName(nextPath));
      setVaultTree(tree);

      await saveAppConfig({
        lastVaultPath: nextPath,
        allowMouseDrawing: allowMouseRef.current,
      });

      const availableNotes = collectAllNotePaths(tree);
      let noteToOpen: string | null = availableNotes[0] ?? null;

      if (restoreSession) {
        const ws = await loadWorkspaceState(nextPath);
        if (!mountedRef.current) {
          return;
        }
        if (
          ws.viewMode === "canvas" ||
          ws.viewMode === "split" ||
          ws.viewMode === "editor"
        ) {
          setViewMode(ws.viewMode);
        }
        if (typeof ws.splitRatio === "number" && Number.isFinite(ws.splitRatio)) {
          setSplitRatio(ws.splitRatio);
        }
        if (typeof ws.highlightConverted === "boolean") {
          setHighlightConverted(ws.highlightConverted);
        }
        if (ws.theme === "light" || ws.theme === "dark") {
          let hasExplicitLocalTheme = false;
          try {
            hasExplicitLocalTheme = Boolean(
              window.localStorage.getItem("inkmd:theme"),
            );
          } catch {
            hasExplicitLocalTheme = false;
          }
          if (!hasExplicitLocalTheme) {
            setTheme(ws.theme);
          }
        }
        if (ws.lastNoteRelPath && availableNotes.includes(ws.lastNoteRelPath)) {
          noteToOpen = ws.lastNoteRelPath;
        }
      }

      if (noteToOpen) {
        const payload = await loadNote(noteToOpen);
        if (mountedRef.current) {
          setActiveNote(payload);
        }
      } else {
        setActiveNote(null);
      }

      workspaceHydratedRef.current = true;
    },
    [flushAllPendingSaves, setTheme],
  );

  // Restore last opened Vault & config on startup
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cfg = await loadAppConfig();
        if (cancelled) {
          return;
        }
        if (typeof cfg.allowMouseDrawing === "boolean") {
          setAllowMouseDrawing(cfg.allowMouseDrawing);
        }
        if (cfg.lastVaultPath) {
          await openVaultByPath(cfg.lastVaultPath, { restoreSession: true });
        }
      } catch {
        // Startup auto-reopen failure should not block opening a different Vault.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openVaultByPath]);

  // Persist workspace.json whenever workspace layout/theme/note changes after hydration
  useEffect(() => {
    if (!vaultPath || !workspaceHydratedRef.current) {
      return;
    }
    void saveWorkspaceState(
      {
        lastNoteRelPath: activeNote?.relPath ?? null,
        viewMode,
        splitRatio,
        theme,
        highlightConverted,
      },
      vaultPath,
    );
  }, [
    vaultPath,
    activeNote?.relPath,
    viewMode,
    splitRatio,
    theme,
    highlightConverted,
  ]);

  // Flush pending saves before window close
  useEffect(() => {
    const handleBeforeUnload = () => {
      void flushAllPendingSaves();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    let unlistenClose: (() => void) | undefined;
    let closingAllowed = false;

    if (isTauriRuntime()) {
      void import("@tauri-apps/api/window")
        .then(async ({ getCurrentWindow }) => {
          const appWindow = getCurrentWindow();
          unlistenClose = await appWindow.onCloseRequested(async (event) => {
            if (closingAllowed) {
              return;
            }
            event.preventDefault();
            await flushAllPendingSaves();
            closingAllowed = true;
            await appWindow.close();
          });
        })
        .catch(() => {
          // Non-Tauri or mocked test windows without window plugin events.
        });
    }

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      try {
        void Promise.resolve(unlistenClose?.()).catch(() => {});
      } catch {
        // Ignore cleanup errors when window event internals are unavailable.
      }
    };
  }, [flushAllPendingSaves]);

  const handleOpenVault = useCallback(async () => {
    try {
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
      await openVaultByPath(selectedPath, { restoreSession: true });
    } catch (err) {
      pushToast(
        "error",
        formatErrorMessage(err, "Falha ao abrir a pasta do Vault."),
      );
    }
  }, [openVaultByPath, pushToast]);

  const refreshVaultTree = useCallback(async () => {
    const currentPath = vaultPathRef.current;
    if (!currentPath) {
      return;
    }
    const tree = await openVault(currentPath);
    if (mountedRef.current) {
      setVaultTree(tree);
    }
  }, []);

  const handleCreateNote = useCallback(
    async (relPath: string) => {
      await flushAllPendingSaves();
      const created = await createNote(relPath);
      await refreshVaultTree();
      if (mountedRef.current) {
        setActiveNote(created);
      }
    },
    [flushAllPendingSaves, refreshVaultTree],
  );

  const handleCreateFolder = useCallback(
    async (relPath: string) => {
      await createFolder(relPath);
      await refreshVaultTree();
    },
    [refreshVaultTree],
  );

  const handleRenameEntry = useCallback(
    async (oldRelPath: string, newRelPath: string) => {
      await flushAllPendingSaves();
      await renameEntry(oldRelPath, newRelPath);
      const current = activeNoteRef.current;
      if (current) {
        if (current.relPath === oldRelPath) {
          const reloaded = await loadNote(newRelPath);
          if (mountedRef.current) {
            setActiveNote(reloaded);
          }
        } else if (current.relPath.startsWith(`${oldRelPath}/`)) {
          const updatedRel = `${newRelPath}/${current.relPath.slice(oldRelPath.length + 1)}`;
          const reloaded = await loadNote(updatedRel);
          if (mountedRef.current) {
            setActiveNote(reloaded);
          }
        }
      }
      await refreshVaultTree();
    },
    [flushAllPendingSaves, refreshVaultTree],
  );

  const handleDeleteEntry = useCallback(
    async (relPath: string) => {
      await flushAllPendingSaves();
      await deleteEntry(relPath);
      const currentPath = vaultPathRef.current;
      const tree = currentPath ? await openVault(currentPath) : [];
      if (!mountedRef.current) {
        return;
      }
      setVaultTree(tree);

      const current = activeNoteRef.current;
      if (
        current &&
        (current.relPath === relPath ||
          current.relPath.startsWith(`${relPath}/`))
      ) {
        const remaining = collectAllNotePaths(tree);
        if (remaining.length > 0) {
          const fallback = await loadNote(remaining[0]);
          if (mountedRef.current) {
            setActiveNote(fallback);
          }
        } else {
          setActiveNote(null);
        }
      }
    },
    [flushAllPendingSaves],
  );

  const handleToggleMouseDrawing = useCallback(() => {
    setAllowMouseDrawing((prev) => {
      const next = !prev;
      void saveAppConfig({
        lastVaultPath: vaultPathRef.current,
        allowMouseDrawing: next,
      });
      return next;
    });
  }, []);

  const handleSidecarChange = useCallback((nextSidecar: NoteSidecar) => {
    setActiveNote((prev) => {
      if (!prev || prev.relPath !== nextSidecar.noteRelPath) {
        return prev;
      }
      return {
        ...prev,
        sidecar: nextSidecar,
      };
    });
  }, []);

  const handleTranscribeSelection = useCallback(
    async (request: ConversionRequest): Promise<ConversionResponse> => {
      const response = await transcribeStrokes(request);
      if (
        request.kind === "math_inline" ||
        request.kind === "math_block"
      ) {
        const check = validateLatexWithKatex(response.rawOutput);
        if (!check.valid) {
          pushToast(
            "warning",
            "Aviso de sintaxe LaTeX detectado após OCR — revise a linha inserida no editor.",
          );
          requestAnimationFrame(() => {
            editorRef.current?.focus();
          });
        } else if (response.warnings.length > 0) {
          pushToast("warning", response.warnings[0]);
        }
      } else if (response.warnings.length > 0) {
        pushToast("warning", response.warnings[0]);
      }
      return response;
    },
    [pushToast],
  );

  const handleNavigateWikilink = useCallback(
    async (target: string) => {
      const resolved = resolveWikilinkInTree(vaultTree, target);
      if (resolved) {
        await handleSelectNote(resolved);
        return;
      }
      if (!vaultPathRef.current) {
        pushToast("warning", "Abra um Vault antes de navegar por wikilinks.");
        return;
      }
      try {
        const newRel = normalizeNoteTarget(target);
        await handleCreateNote(newRel);
        pushToast("info", `Nota criada: ${newRel}`);
      } catch (err) {
        pushToast(
          "error",
          formatErrorMessage(err, `Não foi possível abrir '${target}'.`),
        );
      }
    },
    [handleCreateNote, handleSelectNote, pushToast, vaultTree],
  );

  const activeNoteTitle = activeNote
    ? activeNote.relPath.split("/").pop() ?? activeNote.relPath
    : "Nenhuma nota aberta";

  const sidebarSlot = (
    <VaultSidebar
      vaultName={vaultName}
      tree={vaultTree}
      activeNoteRelPath={activeNote?.relPath ?? null}
      onOpenVault={handleOpenVault}
      onSelectNote={handleSelectNote}
      onCreateNote={handleCreateNote}
      onCreateFolder={handleCreateFolder}
      onRenameEntry={handleRenameEntry}
      onDeleteEntry={handleDeleteEntry}
      onSearchVault={searchVault}
      onOpenSearch={() => setQuickSearchOpen(true)}
    />
  );

  const canvasSlot = (
    <InkCanvasPane
      ref={canvasRef}
      sidecar={activeNote?.sidecar ?? null}
      theme={theme}
      allowMouseDrawing={allowMouseDrawing}
      highlightConverted={highlightConverted}
      onHighlightConvertedChange={setHighlightConverted}
      onSidecarChange={handleSidecarChange}
      onSaveSidecar={async (sidecar) => {
        await saveSidecar(sidecar.noteRelPath, sidecar);
      }}
      onTranscribeSelection={handleTranscribeSelection}
      onExportSvgAsset={async (noteRelPath, svgContent) => {
        const embed = await saveSvgAsset(noteRelPath, svgContent);
        const match = embed.match(/!\[\[([^\]]+)\]\]/);
        if (match?.[1]) {
          savedSvgCacheRef.current.set(match[1], svgContent);
        }
        return embed;
      }}
      onConvertedOutput={(formattedMarkdown, kind) => {
        editorRef.current?.insertSnippetAtCursor(
          formattedMarkdown,
          kind === "math_block" || kind === "svg" ? "block" : "inline",
        );
      }}
      onError={(msg) => pushToast("error", msg)}
    />
  );

  const editorSlot = activeNote ? (
    <MarkdownLiveEditor
      ref={editorRef}
      noteRelPath={activeNote.relPath}
      initialMarkdown={activeNote.markdown}
      vaultRootPath={vaultPath}
      onChange={(nextMarkdown) => {
        if (activeNoteRef.current?.relPath === activeNote.relPath) {
          activeNoteRef.current = {
            ...activeNoteRef.current,
            markdown: nextMarkdown,
          };
        }
      }}
      onSave={saveMarkdown}
      onSaveError={(_relPath, err) => {
        pushToast(
          "error",
          formatErrorMessage(err, "Erro ao salvar alterações da nota."),
        );
      }}
      onNavigateWikilink={(target) => void handleNavigateWikilink(target)}
      onListWikilinkTargets={listWikilinkTargets}
      readSvgContent={async (resolvedSrc, rawTarget) => {
        const cached = savedSvgCacheRef.current.get(rawTarget.trim());
        if (cached) {
          return cached;
        }
        if (typeof fetch === "function" && /^https?:\/\//i.test(resolvedSrc)) {
          try {
            const res = await fetch(resolvedSrc);
            if (res.ok) {
              return await res.text();
            }
          } catch {
            // Fall back to <img> rendering when asset fetch is unavailable.
          }
        }
        return null;
      }}
      themeOverride={theme}
      initialCursorPosition="end"
    />
  ) : (
    <div className="placeholder-panel">
      <div className="placeholder-card">
        <strong>Nenhuma nota aberta</strong>
        <p className="placeholder-muted">
          {vaultName
            ? "Selecione ou crie uma nota na barra lateral para editar Markdown e LaTeX."
            : "Abra uma pasta como Vault para começar suas anotações manuscritas."}
        </p>
        {!vaultName && (
          <button
            type="button"
            className="touch-target"
            onClick={() => void handleOpenVault()}
          >
            <span>Abrir Vault...</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <SplitViewShell
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        splitRatio={splitRatio}
        onSplitRatioChange={setSplitRatio}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((prev) => !prev)}
        vaultName={vaultName}
        onOpenVault={() => void handleOpenVault()}
        activeNoteTitle={activeNoteTitle}
        modelStatus={modelSetup.status}
        modelStatusLoading={modelSetup.loading}
        onOpenModelStatus={() => {
          modelSetup.openModal();
          void modelSetup.refreshStatus();
        }}
        allowMouseDrawing={allowMouseDrawing}
        onToggleMouseDrawing={handleToggleMouseDrawing}
        sidebarSlot={sidebarSlot}
        canvasSlot={canvasSlot}
        editorSlot={editorSlot}
      />

      <QuickSearchModal
        isOpen={quickSearchOpen}
        onOpen={() => setQuickSearchOpen(true)}
        onClose={() => setQuickSearchOpen(false)}
        onSelectNote={handleSelectNote}
        onSearchVault={searchVault}
        enableGlobalShortcuts={true}
      />

      <ModelSetupModal
        isOpen={modelSetup.isOpen}
        status={modelSetup.status}
        loading={modelSetup.loading}
        busyAction={modelSetup.busyAction}
        progress={modelSetup.progress}
        error={modelSetup.error}
        onStartDownload={modelSetup.startDownload}
        onImportPack={modelSetup.importPack}
        onDismiss={modelSetup.closeModal}
        onRefresh={() => void modelSetup.refreshStatus()}
      />

      {toasts.length > 0 && (
        <div
          className="inkmd-toast-stack"
          role="status"
          aria-live="polite"
          data-testid="inkmd-toast-stack"
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`inkmd-toast inkmd-toast-${toast.kind}`}
            >
              <span>{toast.message}</span>
              <button
                type="button"
                className="inkmd-toast-close"
                aria-label="Fechar aviso"
                onClick={() => dismissToast(toast.id)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <InkMdShell />
    </ThemeProvider>
  );
}

export default App;
