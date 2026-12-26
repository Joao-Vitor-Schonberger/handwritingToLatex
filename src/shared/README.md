# Shared (`src/shared`)

## Overview
Shared frontend contract and IPC bridge package for InkMD. It defines the canonical TypeScript domain types for ink strokes, note sidecars, vault trees, search hits, ONNX transcription/model management, and application/workspace state in `types.ts`, and provides typed Tauri v2 IPC command wrappers, event subscription, asset URL conversion, and an in-memory / `localStorage` fallback runtime for non-Tauri browser or test environments in `ipc.ts`.

## Interface

### Domain Types & Constants (`types.ts`)
- `[types.ts:PenColorRole]`: `"neutral" | "blue" | "red" | "green" | "amber"`.
- `[types.ts:ToolKind]`: `"pen" | "highlighter" | "eraser" | "lasso"`.
- `[types.ts:StrokeTool]`: `"pen" | "highlighter"`.
- `[types.ts:BackgroundPattern]`: `"dots" | "grid" | "lines" | "blank"`.
- `[types.ts:ConversionKind]`: `"text" | "math_inline" | "math_block" | "svg"`.
- `[types.ts:TranscriptionKind]`: `Exclude<ConversionKind, "svg">` (`"text" | "math_inline" | "math_block"`).
- `[types.ts:ExecutionProviderKind]`: `"DirectML" | "CPU" | "Uninitialized"`.
- `[types.ts:ModelId]`: `"text_ocr" | "math_ocr"`.
- `[types.ts:ModelDownloadStage]`: `"downloading" | "verifying" | "ready"`.
- `[types.ts:MODEL_DOWNLOAD_PROGRESS_EVENT]`: Constant event channel name `"model-download-progress"`.
- `[types.ts:StrokePoint]`: `{ x: number; y: number; pressure: number; t: number }`.
- `[types.ts:Stroke]`: `{ id: string; tool: StrokeTool; colorRole: PenColorRole; baseWidth: number; points: StrokePoint[]; bbox: [number, number, number, number]; converted: boolean }`.
- `[types.ts:Viewport]`: `{ scrollTop: number; zoom: number }`.
- `[types.ts:NoteSidecar]`: `{ schemaVersion: 1; noteRelPath: string; canvasHeight: number; background: BackgroundPattern; viewport: Viewport; strokes: Stroke[]; updatedAt: string }`.
- `[types.ts:VaultNode]`: `{ name: string; relPath: string; isDir: boolean; children?: VaultNode[] }`.
- `[types.ts:NotePayload]`: `{ relPath: string; markdown: string; sidecar: NoteSidecar }`.
- `[types.ts:SearchHit]`: `{ relPath: string; title: string; snippet: string; lineNumber?: number }`.
- `[types.ts:ConversionRequest]`: `{ noteRelPath: string; kind: TranscriptionKind; strokes: Stroke[] }`.
- `[types.ts:ConversionResponse]`: `{ kind: TranscriptionKind; rawOutput: string; formattedMarkdown: string; warnings: string[]; elapsedMs: number }`.
- `[types.ts:InstalledModelInfo]`: `{ id: ModelId; name: string; installed: boolean; sizeBytes: number }`.
- `[types.ts:ModelBundleStatus]`: `{ ready: boolean; modelsDir: string; executionProvider: ExecutionProviderKind; installedModels: InstalledModelInfo[] }`.
- `[types.ts:ModelDownloadProgress]`: `{ modelId: string; downloadedBytes: number; totalBytes: number; stage: ModelDownloadStage }`.
- `[types.ts:AppConfig]`: `{ lastVaultPath?: string | null; allowMouseDrawing?: boolean }`.
- `[types.ts:WorkspaceState]`: `{ lastNoteRelPath?: string | null; viewMode: "canvas" | "split" | "editor"; splitRatio: number; theme: "light" | "dark"; highlightConverted: boolean }`.

