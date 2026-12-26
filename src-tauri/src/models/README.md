# models

## Overview
Manages the local lifecycle of InkMD's offline ONNX model bundles (`text_ocr` and `math_ocr`), including manifest parsing and validation (`manifest.rs`), installation readiness checks, resumable HTTP downloads with SHA-256 verification, and atomic offline `.zip` pack import into `<models_root>/v1/` (`mod.rs`).

## Interface
- Module exports: `pub mod manifest` — `[mod.rs:manifest]`
- Manager & progress types (`mod.rs`):
  - `ModelManagerError` (`ManifestNotConfigured`, `InvalidManifest(String)`, `MissingDownloadUrl { relative_path }`, `Network { url, source }`, `HttpStatus { status, url }`, `ChecksumMismatch { relative_path, expected, actual }`, `InvalidZipPath(String)`, `ZipSlip(String)`, `MissingPackFile(String)`, `Zip(zip::result::ZipError)`, `Io(std::io::Error)`) — `[mod.rs:ModelManagerError]`
  - `ModelProgressSink: Send + Sync` (`emit(&self, progress: ModelDownloadProgress)`) — `[mod.rs:ModelProgressSink]`
  - Progress sink implementations: `NoopProgressSink`, `FnProgressSink<F>`, `TauriProgressSink(pub tauri::AppHandle)` — `[mod.rs:NoopProgressSink]`, `[mod.rs:FnProgressSink]`, `[mod.rs:TauriProgressSink]`
  - `resolve_models_root() -> PathBuf` — `[mod.rs:resolve_models_root]`
  - `ModelManager` (`new`, `with_root`, `with_manifest`, `models_root`, `models_v1_dir`, `resolve_manifest_path`, `get_model_status`, `download_models`, `import_offline_model_pack`) — `[mod.rs:ModelManager]`
- Manifest schema & validators (`manifest.rs`):
  - `ManifestFileSpec` (`relative_path`, `url`, `sha256`, `size_bytes`) — `[manifest.rs:ManifestFileSpec]`
  - `ManifestModelEntry` (`id: ModelId`, `name`, `files: Vec<ManifestFileSpec>`) — `[manifest.rs:ManifestModelEntry]`
  - `ModelsManifest` (`schema_version`, `models`; `parse_str`, `from_file`, `validate_and_normalize`, `validate_download_urls`, `entry`, `total_bytes`) — `[manifest.rs:ModelsManifest]`
  - Validation helpers: `validate_safe_relative_path`, `is_valid_sha256_hex`, `is_valid_http_url` — `[manifest.rs:validate_safe_relative_path]`, `[manifest.rs:is_valid_sha256_hex]`, `[manifest.rs:is_valid_http_url]`

