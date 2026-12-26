# Model Setup (`src/features/model-setup`)

## Overview
Manages the offline ONNX model bundle onboarding flow: tracks local model installation status and live download progress (`useModelSetup`), renders the first-run/settings setup modal with download and offline `.zip` pack import (`ModelSetupModal`), and provides a header status badge button (`ModelStatusBadge`).

## Interface
- `[index.ts:*]` Barrel module re-exporting `ModelSetupModal`, `ModelSetupModalProps`, `ModelStatusBadge`, `ModelStatusBadgeProps`, `useModelSetup`, `ImportPackResult`, `ModelSetupBusyAction`, `UseModelSetupOptions`, and `UseModelSetupResult`.
- `[ModelSetupModal.tsx:ModelSetupModal]` `(props: ModelSetupModalProps) => JSX.Element | null` — modal dialog displaying ONNX model installation status, progress bar, error alert, download/import/dismiss actions, and an optional manual `.zip` path form.
- `[ModelSetupModal.tsx:ModelSetupModalProps]` Props interface (`isOpen`, `status`, `loading?`, `busyAction`, `progress`, `error`, `onStartDownload`, `onImportPack`, `onDismiss`, `onRefresh?`).
- `[ModelStatusBadge.tsx:ModelStatusBadge]` `(props: ModelStatusBadgeProps) => JSX.Element` — touch-target status button indicating ONNX readiness/provider (`loading` defaults to `false`, `testId` defaults to `"model-status-btn"`).
- `[ModelStatusBadge.tsx:ModelStatusBadgeProps]` Props interface (`status`, `loading?`, `onClick`, `className?`, `testId?`).
- `[useModelSetup.ts:useModelSetup]` `(options?: UseModelSetupOptions) => UseModelSetupResult` — React hook managing model status queries, download progress event subscriptions, modal visibility/dismissal, model download, and offline `.zip` pack import.
- `[useModelSetup.ts:ModelSetupBusyAction]` Type `"idle" | "downloading" | "importing"`.
- `[useModelSetup.ts:UseModelSetupOptions]` Interface `{ autoOpenWhenNotReady?: boolean; pickZipFile?: () => Promise<string | null> }`.
- `[useModelSetup.ts:ImportPackResult]` Interface `{ needsManualPath: boolean }`.
- `[useModelSetup.ts:UseModelSetupResult]` Return interface exposing `status`, `loading`, `busyAction`, `progress`, `error`, `isOpen`, `dismissed`, `refreshStatus`, `openModal`, `closeModal`, `startDownload`, `importPack`, and `clearError`.

## Invariants
- `[ModelSetupModal.tsx:ModelSetupModal]` Returns `null` when `isOpen` is `false`; computes `isBusy = busyAction !== "idle"` and disables close, download, import, manual-zip submit, and dismiss controls while busy.
- `[ModelSetupModal.tsx:ModelSetupModal]` Falls back to `FALLBACK_MODELS` (`text_ocr` and `math_ocr` uninstalled) when `status?.installedModels` is absent or empty; clamps `progressPercent` to `[0, 100]` (`100` when `stage === "ready"` and `totalBytes <= 0`); reveals the manual `.zip` form only after `onImportPack()` resolves with `{ needsManualPath: true }`.
- `[ModelSetupModal.tsx:formatBytes]` Returns `"0 B"` when `bytes` is non-finite or `<= 0`.
- `[ModelStatusBadge.tsx:ModelStatusBadge]` Derives label and `aria-label` in strict precedence (`loading` -> `status?.ready` -> unconfigured fallback) and applies `"is-ready"` dot class only when `status?.ready` is truthy.
- `[useModelSetup.ts:useModelSetup]` Concurrency guard via `busyRef.current`: `startDownload` exits early and `importPack` returns `{ needsManualPath: false }` when already busy; both reset `busyRef.current = false` and `busyAction = "idle"` in `finally`.
- `[useModelSetup.ts:useModelSetup]` Auto-open guard in `refreshStatus`: sets `isOpen = true` only when `!next.ready && autoOpenWhenNotReady && !dismissedRef.current`; `closeModal` sets `dismissedRef.current = true` to block subsequent auto-opens.
- `[useModelSetup.ts:useModelSetup]` Path and runtime guards in `importPack`: rejects explicit whitespace-only paths with `{ needsManualPath: true }`; returns `{ needsManualPath: true }` when no path, no `pickZipFile`, and `!isTauriRuntime()`; returns `{ needsManualPath: false }` without invoking IPC if file selection yields empty/non-string.
- `[useModelSetup.ts:useModelSetup]` Both `startDownload` and `importPack` reset `progress` to `null` on error; effect `active` flag drops post-unmount progress events and immediately invokes late-resolving `unlisten` callbacks.

## Side Effects
- `[ModelSetupModal.tsx:ModelSetupModal]` Imports `./model-setup.css`; manages local `showManualZip`/`manualZipPath` state; invokes `onStartDownload`, `onImportPack`, and `onDismiss` callbacks.
- `[ModelStatusBadge.tsx:ModelStatusBadge]` Invokes `onClick` callback on button press.
- `[useModelSetup.ts:useModelSetup]` Subscribes to and cleans up Tauri download progress events via `onModelDownloadProgress` (from `../../shared/ipc`) and calls `refreshStatus()` in `useEffect`.
- `[useModelSetup.ts:useModelSetup]` Invokes Tauri IPC commands `getModelStatus`, `downloadModels`, and `importOfflineModelPack` (from `../../shared/ipc`), and opens the native `.zip` file dialog via `@tauri-apps/plugin-dialog` `open` (or custom `pickZipFile`) when `isTauriRuntime()` is true.

## Verification
- Run: `npm test`
