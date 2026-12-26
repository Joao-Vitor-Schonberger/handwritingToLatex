# App Shell (`src/app`)

## Overview

Application root package for InkMD that composes the top-level React tree, light/dark theme context, and split-view desktop shell. It wires together the vault sidebar, continuous ink canvas, Markdown/LaTeX live-preview editor, quick-search modal, ONNX model-setup modal, toast notifications, workspace session persistence, and Tauri IPC commands.

## Interface

- `[App.tsx:App]` — Named and default exported root React component (`export function App()`, `export default App`) wrapping the internal `InkMdShell` container inside `ThemeProvider`.
- `[SplitViewShell.tsx:ViewMode]` — Exported union type `"canvas" | "split" | "editor"` controlling active workspace panes.
- `[SplitViewShell.tsx:SplitViewShellProps]` — Exported props interface (`viewMode`, `onViewModeChange`, `splitRatio`, `onSplitRatioChange`, `sidebarOpen`, `onToggleSidebar`, `vaultName`, `onOpenVault`, `activeNoteTitle`, `modelStatus`, `modelStatusLoading?`, `onOpenModelStatus`, `allowMouseDrawing`, `onToggleMouseDrawing`, `sidebarSlot?`, `canvasSlot?`, `editorSlot?`).
- `[SplitViewShell.tsx:SplitViewShell]` — Exported layout component rendering the topbar, collapsible `<aside>` sidebar, resizable vertical split workspace, and slot fallbacks.
- `[ThemeContext.tsx:ThemeMode]` — Exported union type `"light" | "dark"`.
- `[ThemeContext.tsx:ThemeProviderProps]` — Exported props interface (`children: ReactNode`, `initialTheme?: ThemeMode`).
- `[ThemeContext.tsx:ThemeProvider]` — Exported React context provider managing active `ThemeMode` state and persistence.
- `[ThemeContext.tsx:useTheme]` — Exported React hook returning `{ theme: ThemeMode; setTheme: (theme: ThemeMode) => void; toggleTheme: () => void }`.

## Invariants

