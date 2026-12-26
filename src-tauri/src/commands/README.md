# commands

## Overview
Defines the shared Tauri managed application state (`AppState`) and all 19 `#[tauri::command]` IPC handlers bridging the frontend to the vault, offline model management, local inference, and JSON configuration/workspace persistence layers. Owns `app_config.json` path resolution, atomic JSON persistence, and `.inkmd/workspace.json` sanitization while delegating domain operations to `VaultManager`, `ModelManager`, and `InferenceManager`.

## Interface
- `AppState` (`pub vault: VaultState`, `pub models: ModelManager`, `pub inference: InferenceManager`, `pub app_config_path: PathBuf`; implements `Default`) — `[mod.rs:AppState]`
- `AppState::new() -> Self` and `AppState::with_paths(models: ModelManager, inference: InferenceManager, app_config_path: PathBuf) -> Self` — `[mod.rs:AppState::new]`, `[mod.rs:AppState::with_paths]`
- `resolve_app_config_path() -> PathBuf` — `[mod.rs:resolve_app_config_path]`
- Vault & Note IPC commands:
  - `open_vault(state, vault_path: String) -> Result<Vec<VaultNode>, String>` — `[mod.rs:open_vault]`
  - `load_note(state, rel_path: String) -> Result<NotePayload, String>` — `[mod.rs:load_note]`
  - `save_markdown(state, rel_path: String, markdown: String) -> Result<(), String>` — `[mod.rs:save_markdown]`
  - `save_sidecar(state, rel_path: String, sidecar: NoteSidecar) -> Result<(), String>` — `[mod.rs:save_sidecar]`
  - `create_note(state, rel_path: String) -> Result<NotePayload, String>` — `[mod.rs:create_note]`
  - `create_folder(state, rel_path: String) -> Result<(), String>` — `[mod.rs:create_folder]`
  - `rename_entry(state, old_rel_path: String, new_rel_path: String) -> Result<(), String>` — `[mod.rs:rename_entry]`
  - `delete_entry(state, rel_path: String) -> Result<(), String>` — `[mod.rs:delete_entry]`
  - `search_vault(state, query: String) -> Result<Vec<SearchHit>, String>` — `[mod.rs:search_vault]`
  - `list_wikilink_targets(state) -> Result<Vec<String>, String>` — `[mod.rs:list_wikilink_targets]`
  - `save_svg_asset(state, note_rel_path: String, svg_content: String) -> Result<String, String>` — `[mod.rs:save_svg_asset]`
- Model & Inference IPC commands:
  - `get_model_status(state) -> Result<ModelBundleStatus, String>` — `[mod.rs:get_model_status]`
  - `download_models(app: tauri::AppHandle, state) -> Result<ModelBundleStatus, String>` — `[mod.rs:download_models]`
  - `import_offline_model_pack(app: tauri::AppHandle, state, zip_path: String) -> Result<ModelBundleStatus, String>` — `[mod.rs:import_offline_model_pack]`
  - `transcribe_strokes(state, request: ConversionRequest) -> Result<ConversionResponse, String>` — `[mod.rs:transcribe_strokes]`
- Configuration & Workspace IPC commands:
  - `load_app_config(state) -> Result<AppConfig, String>` — `[mod.rs:load_app_config]`
  - `save_app_config(state, config: AppConfig) -> Result<(), String>` — `[mod.rs:save_app_config]`
  - `load_workspace_state(state) -> Result<WorkspaceState, String>` — `[mod.rs:load_workspace_state]`
  - `save_workspace_state(state, workspace: WorkspaceState) -> Result<(), String>` — `[mod.rs:save_workspace_state]`