### Runtime Detection, IPC Wrappers & Mock Reset (`ipc.ts`)
- `[ipc.ts:isTauriRuntime]`: `isTauriRuntime(): boolean` — checks whether the Tauri desktop runtime is active.
- `[ipc.ts:resetMockIpcState]`: `resetMockIpcState(): void` — resets module-scoped mock state to initial seed values.
- `[ipc.ts:openVault]`: `openVault(vaultPath: string): Promise<VaultNode[]>` — invokes Tauri command `"open_vault"` with `{ vaultPath }`.
- `[ipc.ts:loadNote]`: `loadNote(relPath: string): Promise<NotePayload>` — invokes Tauri command `"load_note"` with `{ relPath }`.
- `[ipc.ts:saveMarkdown]`: `saveMarkdown(relPath: string, markdown: string): Promise<void>` — invokes Tauri command `"save_markdown"` with `{ relPath, markdown }`.
- `[ipc.ts:saveSidecar]`: `saveSidecar(relPath: string, sidecar: NoteSidecar): Promise<void>` — invokes Tauri command `"save_sidecar"` with `{ relPath, sidecar }`.
- `[ipc.ts:createNote]`: `createNote(relPath: string): Promise<NotePayload>` — invokes Tauri command `"create_note"` with `{ relPath }`.
- `[ipc.ts:createFolder]`: `createFolder(relPath: string): Promise<void>` — invokes Tauri command `"create_folder"` with `{ relPath }`.
- `[ipc.ts:renameEntry]`: `renameEntry(oldRelPath: string, newRelPath: string): Promise<void>` — invokes Tauri command `"rename_entry"` with `{ oldRelPath, newRelPath }`.
- `[ipc.ts:deleteEntry]`: `deleteEntry(relPath: string): Promise<void>` — invokes Tauri command `"delete_entry"` with `{ relPath }`.
- `[ipc.ts:searchVault]`: `searchVault(query: string): Promise<SearchHit[]>` — invokes Tauri command `"search_vault"` with `{ query }`.
- `[ipc.ts:listWikilinkTargets]`: `listWikilinkTargets(): Promise<string[]>` — invokes Tauri command `"list_wikilink_targets"`.
- `[ipc.ts:saveSvgAsset]`: `saveSvgAsset(noteRelPath: string, svgContent: string): Promise<string>` — invokes Tauri command `"save_svg_asset"` with `{ noteRelPath, svgContent }`.
- `[ipc.ts:getModelStatus]`: `getModelStatus(): Promise<ModelBundleStatus>` — invokes Tauri command `"get_model_status"`.
- `[ipc.ts:downloadModels]`: `downloadModels(): Promise<ModelBundleStatus>` — invokes Tauri command `"download_models"`.
- `[ipc.ts:importOfflineModelPack]`: `importOfflineModelPack(zipPath: string): Promise<ModelBundleStatus>` — invokes Tauri command `"import_offline_model_pack"` with `{ zipPath }`.
- `[ipc.ts:transcribeStrokes]`: `transcribeStrokes(request: ConversionRequest): Promise<ConversionResponse>` — invokes Tauri command `"transcribe_strokes"` with `{ request }`.
- `[ipc.ts:onModelDownloadProgress]`: `onModelDownloadProgress(handler: (progress: ModelDownloadProgress) => void): Promise<() => void>` — subscribes to Tauri event `[types.ts:MODEL_DOWNLOAD_PROGRESS_EVENT]` (`"model-download-progress"`) or mock progress listeners and returns an unsubscribe callback.
- `[ipc.ts:resolveAssetUrl]`: `resolveAssetUrl(absPath: string): string` — converts `absPath` via `@tauri-apps/api/core` `convertFileSrc` in Tauri runtime, or returns `absPath` unchanged in mock mode.
- `[ipc.ts:loadAppConfig]`: `loadAppConfig(): Promise<AppConfig>` — invokes Tauri command `"load_app_config"` with `localStorage` fallback.
- `[ipc.ts:saveAppConfig]`: `saveAppConfig(config: AppConfig): Promise<void>` — persists `AppConfig` to `localStorage` and invokes Tauri command `"save_app_config"` with `{ config }`.
- `[ipc.ts:loadWorkspaceState]`: `loadWorkspaceState(vaultPath?: string | null): Promise<WorkspaceState>` — invokes Tauri command `"load_workspace_state"` with `localStorage` and default-state fallback.
- `[ipc.ts:saveWorkspaceState]`: `saveWorkspaceState(workspace: WorkspaceState, vaultPath?: string | null): Promise<void>` — persists `WorkspaceState` to `localStorage` and invokes Tauri command `"save_workspace_state"` with `{ workspace }`.

