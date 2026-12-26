# Features (`src/features`)

## Overview
Groups InkMD's primary frontend vertical feature slices: the dual-layer handwriting ink canvas, the CodeMirror 6 Markdown Live Preview editor (and its CodeMirror extensions), the offline ONNX model onboarding/status workflow, and the Obsidian-compatible Vault explorer sidebar with quick search.

## Subdirectories & Boundaries
- [canvas](./canvas/README.md) — Dual-layer handwriting canvas (`InkCanvasPane`, `CanvasSurface`), palm-rejecting pointer/gesture state machine (`pointerStateMachine`), 2D stroke/background rendering (`strokeRenderer`), geometry/hit-testing (`geometry`), floating lasso conversion menu (`LassoFloatingMenu`), toolbar (`CanvasToolbar`), and per-note undo/redo history (`undoHistory`).
- [editor](./editor/README.md) — CodeMirror 6 Markdown Live Preview editor (`MarkdownLiveEditor`), collapsible touch formatting toolbar (`TouchToolbar`), deterministic cursor insertion (`cursorInsertion`), KaTeX validation/rendering (`latexValidation`), and child CodeMirror extensions ([editor/extensions](./editor/extensions/README.md)).
- [model-setup](./model-setup/README.md) — Offline ONNX model setup modal (`ModelSetupModal`), readiness/provider status badge (`ModelStatusBadge`), and status/download/import state hook (`useModelSetup`).
- [vault-sidebar](./vault-sidebar/README.md) — Vault file explorer sidebar (`VaultSidebar`), recursive tree rows with inline CRUD (`VaultTreeItem`), debounced quick search dialog (`QuickSearchModal`), and cross-platform entry path validation (`pathValidation`).