## Invariants
- `ModelsManifest::validate_and_normalize` requires `schema_version == 1`, a non-empty `models` list with no duplicate IDs, presence of both `ModelId::TextOcr` (`text_ocr`) and `ModelId::MathOcr` (`math_ocr`), and at least one declared file per model; empty names are normalized to default display names — `[manifest.rs:ModelsManifest::validate_and_normalize]`.
- `validate_safe_relative_path` rejects empty paths, NUL bytes, leading `/` or `\`, `..`/root/prefix components, and `:` drive prefixes; backslashes are normalized to `/` during manifest validation — `[manifest.rs:validate_safe_relative_path]`, `[manifest.rs:ModelsManifest::validate_and_normalize]`.
- Every manifest `sha256` is trimmed/lowercased and must be exactly 64 ASCII hex digits (`is_valid_sha256_hex`); `validate_download_urls` requires every file of every model to have a valid `http://` or `https://` URL (`is_valid_http_url`) before starting network downloads — `[manifest.rs:is_valid_sha256_hex]`, `[manifest.rs:is_valid_http_url]`, `[manifest.rs:ModelsManifest::validate_download_urls]`.
- `resolve_models_root` enforces precedence `INKMD_MODELS_DIR` -> `LOCALAPPDATA/InkMD/models` -> `USERPROFILE/AppData/Local/InkMD/models` -> `XDG_DATA_HOME/InkMD/models` -> `HOME/.local/share/InkMD/models` -> `.inkmd_models`; active models always reside in `<models_root>/v1/` — `[mod.rs:resolve_models_root]`, `[mod.rs:ModelManager::models_v1_dir]`.
- `resolve_manifest_path` checks `manifest_override` -> `INKMD_MODELS_MANIFEST` -> `<models_root>/v1/models_manifest.json` -> `<models_root>/models_manifest.json` so offline-imported packs are not shadowed, whereas `resolve_download_manifest_path` prefers `<models_root>/models_manifest.json` over `v1/models_manifest.json` for downloads — `[mod.rs:ModelManager::resolve_manifest_path]`, `[mod.rs:ModelManager::resolve_download_manifest_path]`.
- `get_model_status` sets `ModelBundleStatus.ready = true` only when a valid manifest loads and every declared file for both `TextOcr` and `MathOcr` passes `validate_safe_relative_path`, exists as a regular file in `v1/`, and matches `size_bytes` when `size_bytes > 0`; otherwise `execution_provider` is forced to `ExecutionProviderKind::Uninitialized` — `[mod.rs:ModelManager::get_model_status]`.
- `download_models` streams to `<models_root>/.staging/dl/<rel>.part` (resuming via HTTP `Range` when `.part` exists and retrying full transfer on HTTP `416`), verifies SHA-256 via `verify_sha256_async` before promoting into `v1/` via `atomic_promote_file`, deletes `.part` on checksum mismatch without touching `v1/`, and skips network transfer for already-verified files — `[mod.rs:ModelManager::download_models]`, `[mod.rs:verify_sha256_async]`, `[mod.rs:atomic_promote_file]`.
- `import_offline_model_pack_sync` rejects non-file zip paths (`InvalidZipPath`), Unix symlinks (`(mode & 0o170000) == 0o120000`), Zip Slip paths (leading `/` or `\`, NUL bytes, `..`/root/prefix/`:`, or `enclosed_name() == None`), and archives exceeding `MAX_ZIP_ENTRY_BYTES` (4 GiB/entry) or `MAX_ZIP_TOTAL_BYTES` (8 GiB total) — `[mod.rs:ModelManager::import_offline_model_pack_sync]`, `[mod.rs:MAX_ZIP_ENTRY_BYTES]`, `[mod.rs:MAX_ZIP_TOTAL_BYTES]`.
- Offline import is all-or-nothing with respect to `v1/`: all declared files are verified for presence and SHA-256 inside `<models_root>/.staging/import-<uuid>/` before any file is promoted into `v1/`, and `StagingCleanupGuard` guarantees staging directory removal on scope exit — `[mod.rs:ModelManager::import_offline_model_pack_sync]`, `[mod.rs:locate_staging_manifest_root]`, `[mod.rs:StagingCleanupGuard]`.

## Side Effects
- Reads process environment variables `INKMD_MODELS_DIR`, `LOCALAPPDATA`, `USERPROFILE`, `XDG_DATA_HOME`, `HOME`, and `INKMD_MODELS_MANIFEST` — `[mod.rs:resolve_models_root]`, `[mod.rs:ModelManager::resolve_override_or_env_manifest]`.
- Reads manifest JSON and inspects filesystem metadata under `<models_root>/v1/` — `[manifest.rs:ModelsManifest::from_file]`, `[mod.rs:ModelManager::get_model_status]`.
- Executes outbound HTTP GET requests (30s connect timeout, optional `Range` header) via `reqwest::Client`, creates/writes/truncates/deletes `.staging/dl/` `.part` files, promotes verified files into `v1/`, writes `v1/models_manifest.json`, and emits throttled (`PROGRESS_THROTTLE_MS` = 100 ms) `ModelDownloadProgress` updates — `[mod.rs:ModelManager::download_models]`, `[mod.rs:atomic_promote_file]`.
- Spawns Tokio blocking tasks (`tokio::task::spawn_blocking`) to hash files in 64 KiB chunks (`compute_sha256_sync`) and to extract/verify/promote offline `.zip` packs in `<models_root>/.staging/import-<uuid>/`, deleting the staging directory on drop — `[mod.rs:verify_sha256_async]`, `[mod.rs:ModelManager::import_offline_model_pack]`, `[mod.rs:StagingCleanupGuard::drop]`.
- `TauriProgressSink::emit` emits the Tauri frontend IPC event `MODEL_DOWNLOAD_PROGRESS_EVENT` via `tauri::Emitter::emit` — `[mod.rs:TauriProgressSink::emit]`.

## Verification
- Run: `cargo test --manifest-path src-tauri/Cargo.toml`