## Invariants
- `[types.ts:NoteSidecar]`: `schemaVersion` is fixed to literal `1`.
- `[types.ts:Stroke]`: `bbox` is a 4-element numeric tuple `[number, number, number, number]`.
- `[types.ts:TranscriptionKind]`: Strictly excludes `"svg"` from `[types.ts:ConversionKind]`, allowing only `"text" | "math_inline" | "math_block"`.
- `[types.ts:MODEL_DOWNLOAD_PROGRESS_EVENT]`: Event channel string is fixed to `"model-download-progress"`.
- `[ipc.ts:isTauriRuntime]`: Returns `true` if and only if `typeof window !== "undefined"`, `"__TAURI_INTERNALS__" in window`, and `Boolean(window.__TAURI_INTERNALS__)` is truthy; all IPC wrappers dispatch to Tauri APIs when `true` and fall back to mock/browser behavior when `false`.
- `[ipc.ts:normalizeRelPath]`: Mock relative paths are trimmed and rejected with `Error("Caminho relativo inválido: '...'")` when empty, containing NUL (`\0`), or matching `/(%2e|%2f|%5c|%00)/i`; backslashes normalize to `"/"`, leading/trailing slashes are stripped, and paths are rejected with `Error("Travessia de caminho não permitida: '...'")` if empty or if any segment is empty, `"."`, `".."`, or contains `":"`.
- `[ipc.ts:defaultSidecar]`: Mock default sidecars always initialize `schemaVersion: 1`, `canvasHeight: 1600`, `background: "dots"`, `viewport: { scrollTop: 0, zoom: 1.0 }`, `strokes: []`, and an ISO-8601 `updatedAt`.
- `[ipc.ts:createInitialMockState]`: Initial mock state seeds `vaultOpened: false`, notes `"Boas-Vindas.md"` and `"Calculo-I/Limites.md"`, folder `"Calculo-I"`, empty `svgAssets`, and `modelStatus` with `ready: false`, `modelsDir: "mock://localappdata/InkMD/models/v1"`, `executionProvider: "Uninitialized"`, and uninstalled stub models `"text_ocr"` and `"math_ocr"`.
- `[ipc.ts:buildMockVaultTree]`: Mock vault nodes are recursively sorted with directories before files (`isDir ? -1 : 1`), then lexicographically via `name.localeCompare`.
- `[ipc.ts:openVault]`: In mock mode, rejects empty/whitespace-only `vaultPath` with `Error("Caminho do Vault inválido.")`.
- `[ipc.ts:loadNote]`: In mock mode, throws `Error("Nota não encontrada: <norm>")` if missing and returns `structuredClone(note)` to isolate internal mock state.
- `[ipc.ts:saveMarkdown]`: In mock mode, upserts missing notes (creating parent folders and a `[ipc.ts:defaultSidecar]`) or updates `markdown` and refreshes `sidecar.updatedAt`.
- `[ipc.ts:saveSidecar]`: In mock mode, clones `sidecar`, forces `noteRelPath` to the normalized path, refreshes `updatedAt`, and upserts missing notes with empty `markdown` and parent folders.
- `[ipc.ts:createNote]`: In mock mode, throws `Error("Nota já existe: <norm>")` if the normalized note path already exists and returns `structuredClone(payload)`.
- `[ipc.ts:createFolder]`: In mock mode, validates via `[ipc.ts:normalizeRelPath]`, throws `Error("Nome de pasta inválido.")` if empty, and registers the folder along with all ancestor folders.
- `[ipc.ts:renameEntry]`: In mock mode, moves either a single note (updating `relPath`, `sidecar.noteRelPath`, and `sidecar.updatedAt`) or a folder and all descendant folders/notes under `"<oldNorm>/"`; throws `Error("Entrada não encontrada: <oldNorm>")` if neither exists.
- `[ipc.ts:deleteEntry]`: In mock mode, deletes either a note or a folder and all descendant folders/notes under `"<norm>/"`; throws `Error("Entrada não encontrada: <norm>")` if nothing matched.
- `[ipc.ts:searchVault]`: In mock mode, returns `[]` for blank queries, checks case-insensitive title match (filename without `.md`) before scanning for the first matching markdown line (with 1-based `lineNumber`), and caps results at 50 hits.
- `[ipc.ts:listWikilinkTargets]`: In mock mode, strips trailing `.md` (case-insensitive) from note relative paths and returns them sorted.
- `[ipc.ts:saveSvgAsset]`: In mock mode, derives a lowercase alphanumeric/hyphen slug from the note basename (fallback `"nota"`) and a 6-character hex 32-bit FNV-1a hash of `svgContent`, stores under `"<dir>/assets/<slug>-diag-<hex6>.svg"` (or `"assets/..."` at vault root), and returns `"![[assets/<slug>-diag-<hex6>.svg]]"`.
- `[ipc.ts:getModelStatus]`: In mock mode, returns `structuredClone(mockState.modelStatus)`.
- `[ipc.ts:downloadModels]`: In mock mode, emits four progress events (`text_ocr` `downloading` -> `ready` at `1024/1024`; `math_ocr` `verifying` -> `ready` at `2048/2048`), sets `ready: true`, `executionProvider: "CPU"`, and both models installed, and returns a cloned status.
- `[ipc.ts:importOfflineModelPack]`: In mock mode, rejects empty/whitespace-only `zipPath` with `Error("Caminho do arquivo .zip inválido.")`, marks both models installed with `ready: true` and `executionProvider: "CPU"`, and returns a cloned status.
- `[ipc.ts:transcribeStrokes]`: In mock mode, returns deterministic stub responses per `request.kind` (`"text"` with stroke count and `elapsedMs: 12`; `"math_inline"` with `$...$` and `elapsedMs: 15`; `"math_block"` with `$$\n...\n$$` and `elapsedMs: 18`) and `warnings: []`.
- `[ipc.ts:loadAppConfig]` / `[ipc.ts:saveAppConfig]`: Persist under `localStorage` key `[ipc.ts:APP_CONFIG_STORAGE_KEY]` (`"inkmd:app_config"`); Tauri invoke errors are caught and ignored/fallen back to `localStorage`, defaulting to `{}` when unset.
- `[ipc.ts:loadWorkspaceState]` / `[ipc.ts:saveWorkspaceState]`: Persist under `localStorage` key `inkmd:workspace:${vaultPath ?? "default"}` (using `[ipc.ts:WORKSPACE_STORAGE_PREFIX]`); Tauri commands `"load_workspace_state"` (no args) and `"save_workspace_state"` (`{ workspace }`) do not pass `vaultPath`, catch invoke errors to fall back to `localStorage`, and fall back to `[ipc.ts:defaultWorkspaceState]` (`{ lastNoteRelPath: null, viewMode: "split", splitRatio: 0.5, theme: "light", highlightConverted: true }`).
- `[ipc.ts:readLocalJson]` / `[ipc.ts:writeLocalJson]`: Guard `typeof window !== "undefined" && window.localStorage` and swallow JSON parsing or storage access errors (`readLocalJson` returns `null`).

