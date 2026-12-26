# src-tauri/src

## Overview
Root Rust crate (`inkmd_lib` / `inkmd`) of the InkMD Tauri v2 backend. Exposes the six core backend submodules (`commands`, `inference`, `models`, `search`, `types`, `vault`), defines all shared IPC and sidecar/persistence wire types in `types.rs`, and bootstraps the Tauri desktop runtime, managed `AppState`, dialog plugin, background inference idle reaper, and IPC command handler registry in `lib.rs` and `main.rs`.

## Interface
- Crate submodules (`lib.rs`): `pub mod commands`, `pub mod inference`, `pub mod models`, `pub mod search`, `pub mod types`, `pub mod vault` — `[lib.rs:commands]`, `[lib.rs:inference]`, `[lib.rs:models]`, `[lib.rs:search]`, `[lib.rs:types]`, `[lib.rs:vault]`
- Application entry points:
  - `pub fn run()` (`#[cfg_attr(mobile, tauri::mobile_entry_point)]`) — `[lib.rs:run]`
  - `fn main()` (delegates to `inkmd_lib::run()`) — `[main.rs:main]`
- Shared IPC & persistence contracts (`types.rs`):
  - Event constant: `MODEL_DOWNLOAD_PROGRESS_EVENT: &str = "model-download-progress"` — `[types.rs:MODEL_DOWNLOAD_PROGRESS_EVENT]`
  - Enums: `PenColorRole`, `ToolKind`, `StrokeTool`, `BackgroundPattern`, `ConversionKind`, `ExecutionProviderKind`, `ModelId`, `ModelDownloadStage` — `[types.rs:PenColorRole]`, `[types.rs:ToolKind]`, `[types.rs:StrokeTool]`, `[types.rs:BackgroundPattern]`, `[types.rs:ConversionKind]`, `[types.rs:ExecutionProviderKind]`, `[types.rs:ModelId]`, `[types.rs:ModelDownloadStage]`
  - Structs: `StrokePoint`, `Stroke`, `Viewport`, `NoteSidecar` (`default_for`), `VaultNode`, `NotePayload`, `SearchHit`, `ConversionRequest`, `ConversionResponse`, `InstalledModelInfo`, `ModelBundleStatus`, `ModelDownloadProgress`, `AppConfig`, `WorkspaceState` — `[types.rs:StrokePoint]`, `[types.rs:Stroke]`, `[types.rs:Viewport]`, `[types.rs:NoteSidecar]`, `[types.rs:NoteSidecar::default_for]`, `[types.rs:VaultNode]`, `[types.rs:NotePayload]`, `[types.rs:SearchHit]`, `[types.rs:ConversionRequest]`, `[types.rs:ConversionResponse]`, `[types.rs:InstalledModelInfo]`, `[types.rs:ModelBundleStatus]`, `[types.rs:ModelDownloadProgress]`, `[types.rs:AppConfig]`, `[types.rs:WorkspaceState]`
- Child package contracts:
  - [commands](./commands/README.md) — Tauri managed `AppState`, 19 `#[tauri::command]` IPC handlers, and atomic `app_config.json` / `.inkmd/workspace.json` persistence.
  - [inference](./inference/README.md) — `InferenceManager`, `TranscriptionEngine`, offline ONNX Runtime DirectML/CPU engine, vector stroke rasterizer, and text/LaTeX post-processing.
  - [models](./models/README.md) — `ModelManager`, manifest schema/validation, installation readiness checks, resumable HTTP downloads with SHA-256 verification, and offline `.zip` pack import.
  - [search](./search/README.md) — In-memory UTF-8 case-insensitive `SearchIndex` with ranked vault search and Obsidian-style wikilink resolution.
  - [vault](./vault/README.md) — Local-first Obsidian-compatible `VaultManager`, `VaultState`, path traversal/symlink containment, reversible `.inkmd/strokes/*.ink.json` sidecar mapping, and SVG asset storage.

## Invariants
- Release builds set `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]` so Windows executables do not spawn a console window — `[main.rs:windows_subsystem]`.
- `run()` registers `tauri_plugin_dialog::init()`, manages a single `commands::AppState`, spawns the inference idle reaper inside `.setup`, and binds all 19 IPC commands (`open_vault`, `load_note`, `save_markdown`, `save_sidecar`, `create_note`, `create_folder`, `rename_entry`, `delete_entry`, `search_vault`, `list_wikilink_targets`, `save_svg_asset`, `get_model_status`, `download_models`, `import_offline_model_pack`, `transcribe_strokes`, `load_app_config`, `save_app_config`, `load_workspace_state`, `save_workspace_state`) via `tauri::generate_handler!` — `[lib.rs:run]`.
- `MODEL_DOWNLOAD_PROGRESS_EVENT` is fixed to `"model-download-progress"` — `[types.rs:MODEL_DOWNLOAD_PROGRESS_EVENT]`.
- Wire serialization casing is strictly enforced: `PenColorRole`, `ToolKind`, `StrokeTool`, `BackgroundPattern`, `ModelDownloadStage`, and all `types.rs` struct fields use `#[serde(rename_all = "camelCase")]`; `ConversionKind` and `ModelId` use `#[serde(rename_all = "snake_case")]`; `ExecutionProviderKind` maps explicitly to `"DirectML"`, `"CPU"`, and `"Uninitialized"` — `[types.rs:PenColorRole]`, `[types.rs:ConversionKind]`, `[types.rs:ModelId]`, `[types.rs:ExecutionProviderKind]`, `[types.rs:NoteSidecar]`.
- `Stroke.bbox` is fixed to a 4-element `[f64; 4]` array — `[types.rs:Stroke]`.
- `Viewport::default()` initializes `scroll_top: 0.0` and `zoom: 1.0`; `NoteSidecar::default_for` initializes `schema_version: 1`, `canvas_height: 1600.0`, `background: BackgroundPattern::Dots`, `viewport: Viewport::default()`, empty `strokes`, and RFC 3339 UTC `updated_at` — `[types.rs:Viewport]`, `[types.rs:NoteSidecar::default_for]`.
- Optional fields (`VaultNode::children`, `SearchHit::line_number`, `AppConfig::last_vault_path`, `AppConfig::allow_mouse_drawing`, `WorkspaceState::last_note_rel_path`) use `#[serde(default, skip_serializing_if = "Option::is_none")]`; `WorkspaceState` defaults to `last_note_rel_path: None`, `view_mode: "split"`, `split_ratio: 0.5`, `theme: "light"`, and `highlight_converted: true` — `[types.rs:VaultNode]`, `[types.rs:SearchHit]`, `[types.rs:AppConfig]`, `[types.rs:WorkspaceState]`.

## Side Effects
- `main()` invokes `inkmd_lib::run()` to start the desktop application — `[main.rs:main]`.
- `run()` constructs `commands::AppState::new()`, registers `tauri_plugin_dialog`, manages state and IPC handlers on `tauri::Builder::default()`, starts the background inference idle reaper via `state.inference.spawn_idle_reaper()` inside `.setup`, runs the Tauri event loop with `tauri::generate_context!()`, and panics via `.expect("error while running tauri application")` on failure — `[lib.rs:run]`.
- `NoteSidecar::default_for` reads the system UTC clock via `chrono::Utc::now()` to stamp `updated_at` — `[types.rs:NoteSidecar::default_for]`.

## Verification
- Run: `cargo test --manifest-path src-tauri/Cargo.toml`
