import "katex/dist/katex.min.css";
import "./editor.css";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import {
  defaultKeymap,
  deleteCharBackward,
  history,
  historyKeymap,
  isolateHistory,
  redo as cmRedo,
  redoDepth,
  undo as cmUndo,
  undoDepth,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { useTheme, type ThemeMode } from "../../app/ThemeContext";
import { saveMarkdown } from "../../shared/ipc";
import {
  clampSelectionRange,
  computeSnippetInsertion,
  computeToolbarActionEdit,
  type SelectionRange,
} from "./cursorInsertion";
import { createEditorThemeExtension } from "./extensions/editorTheme";
import {
  createLivePreviewExtensions,
  livePreviewConfigCompartment,
  livePreviewConfigFacet,
  type LivePreviewConfigRef,
} from "./extensions/livePreview";
import { createWikilinkAutocomplete } from "./extensions/wikilinkAutocomplete";
import { TouchToolbar, type TouchToolbarAction } from "./TouchToolbar";

const SAVE_DEBOUNCE_MS = 500;

export interface MarkdownLiveEditorProps {
  noteRelPath: string;
  initialMarkdown: string;
  vaultRootPath?: string | null;
  onChange?: (markdown: string) => void;
  onSave?: (noteRelPath: string, markdown: string) => Promise<void>;
  onSaveError?: (noteRelPath: string, error: unknown) => void;
  onNavigateWikilink?: (target: string) => void;
  onListWikilinkTargets?: () => Promise<string[]>;
  resolveEmbedSrc?: (rawTarget: string, noteRelPath: string) => string;
  readSvgContent?: (
    resolvedSrc: string,
    rawTarget: string,
  ) => Promise<string | null>;
  themeOverride?: ThemeMode;
  showTouchToolbar?: boolean;
  initialCursorPosition?: "start" | "end";
}

export interface MarkdownLiveEditorHandle {
  insertSnippetAtCursor: (snippet: string, mode: "inline" | "block") => void;
  flushSave: () => Promise<void>;
  goToLine: (lineNumber: number) => void;
  focus: () => void;
  getMarkdown: () => string;
  getLastSelection: () => SelectionRange;
  undo: () => boolean;
  redo: () => boolean;
}

function useSafeTheme(themeOverride?: ThemeMode): ThemeMode {
  let ctxTheme: ThemeMode | null = null;
  try {
    ctxTheme = useTheme().theme;
  } catch {
    ctxTheme = null;
  }
  if (themeOverride) {
    return themeOverride;
  }
  if (ctxTheme) {
    return ctxTheme;
  }
  if (
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme") === "dark"
  ) {
    return "dark";
  }
  return "light";
}

export const MarkdownLiveEditor = forwardRef<
  MarkdownLiveEditorHandle,
  MarkdownLiveEditorProps
>(function MarkdownLiveEditor(
  {
    noteRelPath,
    initialMarkdown,
    vaultRootPath = null,
    onChange,
    onSave,
    onSaveError,
    onNavigateWikilink,
    onListWikilinkTargets,
    resolveEmbedSrc,
    readSvgContent,
    themeOverride,
    showTouchToolbar = true,
    initialCursorPosition = "start",
  },
  ref,
) {
  const theme = useSafeTheme(themeOverride);
  const themeRef = useRef<ThemeMode>(theme);
  themeRef.current = theme;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartmentRef = useRef(new Compartment());

  const isMountedRef = useRef<boolean>(true);
  const lastSelectionRef = useRef<SelectionRange>({ from: 0, to: 0 });
  const activeNotePathRef = useRef<string>(noteRelPath);
  const noteSessionIdRef = useRef<number>(1);
  const pendingDirtyRef = useRef<{
    noteRelPath: string;
    markdown: string;
    sessionId: number;
  } | null>(null);
  const prevInitialMarkdownRef = useRef<string>(initialMarkdown);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suppressDocChangeRef = useRef<boolean>(false);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;

  const onSaveErrorRef = useRef(onSaveError);
  onSaveErrorRef.current = onSaveError;

  const onListWikilinkTargetsRef = useRef(onListWikilinkTargets);
  onListWikilinkTargetsRef.current = onListWikilinkTargets;

  const livePreviewConfigRef = useRef<LivePreviewConfigRef>({
    current: {
      noteRelPath,
      vaultRootPath,
      onNavigateWikilink,
      resolveEmbedSrc,
      readSvgContent,
    },
  });
  livePreviewConfigRef.current.current = {
    noteRelPath,
    vaultRootPath,
    onNavigateWikilink,
    resolveEmbedSrc,
    readSvgContent,
  };

  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "dirty">(
    "saved",
  );
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const clearSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const flushSave = useCallback(async (): Promise<void> => {
    clearSaveTimer();
    const snapshot = pendingDirtyRef.current;
    if (!snapshot) {
      return;
    }

    pendingDirtyRef.current = null;
    if (isMountedRef.current) {
      setSaveStatus("saving");
      setSaveError(null);
    }

    try {
      const saveFn = onSaveRef.current ?? saveMarkdown;
      await saveFn(snapshot.noteRelPath, snapshot.markdown);
      if (
        isMountedRef.current &&
        pendingDirtyRef.current === null &&
        noteSessionIdRef.current === snapshot.sessionId
      ) {
        setSaveStatus("saved");
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Erro ao salvar nota Markdown.";
      const sameSession =
        noteSessionIdRef.current === snapshot.sessionId &&
        activeNotePathRef.current === snapshot.noteRelPath;

      if (sameSession && pendingDirtyRef.current === null) {
        pendingDirtyRef.current = snapshot;
      }

      onSaveErrorRef.current?.(snapshot.noteRelPath, err);

      if (isMountedRef.current) {
        if (sameSession) {
          setSaveError(msg);
          setSaveStatus("dirty");
        } else {
          setSaveError(`Erro ao salvar "${snapshot.noteRelPath}": ${msg}`);
        }
      }
      throw err;
    }
  }, [clearSaveTimer]);

  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;

  const scheduleDebouncedSave = useCallback(
    (docText: string) => {
      pendingDirtyRef.current = {
        noteRelPath: activeNotePathRef.current,
        markdown: docText,
        sessionId: noteSessionIdRef.current,
      };
      setSaveStatus("dirty");
      setSaveError(null);

      clearSaveTimer();
      saveTimerRef.current = setTimeout(() => {
        void flushSaveRef.current().catch(() => {
          // Error already captured in saveError state / onSaveError
        });
      }, SAVE_DEBOUNCE_MS);
    },
    [clearSaveTimer],
  );

  const createExtensions = useCallback(
    (initialTheme: ThemeMode) => [
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      markdown(),
      EditorView.lineWrapping,
      themeCompartmentRef.current.of(createEditorThemeExtension(initialTheme)),
      createLivePreviewExtensions(livePreviewConfigRef.current),
      createWikilinkAutocomplete(async () => {
        if (onListWikilinkTargetsRef.current) {
          return onListWikilinkTargetsRef.current();
        }
        const { listWikilinkTargets } = await import("../../shared/ipc");
        return listWikilinkTargets();
      }),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          const sel = update.state.selection.main;
          lastSelectionRef.current = clampSelectionRange(
            { from: sel.from, to: sel.to },
            update.state.doc.length,
          );
          setCanUndo(undoDepth(update.state) > 0);
          setCanRedo(redoDepth(update.state) > 0);
        }

        if (update.docChanged && !suppressDocChangeRef.current) {
          const docText = update.state.doc.toString();
          onChangeRef.current?.(docText);
          scheduleDebouncedSave(docText);
        }
      }),
    ],
    [scheduleDebouncedSave],
  );

  const createExtensionsRef = useRef(createExtensions);
  createExtensionsRef.current = createExtensions;

  // Mount CodeMirror once
  useEffect(() => {
    const host = containerRef.current;
    if (!host) {
      return;
    }
    isMountedRef.current = true;
    prevInitialMarkdownRef.current = initialMarkdown;

    const startOffset =
      initialCursorPosition === "end" ? initialMarkdown.length : 0;
    const startState = EditorState.create({
      doc: initialMarkdown,
      selection: { anchor: startOffset },
      extensions: createExtensionsRef.current(themeRef.current),
    });

    const view = new EditorView({
      state: startState,
      parent: host,
    });
    viewRef.current = view;
    lastSelectionRef.current = { from: startOffset, to: startOffset };
    pendingDirtyRef.current = null;

    return () => {
      isMountedRef.current = false;
      void flushSaveRef.current().catch(() => {
        // Ignore unhandled rejection on unmount; onSaveError already invoked if provided
      });
      view.destroy();
      viewRef.current = null;
    };
    // Mount only once; prop updates handled by dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure Light/Dark theme smoothly without losing cursor or history
  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(
        createEditorThemeExtension(theme),
      ),
    });
  }, [theme]);

  // Update Live Preview config compartment when note/vault/callbacks change
  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    view.dispatch({
      effects: livePreviewConfigCompartment.reconfigure(
        livePreviewConfigFacet.of({
          current: livePreviewConfigRef.current.current,
        }),
      ),
    });
  }, [
    noteRelPath,
    vaultRootPath,
    onNavigateWikilink,
    resolveEmbedSrc,
    readSvgContent,
  ]);

  // Handle note switching safely (flush old note first, never leak buffer to new note)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) {
      return;
    }

    if (activeNotePathRef.current !== noteRelPath) {
      void flushSaveRef.current().catch(() => {
        // Captured in state / onSaveError
      });
      noteSessionIdRef.current += 1;
      activeNotePathRef.current = noteRelPath;
      pendingDirtyRef.current = null;
      prevInitialMarkdownRef.current = initialMarkdown;
      const nextOffset =
        initialCursorPosition === "end" ? initialMarkdown.length : 0;
      lastSelectionRef.current = { from: nextOffset, to: nextOffset };
      setSaveError(null);
      setSaveStatus("saved");

      suppressDocChangeRef.current = true;
      try {
        const nextState = EditorState.create({
          doc: initialMarkdown,
          selection: { anchor: nextOffset },
          extensions: createExtensionsRef.current(themeRef.current),
        });
        view.setState(nextState);
        setCanUndo(false);
        setCanRedo(false);
      } finally {
        suppressDocChangeRef.current = false;
      }
      return;
    }

    if (initialMarkdown !== prevInitialMarkdownRef.current) {
      prevInitialMarkdownRef.current = initialMarkdown;
      const currentDoc = view.state.doc.toString();
      if (pendingDirtyRef.current === null && initialMarkdown !== currentDoc) {
        suppressDocChangeRef.current = true;
        try {
          view.dispatch({
            changes: { from: 0, to: currentDoc.length, insert: initialMarkdown },
            selection: { anchor: 0 },
          });
          lastSelectionRef.current = { from: 0, to: 0 };
        } finally {
          suppressDocChangeRef.current = false;
        }
      }
    }
  }, [noteRelPath, initialMarkdown]);

  const insertSnippetAtCursor = useCallback(
    (snippet: string, mode: "inline" | "block") => {
      const view = viewRef.current;
      if (!view) {
        return;
      }
      const docText = view.state.doc.toString();
      const targetRange = view.hasFocus
        ? clampSelectionRange(
            {
              from: view.state.selection.main.from,
              to: view.state.selection.main.to,
            },
            docText.length,
          )
        : clampSelectionRange(lastSelectionRef.current, docText.length);

      const edit = computeSnippetInsertion(docText, targetRange, snippet, mode);
      if (!edit) {
        return;
      }

      lastSelectionRef.current = {
        from: edit.selectionFrom,
        to: edit.selectionTo,
      };
      view.dispatch({
        changes: { from: edit.from, to: edit.to, insert: edit.insert },
        selection: {
          anchor: edit.selectionFrom,
          head: edit.selectionTo,
        },
        annotations: isolateHistory.of("full"),
        scrollIntoView: true,
      });
    },
    [],
  );

  const handleToolbarAction = useCallback((action: TouchToolbarAction) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }

    if (action === "undo") {
      cmUndo(view);
      return;
    }
    if (action === "redo") {
      cmRedo(view);
      return;
    }
    if (action === "backspace") {
      if (!view.hasFocus) {
        const range = clampSelectionRange(
          lastSelectionRef.current,
          view.state.doc.length,
        );
        view.dispatch({
          selection: { anchor: range.from, head: range.to },
        });
      }
      deleteCharBackward(view);
      return;
    }

    const docText = view.state.doc.toString();
    const range = view.hasFocus
      ? clampSelectionRange(
          {
            from: view.state.selection.main.from,
            to: view.state.selection.main.to,
          },
          docText.length,
        )
      : clampSelectionRange(lastSelectionRef.current, docText.length);

    const edit = computeToolbarActionEdit(docText, range, action);
    lastSelectionRef.current = {
      from: edit.selectionFrom,
      to: edit.selectionTo,
    };

    view.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: {
        anchor: edit.selectionFrom,
        head: edit.selectionTo,
      },
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
    });
  }, []);

  const goToLine = useCallback((lineNumber: number) => {
    const view = viewRef.current;
    if (!view) {
      return;
    }
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, lineNumber));
    const line = view.state.doc.line(clampedLine);
    lastSelectionRef.current = { from: line.from, to: line.from };
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.focus();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      insertSnippetAtCursor,
      flushSave,
      goToLine,
      focus: () => viewRef.current?.focus(),
      getMarkdown: () => viewRef.current?.state.doc.toString() ?? "",
      getLastSelection: () => ({ ...lastSelectionRef.current }),
      undo: () => (viewRef.current ? cmUndo(viewRef.current) : false),
      redo: () => (viewRef.current ? cmRedo(viewRef.current) : false),
    }),
    [insertSnippetAtCursor, flushSave, goToLine],
  );

  return (
    <div
      className="inkmd-editor-shell"
      data-testid="markdown-live-editor"
      data-theme={theme}
    >
      {showTouchToolbar && (
        <TouchToolbar
          onAction={handleToolbarAction}
          canUndo={canUndo}
          canRedo={canRedo}
        />
      )}

      <div className="inkmd-editor-status-bar app-chrome">
        <span data-testid="editor-note-path">{noteRelPath}</span>
        <span data-testid="editor-save-status">
          {saveError ? (
            <span className="inkmd-editor-save-error">{saveError}</span>
          ) : saveStatus === "saving" ? (
            "Salvando..."
          ) : saveStatus === "dirty" ? (
            "Alterações pendentes"
          ) : (
            "Salvo"
          )}
        </span>
      </div>

      <div
        ref={containerRef}
        className="inkmd-editor-cm-host selectable-text"
        data-testid="codemirror-container"
      />
    </div>
  );
});