## Side Effects
- `[ipc.ts:isTauriRuntime]`: Reads global `window` and `window.__TAURI_INTERNALS__`.
- `[ipc.ts:mockState]`: Initializes module-scoped mutable in-memory mock state at module load via `[ipc.ts:createInitialMockState]`.
- `[ipc.ts:resetMockIpcState]`: Replaces module-scoped `[ipc.ts:mockState]` with a fresh instance.
- `[ipc.ts:openVault]`: Invokes Tauri IPC `"open_vault"` in Tauri runtime, or mutates `mockState.vaultOpened = true` in mock mode.
- `[ipc.ts:loadNote]`, `[ipc.ts:searchVault]`, `[ipc.ts:listWikilinkTargets]`, `[ipc.ts:getModelStatus]`, `[ipc.ts:transcribeStrokes]`: Invoke their respective Tauri IPC commands via `@tauri-apps/api/core` `invoke` when in Tauri runtime.
- `[ipc.ts:saveMarkdown]`, `[ipc.ts:saveSidecar]`, `[ipc.ts:createNote]`, `[ipc.ts:createFolder]`, `[ipc.ts:renameEntry]`, `[ipc.ts:deleteEntry]`: Invoke their respective Tauri IPC commands in Tauri runtime, or mutate `mockState.notes` and/or `mockState.folders` in mock mode.
- `[ipc.ts:saveSvgAsset]`: Invokes Tauri IPC `"save_svg_asset"` in Tauri runtime, or writes SVG content into `mockState.svgAssets` in mock mode.
- `[ipc.ts:downloadModels]`: Invokes Tauri IPC `"download_models"` in Tauri runtime, or synchronously invokes all registered callbacks in `mockState.progressListeners` via `[ipc.ts:emitMockProgress]` and mutates `mockState.modelStatus` in mock mode.
- `[ipc.ts:importOfflineModelPack]`: Invokes Tauri IPC `"import_offline_model_pack"` in Tauri runtime, or mutates `mockState.modelStatus` in mock mode.
- `[ipc.ts:onModelDownloadProgress]`: Registers a Tauri event listener on `"model-download-progress"` via `@tauri-apps/api/event` `listen` in Tauri runtime, or adds/removes the handler in `mockState.progressListeners` in mock mode.
- `[ipc.ts:resolveAssetUrl]`: Calls `@tauri-apps/api/core` `convertFileSrc` in Tauri runtime.
- `[ipc.ts:loadAppConfig]`: Invokes Tauri IPC `"load_app_config"` and caches the result to `window.localStorage["inkmd:app_config"]` in Tauri runtime, or reads `window.localStorage["inkmd:app_config"]`.
- `[ipc.ts:saveAppConfig]`: Writes JSON to `window.localStorage["inkmd:app_config"]` and, in Tauri runtime, invokes Tauri IPC `"save_app_config"`.
- `[ipc.ts:loadWorkspaceState]`: Invokes Tauri IPC `"load_workspace_state"` and caches the result to `window.localStorage["inkmd:workspace:<vaultPath|default>"]` in Tauri runtime, or reads that `localStorage` key.
- `[ipc.ts:saveWorkspaceState]`: Writes JSON to `window.localStorage["inkmd:workspace:<vaultPath|default>"]` and, in Tauri runtime, invokes Tauri IPC `"save_workspace_state"`.

## Verification
- Run: `npm test`
