# Editor Extensions (`src/features/editor/extensions`)

## Overview
Provides the CodeMirror 6 extensions powering InkMD's Markdown Live Preview editor: light/dark theme styling and Markdown syntax highlighting (`editorTheme.ts`), Obsidian-style live-preview decorations for block/inline KaTeX math, sanitized inline SVG and image embeds, clickable wikilinks, and syntax-mark hiding (`livePreview.ts`), and `[[...]]` wikilink autocomplete (`wikilinkAutocomplete.ts`).

## Interface
- `[editorTheme.ts:createEditorThemeExtension]` `(theme: "light" | "dark") => Extension` — builds a CodeMirror theme combining `EditorView.theme` (CSS variables, dark/light selection/active-line/autocomplete tooltip styles) and `syntaxHighlighting(HighlightStyle)` for Markdown tags.
- `[livePreview.ts:LivePreviewConfig]` Configuration interface (`noteRelPath`, `vaultRootPath?`, `onNavigateWikilink?`, `resolveEmbedSrc?`, `readSvgContent?`).
- `[livePreview.ts:LivePreviewConfigRef]` Mutable ref wrapper `{ current: LivePreviewConfig }`.
- `[livePreview.ts:livePreviewConfigFacet]` `Facet<LivePreviewConfigRef, LivePreviewConfigRef>` supplying the active live-preview configuration ref to CodeMirror state.
- `[livePreview.ts:livePreviewConfigCompartment]` `Compartment` used to dynamically reconfigure `livePreviewConfigFacet`.
- `[livePreview.ts:resolveVaultAssetPath]` `(rawTarget: string, noteRelPath: string, vaultRootPath?: string | null) => string | null` — resolves Markdown/Obsidian embed target paths relative to `noteRelPath` within `vaultRootPath` via `resolveAssetUrl` (from `../../../shared/ipc`).
- `[livePreview.ts:sanitizeSvgMarkup]` `(rawSvg: string) => string | null` — parses and sanitizes inline SVG markup via `DOMParser`, returning a serialized safe SVG string or `null` if invalid/malformed.
- `[livePreview.ts:livePreviewField]` `StateField<DecorationSet>` supplying live-preview decorations via `EditorView.decorations.from(field)`.
- `[livePreview.ts:createLivePreviewExtensions]` `(configRef: LivePreviewConfigRef) => Extension` — bundles `livePreviewConfigCompartment.of(livePreviewConfigFacet.of(configRef))` and `livePreviewField`.
- `[wikilinkAutocomplete.ts:WikilinkTargetsFetcher]` Type `() => Promise<string[]>`.
- `[wikilinkAutocomplete.ts:createWikilinkCompletionSource]` `(getTargets?: WikilinkTargetsFetcher) => (context: CompletionContext) => Promise<CompletionResult | null>` — async completion source for `[[...` wikilinks (defaults `getTargets` to `listWikilinkTargets` from `../../../shared/ipc`).
- `[wikilinkAutocomplete.ts:createWikilinkAutocomplete]` `(getTargets?: WikilinkTargetsFetcher) => Extension` — returns `autocompletion({ override: [createWikilinkCompletionSource(getTargets)], activateOnTyping: true })`.

