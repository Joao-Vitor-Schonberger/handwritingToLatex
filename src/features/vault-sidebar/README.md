# Vault Sidebar (`src/features/vault-sidebar`)

## Overview
Provides the Vault file explorer sidebar (`VaultSidebar`), recursive tree items with inline create/rename/delete workflows (`VaultTreeItem`), debounced full-text and filename quick search modal (`QuickSearchModal`), and cross-platform path validation/normalization utilities (`pathValidation`).

## Interface
- `[index.ts:*]` Barrel module re-exporting `VaultSidebar`, `VaultSidebarProps`, `VaultTreeItem`, `VaultTreeItemProps`, `QuickSearchModal`, `QuickSearchModalProps`, `validateEntryName`, `getParentRelPath`, `joinVaultRelPath`, `EntryKind`, and `NameValidationResult`.
- `[VaultSidebar.tsx:VaultSidebar]` `(props: VaultSidebarProps) => JSX.Element` — renders vault header actions, root inline creation form, recursive file tree (or empty state), and optional embedded `QuickSearchModal`.
- `[VaultSidebar.tsx:VaultSidebarProps]` Props interface (`vaultName`, `tree`, `activeNoteRelPath`, `onOpenVault?`, `onSelectNote`, `onCreateNote?`, `onCreateFolder?`, `onRenameEntry?`, `onDeleteEntry?`, `onSearchVault?`, `onTreeChanged?`, `onOpenSearch?`).
- `[VaultTreeItem.tsx:VaultTreeItem]` `(props: VaultTreeItemProps) => JSX.Element` — recursive tree row component supporting folder expand/collapse, note selection, inline note/folder creation inside folders, inline rename, and explicit delete confirmation.
- `[VaultTreeItem.tsx:VaultTreeItemProps]` Props interface for `VaultTreeItem`.
- `[QuickSearchModal.tsx:QuickSearchModal]` `(props: QuickSearchModalProps) => JSX.Element | null` — quick search dialog with debounced vault queries, keyboard navigation, and optional global shortcut listeners (`enableGlobalShortcuts` defaults to `true`).
- `[QuickSearchModal.tsx:QuickSearchModalProps]` Props interface (`isOpen`, `onOpen`, `onClose`, `onSelectNote`, `onSearchVault?`, `enableGlobalShortcuts?`).
- `[pathValidation.ts:EntryKind]` Type `"note" | "folder"`.
- `[pathValidation.ts:NameValidationResult]` Discriminated union `{ ok: true; normalizedName: string } | { ok: false; error: string }`.
- `[pathValidation.ts:validateEntryName]` `(rawName: string, kind: EntryKind) => NameValidationResult` — validates and normalizes note and folder names against Windows/vault rules.
- `[pathValidation.ts:getParentRelPath]` `(relPath: string) => string` — returns normalized parent vault-relative path or `""` for root entries.
- `[pathValidation.ts:joinVaultRelPath]` `(parentRelPath: string, name: string) => string` — normalizes and joins vault-relative path segments with `"/"`.

## Invariants
- `[pathValidation.ts:validateEntryName]` Rejects ASCII control characters (`<= 0x1f`), empty/whitespace-only names, `"."`, `".."`, any substring `".."`, invalid filename characters (`/[<>:"|?*\\/]/`), and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`) against both the full name and stem before the first dot; for `kind === "note"`, appends `.md` if absent and rejects an empty base name before `.md`.
- `[pathValidation.ts:getParentRelPath]` / `[pathValidation.ts:joinVaultRelPath]` Always normalize `\` to `/` and strip leading/trailing slashes.
- `[QuickSearchModal.tsx:QuickSearchModal]` Renders `null` when `!isOpen`; debounces queries by `SEARCH_DEBOUNCE_MS (120 ms)`; drops stale async responses/errors via monotonic `latestSearchSeqRef`; skips searching whitespace-only queries; wraps `ArrowDown`/`ArrowUp` selection; selects on `Enter` only when `!loading && hits.length > 0`; closes on backdrop click only when `e.target === e.currentTarget`.
- `[QuickSearchModal.tsx:QuickSearchModal]` When `enableGlobalShortcuts` is true, capture-phase `Ctrl/Cmd+P` (no Shift/Alt) and `Ctrl/Cmd+Shift+F` (no Alt) call `onOpen()`, and `Escape` while open calls `onClose()`, calling `preventDefault()` and `stopPropagation()`.
- `[VaultSidebar.tsx:VaultSidebar]` Automatically expands all ancestor folders of `activeNoteRelPath` on mount and when `activeNoteRelPath` changes; validates root create input with `validateEntryName`; refreshes tree (`onTreeChanged`) before selecting a newly created note (`onSelectNote`); embeds its own `QuickSearchModal` only when `onOpenSearch` is undefined; default open-vault flow uses `"/demo-vault"` when `!isTauriRuntime()` and aborts if Tauri dialog returns a non-string.
- `[VaultTreeItem.tsx:VaultTreeItem]` Indents rows by `depth * 14 + 4 px`; renders folder creation actions and recursive child `<ul role="group">` only when `node.isDir` (and expanded with non-empty `children`); validates renames preserving parent path via `getParentRelPath` + `joinVaultRelPath` (no-op if unchanged); auto-expands target folder on create-in-folder; requires explicit delete confirmation before invoking `onDeleteEntry`.

## Side Effects
- `[QuickSearchModal.tsx:QuickSearchModal]` Registers/removes capture-phase `window` `keydown` listener; schedules/cancels `requestAnimationFrame` focus and `120 ms` `setTimeout` search timers; invokes `onSearchVault` or Tauri IPC `searchVault` (from `../../shared/ipc`); invokes `onOpen`, `onClose`, and `onSelectNote`.
- `[VaultSidebar.tsx:VaultSidebar]` Opens native folder picker via `@tauri-apps/plugin-dialog` `open()` when `onOpenVault` is omitted in Tauri runtime; falls back to Tauri IPC helpers `openVault`, `createNote`, `createFolder`, `renameEntry`, and `deleteEntry` (from `../../shared/ipc`) when corresponding callback props are omitted; mutates local expansion/form/error/busy/search UI state and invokes prop callbacks.
- `[VaultTreeItem.tsx:VaultTreeItem]` Mutates local inline form/confirmation/busy state and invokes folder toggle, note select, create, rename, and delete prop callbacks.

## Verification
- Run: `npm test`
