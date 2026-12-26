# Editor (`src/features/editor`)

## Overview
Implements InkMD's Markdown Live Preview editor pane (`MarkdownLiveEditor`) built on CodeMirror 6, including a collapsible touch-friendly formatting toolbar (`TouchToolbar`), deterministic cursor-aware snippet and toolbar edit calculation (`cursorInsertion`), and non-throwing KaTeX validation/rendering (`latexValidation`). Integrates with the CodeMirror extensions in `./extensions/README.md` for live math/embed/wikilink preview, theming, and `[[...]]` autocomplete.

## Interface
- `[index.ts:*]` Barrel module re-exporting `MarkdownLiveEditor`, `MarkdownLiveEditorHandle`, `MarkdownLiveEditorProps`, `TouchToolbar`, `TouchToolbarAction`, `TouchToolbarProps`, `validateLatexWithKatex`, `renderKatexHtml`, `LatexValidationResult`, `KatexRenderResult`, `computeSnippetInsertion`, `computeToolbarActionEdit`, `clampSelectionRange`, `SelectionRange`, `TextEditWithCursor`, `TouchToolbarEditAction`, and from `./extensions/livePreview`: `resolveVaultAssetPath` and `sanitizeSvgMarkup`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` `forwardRef<MarkdownLiveEditorHandle, MarkdownLiveEditorProps>` React component hosting CodeMirror 6 with live preview, wikilink autocomplete, debounced autosave, theme synchronization, status bar, and optional `TouchToolbar`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditorProps]` Props interface (`noteRelPath`, `initialMarkdown`, `vaultRootPath?`, `onChange?`, `onSave?`, `onSaveError?`, `onNavigateWikilink?`, `onListWikilinkTargets?`, `resolveEmbedSrc?`, `readSvgContent?`, `themeOverride?`, `showTouchToolbar?`, `initialCursorPosition?`).
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditorHandle]` Imperative ref interface exposing `insertSnippetAtCursor(snippet, mode)`, `flushSave()`, `goToLine(lineNumber)`, `focus()`, `getMarkdown()`, `getLastSelection()`, `undo()`, and `redo()`.
- `[TouchToolbar.tsx:TouchToolbar]` `(props: TouchToolbarProps) => JSX.Element` — collapsible touch toolbar with 16 Markdown, LaTeX, and editing buttons grouped into `structure`, `math`, and `edit`.
- `[TouchToolbar.tsx:TouchToolbarAction]` Union type `TouchToolbarEditAction | "backspace" | "undo" | "redo"`.
- `[TouchToolbar.tsx:TouchToolbarProps]` Props interface (`onAction`, `collapsed?`, `defaultCollapsed?`, `onToggleCollapsed?`, `canUndo?`, `canRedo?`).
- `[cursorInsertion.ts:clampSelectionRange]` `(range: SelectionRange, docLength: number) => SelectionRange` — truncates, bounds to `[0, docLength]`, and orders selection endpoints.
- `[cursorInsertion.ts:computeSnippetInsertion]` `(docText: string, range: SelectionRange, snippet: string, mode: "inline" | "block") => TextEditWithCursor | null` — computes inline/block insertion changes and resulting collapsed cursor position.
- `[cursorInsertion.ts:computeToolbarActionEdit]` `(docText: string, range: SelectionRange, action: TouchToolbarEditAction) => TextEditWithCursor` — computes text replacement and selection range for touch toolbar edit actions.
- `[cursorInsertion.ts:SelectionRange]`, `[cursorInsertion.ts:TextEditWithCursor]`, `[cursorInsertion.ts:TouchToolbarEditAction]` Cursor edit data structures and action union type.
- `[latexValidation.ts:validateLatexWithKatex]` `(latex: string) => LatexValidationResult` — validates LaTeX syntax using KaTeX strict throwing mode without throwing.
- `[latexValidation.ts:renderKatexHtml]` `(latex: string, displayMode: boolean) => KatexRenderResult` — renders LaTeX to HTML non-throwing alongside validation status.
- `[latexValidation.ts:LatexValidationResult]`, `[latexValidation.ts:KatexRenderResult]` KaTeX validation and render result interfaces.
- Subdirectories:
  - [extensions](./extensions/README.md) — CodeMirror 6 light/dark theme (`editorTheme.ts`), Obsidian-style live-preview decorations and SVG sanitization (`livePreview.ts`), and `[[...]]` wikilink autocomplete (`wikilinkAutocomplete.ts`).

## Invariants
- `[MarkdownLiveEditor.tsx:useSafeTheme]` Resolves theme in precedence order: `themeOverride` -> `useTheme().theme` (catching missing provider) -> `document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` Autosave debounce is fixed at `SAVE_DEBOUNCE_MS = 500`; `pendingDirtyRef` tags edits with `{ noteRelPath, markdown, sessionId }` so late completions or failures from prior sessions cannot overwrite the active session's `saveStatus` or `pendingDirtyRef`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` On `flushSave` error for the active note/session with no newer queued edit, `pendingDirtyRef` is restored, `saveStatus` reverts to `"dirty"`, and the error is rethrown.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` Switching `noteRelPath` flushes any pending outgoing save first, increments `noteSessionIdRef`, creates a fresh `EditorState` (resetting undo/redo history) via `view.setState`, and suppresses `onChange`/autosave via `suppressDocChangeRef = true`; same-note `initialMarkdown` updates apply only when `pendingDirtyRef.current === null && initialMarkdown !== currentDoc`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` `initialCursorPosition` defaults to `"start"` (`0`, or `initialMarkdown.length` for `"end"`); `insertSnippetAtCursor` and `handleToolbarAction` target `view.state.selection.main` when focused or clamped `lastSelectionRef.current` when unfocused, tagging edits with `isolateHistory.of("full")` and `scrollIntoView: true`; `goToLine` clamps `lineNumber` to `[1, view.state.doc.lines]`.
- `[TouchToolbar.tsx:TouchToolbar]` Collapse state resolves via `collapsed ?? internalCollapsed` (`defaultCollapsed = false`); every button calls `e.preventDefault()` on `onPointerDown` (`preserveEditorFocus`) to keep focus in CodeMirror; `"undo"`/`"redo"` buttons disable when `!canUndo`/`!canRedo`.
- `[cursorInsertion.ts:clampSelectionRange]` Truncates endpoints with `Math.trunc`, clamps to `[0, Math.max(0, docLength)]`, and enforces `from <= to`.
- `[cursorInsertion.ts:computeSnippetInsertion]` Returns `null` for empty snippets (or empty after stripping outer newlines in block mode); inline mode prepends a single space only when `from > 0`, preceding char is `\S`, and snippet does not start with `\s`; block mode normalizes `\n\n` boundaries before and after the block and places the cursor after the trailing `\n\n`.
- `[cursorInsertion.ts:computeToolbarActionEdit]` Line-prefix actions (`h1`, `h2`, `list`) toggle or replace existing `^#{1,6}\s+` prefixes via `toggleLinePrefix`; wrapper actions wrap non-empty selections (cursor after closing delimiter) or insert empty delimiters (cursor inside); `frac` places cursor in denominator `{}` when wrapping selection or numerator `{}` when empty.
- `[latexValidation.ts:validateLatexWithKatex]` / `[latexValidation.ts:renderKatexHtml]` Never throw; `renderKatexHtml` falls back to HTML-escaped `<span class="katex-error">...</span>` on unexpected KaTeX exceptions.