## Invariants
- `AppState::new` initializes `InferenceManager` with `models.models_v1_dir()` so model storage and inference always target the same versioned model directory — `[mod.rs:AppState::new]`.
- `resolve_app_config_path` follows strict environment precedence: non-empty trimmed `INKMD_APP_CONFIG_PATH` -> `LOCALAPPDATA/InkMD/app_config.json` -> `USERPROFILE/AppData/Local/InkMD/app_config.json` -> `XDG_CONFIG_HOME/InkMD/app_config.json` -> `HOME/.config/InkMD/app_config.json` -> `.inkmd_app_config.json` — `[mod.rs:resolve_app_config_path]`.
- `lock_vault` converts a poisoned `VaultState` mutex into a `String` error instead of panicking — `[mod.rs:lock_vault]`.
- `atomic_write_json_file` writes pretty-printed JSON to a unique sibling `.tmp` file opened with `create_new(true)`, calls `sync_all()`, renames over the destination (with remove-and-retry if target exists), and removes the temporary file on any error — `[mod.rs:atomic_write_json_file]`.
- `read_app_config_from` and `read_workspace_state_for_root` fall back to `Default::default()` when the target JSON file does not exist or fails deserialization, while propagating filesystem read errors — `[mod.rs:read_app_config_from]`, `[mod.rs:read_workspace_state_for_root]`.
- `sanitize_workspace_state` (applied on both read and write) restricts `view_mode` to `"canvas" | "split" | "editor"` (fallback `"split"`), enforces a finite `split_ratio` clamped to `[0.2, 0.8]` (fallback `0.5`), and restricts `theme` to `"light" | "dark"` (fallback `"light"`) — `[mod.rs:sanitize_workspace_state]`.
- Workspace state is stored exclusively at `<vault_root>/.inkmd/workspace.json`; when no vault is open (`vault.vault_root()` is `None`), `load_workspace_state` returns `WorkspaceState::default()` and `save_workspace_state` succeeds as a no-op — `[mod.rs:read_workspace_state_for_root]`, `[mod.rs:write_workspace_state_for_root]`, `[mod.rs:load_workspace_state]`, `[mod.rs:save_workspace_state]`.
- `import_offline_model_pack` trims `zip_path` and rejects empty or whitespace-only paths before invoking `ModelManager` — `[mod.rs:import_offline_model_pack]`.
- `download_models` and `import_offline_model_pack` call `state.inference.invalidate_sessions()` immediately after updating model files so stale ONNX sessions are never reused — `[mod.rs:download_models]`, `[mod.rs:import_offline_model_pack]`.
- `open_vault` drops the vault mutex lock before persisting `last_vault_path` to `app_config.json` and treats that config write as best-effort — `[mod.rs:open_vault]`.

## Side Effects
- Reads process environment variables (`INKMD_APP_CONFIG_PATH`, `LOCALAPPDATA`, `USERPROFILE`, `XDG_CONFIG_HOME`, `HOME`) — `[mod.rs:resolve_app_config_path]`.
- Reads and atomically writes `app_config.json` on disk (creating parent directories and creating/fsyncing/renaming/removing `.tmp` files) — `[mod.rs:read_app_config_from]`, `[mod.rs:atomic_write_json_file]`, `[mod.rs:load_app_config]`, `[mod.rs:save_app_config]`, `[mod.rs:open_vault]`.
- Reads and atomically writes `<vault_root>/.inkmd/workspace.json` on disk — `[mod.rs:read_workspace_state_for_root]`, `[mod.rs:write_workspace_state_for_root]`, `[mod.rs:load_workspace_state]`, `[mod.rs:save_workspace_state]`.
- Acquires the `state.vault.0` mutex and delegates disk I/O and in-memory search index mutations to `VaultManager` — `[mod.rs:lock_vault]`, `[mod.rs:open_vault]`, `[mod.rs:load_note]`, `[mod.rs:save_markdown]`, `[mod.rs:save_sidecar]`, `[mod.rs:create_note]`, `[mod.rs:create_folder]`, `[mod.rs:rename_entry]`, `[mod.rs:delete_entry]`, `[mod.rs:search_vault]`, `[mod.rs:list_wikilink_targets]`, `[mod.rs:save_svg_asset]`.
- Delegates model inspection, network downloads, and offline zip extraction to `ModelManager`, passes `TauriProgressSink(app)` to emit Tauri IPC progress events, and invalidates cached inference sessions — `[mod.rs:get_model_status]`, `[mod.rs:download_models]`, `[mod.rs:import_offline_model_pack]`.
- Executes asynchronous local handwriting transcription via `InferenceManager::transcribe_async` — `[mod.rs:transcribe_strokes]`.

## Verification
- Run: `cargo test --manifest-path src-tauri/Cargo.toml`