- `[ThemeContext.tsx:useTheme]` — Throws `Error("useTheme must be used within a ThemeProvider")` when called outside a `ThemeProvider`.
- `[ThemeContext.tsx:resolveInitialTheme]` — Resolves initial theme in strict precedence: valid `initialTheme` prop (`"light" | "dark"`), then valid `localStorage` entry under `[ThemeContext.tsx:THEME_STORAGE_KEY]` (`"inkmd:theme"`), defaulting to `"light"`.
- `[ThemeContext.tsx:safeReadStorage]` / `[ThemeContext.tsx:safeWriteStorage]` — Guard against missing `window` / `window.localStorage` and swallow storage access exceptions instead of throwing.
- `[SplitViewShell.tsx:clampRatio]` — Clamps `splitRatio` to `[MIN_SPLIT_RATIO, MAX_SPLIT_RATIO]` (`[0.2, 0.8]`) and falls back to `0.5` when `!Number.isFinite(ratio)`.
- `[SplitViewShell.tsx:handleSplitterPointerMove]` — Updates split ratio only when `activePointerIdRef.current === e.pointerId` and `splitContainerRef.current` has `rect.width > 0`, clamping to `[0.2, 0.8]` and rounding to 4 decimal places.
- `[SplitViewShell.tsx:endPointerDrag]` — Ends drag state and releases pointer capture only when `activePointerIdRef.current === e.pointerId`.
- `[SplitViewShell.tsx:handleSplitterKeyDown]` — Steps `clampedRatio` by `-0.05` (`ArrowLeft`) or `+0.05` (`ArrowRight`), clamped to `[0.2, 0.8]` and rounded to 4 decimal places.
- `[SplitViewShell.tsx:SplitViewShell]` — Keeps both `canvas-pane` and `editor-pane` sections mounted across `viewMode` changes via `display: "none"`, renders `role="separator"` only when `viewMode === "split"`, and renders the `<aside>` sidebar only when `sidebarOpen` is `true`.
- `[App.tsx:App]` — Always wraps `InkMdShell` inside `ThemeProvider` so downstream `useTheme()` calls have a valid context.
- `[App.tsx:InkMdShell]` — Flushes pending saves via `flushAllPendingSaves` (`Promise.allSettled` on `canvasRef.current?.flushPendingSave()` and `editorRef.current?.flushSave()`) before switching notes (`selectNoteInternal`), opening a vault (`openVaultByPath`), creating a note (`handleCreateNote`), renaming (`handleRenameEntry`), deleting (`handleDeleteEntry`), and closing the Tauri window (`onCloseRequested`).
- `[App.tsx:InkMdShell]` — Persists workspace state (`saveWorkspaceState`) only when `vaultPath` is non-null and `workspaceHydratedRef.current` is `true`; `openVaultByPath` sets `workspaceHydratedRef.current = false` before loading and restores it to `true` only after vault and session hydration complete.
- `[App.tsx:InkMdShell]` — Guards asynchronous state updates and toast dismissal timers with `mountedRef.current` (and `cancelled` in the startup config effect).
- `[App.tsx:InkMdShell]` — During session restoration in `openVaultByPath`, validates `ws.viewMode` against `"canvas" | "split" | "editor"`, checks `Number.isFinite(ws.splitRatio)`, applies `ws.theme` only when `window.localStorage.getItem("inkmd:theme")` is absent, and selects `ws.lastNoteRelPath` only if present in `availableNotes` (falling back to `availableNotes[0] ?? null`).
- `[App.tsx:InkMdShell]` — Caps concurrent toasts at 4 (`[...prev.slice(-3), newToast]`) in `pushToast` with a 4500ms auto-dismiss timeout.
- `[App.tsx:InkMdShell]` — `handleSidecarChange` updates `activeNote.sidecar` only when `prev && prev.relPath === nextSidecar.noteRelPath`.
- `[App.tsx:InkMdShell]` — `handleRenameEntry` reloads the active note when `current.relPath === oldRelPath` or ``current.relPath.startsWith(`${oldRelPath}/`)``; `handleDeleteEntry` switches to the first remaining note (or `null`) if the active note matches or is nested under the deleted path.
- `[App.tsx:InkMdShell]` — `handleNavigateWikilink` resolves existing targets first via `resolveWikilinkInTree`; if unresolved, requires `vaultPathRef.current` before creating a new normalized `.md` note.
- `[App.tsx:InkMdShell]` — Guards Tauri `onCloseRequested` with `closingAllowed` so `event.preventDefault()`, `flushAllPendingSaves()`, and `appWindow.close()` run once without re-intercepting window close.
- `[App.tsx:InkMdShell]` — Initializes `allowMouseDrawing` to `Boolean(import.meta.env.DEV)` before async config load, validates `math_inline`/`math_block` OCR outputs with `validateLatexWithKatex` in `handleTranscribeSelection`, and inserts `math_block` and `svg` conversions as `"block"` and other kinds as `"inline"` in `onConvertedOutput`.
- `[App.tsx:collectAllNotePaths]` — Orders root-level note `relPath`s before nested directory note `relPath`s.
- `[App.tsx:normalizeNoteTarget]` — Trims whitespace, replaces `\` with `/`, strips leading `/`, and appends `.md` unless already ending in `.md` (case-insensitive).
- `[App.tsx:resolveWikilinkInTree]` — Returns `null` for empty/whitespace targets; matches case-insensitively by full normalized path first before falling back to filename basename matching.

## Side Effects

- `[ThemeContext.tsx:safeReadStorage]` — Reads `window.localStorage.getItem("inkmd:theme")` during initial theme resolution.
- `[ThemeContext.tsx:ThemeProvider]` — Mutates `document.documentElement` (`setAttribute("data-theme", theme)` and `style.colorScheme = theme`) and writes `window.localStorage.setItem("inkmd:theme", theme)` via `safeWriteStorage` on every `theme` change.
- `[SplitViewShell.tsx:handleSplitterPointerDown]` / `[SplitViewShell.tsx:endPointerDrag]` — Calls `e.preventDefault()`, acquires pointer capture via `setPointerCapture?.(e.pointerId)`, and releases it via `releasePointerCapture?.(e.pointerId)`.
- `[SplitViewShell.tsx:handleSplitterPointerMove]` — Reads layout geometry via `splitContainerRef.current.getBoundingClientRect()` and invokes `onSplitRatioChange`.
- `[SplitViewShell.tsx:SplitViewShell]` — Invokes `toggleTheme()` from `ThemeContext` and parent prop callbacks on user interaction.
- `[App.tsx:InkMdShell]` — Invokes Tauri IPC commands from `../shared/ipc`: `loadAppConfig`, `saveAppConfig`, `openVault`, `loadWorkspaceState`, `saveWorkspaceState`, `loadNote`, `createNote`, `createFolder`, `renameEntry`, `deleteEntry`, `saveMarkdown`, `saveSidecar`, `saveSvgAsset`, `transcribeStrokes`, `searchVault`, and `listWikilinkTargets`.
- `[App.tsx:InkMdShell]` — Invokes `useModelSetup({ autoOpenWhenNotReady: true })` to check/manage ONNX model status, downloads, and offline pack imports.
- `[App.tsx:InkMdShell]` — Opens the native directory picker via `@tauri-apps/plugin-dialog` `open()` when `isTauriRuntime()` is `true` (defaulting to `"/demo-vault"` outside Tauri).
- `[App.tsx:InkMdShell]` — Registers/removes a `window` `"beforeunload"` listener; under Tauri runtime dynamically imports `@tauri-apps/api/window` to subscribe to `getCurrentWindow().onCloseRequested(...)`, prevent default close until pending saves flush, and invoke `appWindow.close()`.
- `[App.tsx:InkMdShell]` — Reads `window.localStorage.getItem("inkmd:theme")` during `openVaultByPath` session restore.
- `[App.tsx:InkMdShell]` — Schedules 4500ms `setTimeout` timers in `pushToast` and `requestAnimationFrame` callbacks in `selectNoteInternal` (`editorRef.current?.goToLine`) and `handleTranscribeSelection` (`editorRef.current?.focus`).
- `[App.tsx:InkMdShell]` — Mutates the in-memory `savedSvgCacheRef` `Map` when `saveSvgAsset` returns an `![[...]]` embed, and executes `fetch(resolvedSrc)` in `MarkdownLiveEditor`'s `readSvgContent` prop for uncached `http(s)://` URLs.
- `[App.tsx:InkMdShell]` — Invokes imperative ref methods on child components: `canvasRef.current?.flushPendingSave()`, `editorRef.current?.flushSave()`, `editorRef.current?.goToLine(...)`, `editorRef.current?.focus()`, and `editorRef.current?.insertSnippetAtCursor(...)`.

## Verification

- Run: `npm test`