## Side Effects
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` Imports `katex/dist/katex.min.css` and `./editor.css`; reads `data-theme` attribute from `document.documentElement` in `[MarkdownLiveEditor.tsx:useSafeTheme]`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` Creates and destroys a CodeMirror `EditorView` attached to `containerRef.current`, flushing pending saves on unmount and note switches; dispatches `Compartment.reconfigure`, `view.setState`, document/selection transactions, `undo`/`redo`/`deleteCharBackward`, and `view.focus()`.
- `[MarkdownLiveEditor.tsx:MarkdownLiveEditor]` Manages `500 ms` `setTimeout` autosave timers, calls `onSave` or Tauri IPC `saveMarkdown` (from `../../shared/ipc`), calls `onSaveError` on failure, calls `onChange` on document edits, and fetches wikilink targets via `onListWikilinkTargets` or dynamic import of `listWikilinkTargets` (from `../../shared/ipc`).
- `[TouchToolbar.tsx:TouchToolbar]` Calls `e.preventDefault()` on `pointerdown`, mutates local collapse state when uncontrolled, and invokes `onToggleCollapsed` / `onAction`.
- `[latexValidation.ts:validateLatexWithKatex]` / `[latexValidation.ts:renderKatexHtml]` Invoke `katex.renderToString`.

## Verification
- Run: `npm test`