## Invariants
- `[editorTheme.ts:createEditorThemeExtension]` Passes `{ dark: theme === "dark" }` to `EditorView.theme` and sets `minHeight: "40px"` on `.cm-tooltip-autocomplete ul li` for touch ergonomics.
- `[livePreview.ts:livePreviewConfigFacet]` `combine` selects the last supplied ref or falls back to `DEFAULT_CONFIG_REF` (`{ current: { noteRelPath: "" } }`).
- `[livePreview.ts:isRangeActive]` A range `[from, to]` is active whenever any `SelectionRange` satisfies `r.from <= to && r.to >= from` (inclusive endpoints); active ranges bypass widget replacement and syntax hiding to reveal raw Markdown/LaTeX.
- `[livePreview.ts:overlapsAny]` / `[livePreview.ts:collectCodeRanges]` Fenced code blocks (` ```+ ` or `~~~+`, closed only by matching fence character) and inline code spans are recorded in `excludedForInline`; strict half-open overlap checks prevent conflicting decorations across passes.
- `[livePreview.ts:buildLivePreviewDecorations]` Applies passes in strict precedence: (1) block math `$$...$$`, (2) embeds `![[target|pipeArg]]` and `![alt](target)`, (3) wikilinks `[[target|label]]` not preceded by `!`, (4) single-line inline math `$...$` (excluding escaped `\$`, `$$`, excluded code ranges, and inner boundary whitespace), and (5) Lezer `syntaxTree` heading/blockquote/list/code classes and `HeaderMark`/`EmphasisMark`/`CodeMark` hiding; returns sorted `Decoration.set(decorations, true)`.
- `[livePreview.ts:livePreviewField]` Recomputes decorations only when `tr.docChanged || tr.selection || tr.reconfigured`.
- `[livePreview.ts:resolveVaultAssetPath]` Strips `|...` (except `data:` URLs) and `#...` fragments, rejects empty targets and `javascript:`/`vbscript:` schemes, passes `http://`, `https://`, `data:`, `asset:`, `blob:` verbatim, normalizes `\` to `/`, blocks `..` traversal above vault root (returning `null`), and delegates local paths to `resolveAssetUrl`.
- `[livePreview.ts:sanitizeSvgMarkup]` Requires `<svg[\s>/]`, `DOMParser`, root `svg` tag in null or SVG namespace, and zero `parsererror` elements; strips `FORBIDDEN_SVG_TAGS`, non-SVG namespace elements, CDATA/PI/comment nodes, `on*`/`srcdoc` attributes, unsafe URIs (checked by `[livePreview.ts:isSafeSvgUri]` after two entity/URI decode passes), and unsafe `style` values (`javascript:`, `vbscript:`, `expression(`, `data:`).
- `[livePreview.ts:MathWidget]` / `[livePreview.ts:WikilinkWidget]` / `[livePreview.ts:EmbedWidget]` Return `true` from `ignoreEvent()` so widgets own their DOM events; `EmbedWidget` upgrades to inline SVG only for `.svg` or `data:image/svg+xml` targets and keeps the `<img>` fallback if fetch, connectivity, or sanitization fails.
- `[wikilinkAutocomplete.ts:createWikilinkCompletionSource]` Matches `/\[\[([^\]\n]*)$/` only when not preceded by `!` (excluding `![[` embeds), filters case-insensitively with `filter: false`, detects existing trailing `]]` to avoid duplicates, and returns `null` on rejection or empty matches.

## Side Effects
- `[livePreview.ts:focusRangeInEditor]` Dispatches a CodeMirror selection transaction and calls `view.focus()`.
- `[livePreview.ts:resolveVaultAssetPath]` Calls `resolveAssetUrl` (from `../../../shared/ipc`).
- `[livePreview.ts:sanitizeSvgMarkup]` Instantiates `DOMParser` (and `XMLSerializer` if needed) and mutates the parsed DOM tree to strip disallowed nodes and attributes.
- `[livePreview.ts:MathWidget.toDOM]` Renders KaTeX HTML via `renderKatexHtml` (from `../latexValidation`), writes `innerHTML`, and binds a `pointerdown` handler to focus the underlying range.
- `[livePreview.ts:WikilinkWidget.toDOM]` Creates a `<button>` element and binds `pointerdown`/`click` handlers invoking `onNavigate(this.target)`.
- `[livePreview.ts:EmbedWidget.toDOM]` / `[livePreview.ts:EmbedWidget.tryUpgradeToInlineSvg]` Creates container and `<img>` DOM elements, asynchronously invokes `readSvgContent` or `fetch(src)` (or decodes `data:image/svg+xml`), and replaces the fallback `<img>` with a sanitized inline `<div class="inkmd-embed-svg">` when still connected.
- `[livePreview.ts:buildLivePreviewDecorations]` Invokes optional `config.resolveEmbedSrc(rawTarget, config.noteRelPath)`.
- `[wikilinkAutocomplete.ts:createWikilinkCompletionSource]` Calls async `getTargets()` (default `listWikilinkTargets` from `../../../shared/ipc`) and dispatches CodeMirror changes/selection on completion apply.

## Verification
- Run: `npm test`
