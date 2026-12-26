# Tauri Rust Backend (`src-tauri`)

## Overview
Tauri v2 desktop backend package (`inkmd` / `inkmd_lib`) for InkMD. Houses the Cargo manifest (`Cargo.toml`), Tauri application/window/CSP/bundle configuration (`tauri.conf.json`), Windows resource build script (`build.rs`), and the Rust backend crate (`./src/README.md`).

## Interface
- `[build.rs:main]`: Cargo build script running Windows `OUT_DIR` normalization, `tauri_build::build()`, and conditional Windows `libresource.a` linker flag emission.
- `[build.rs:normalize_out_dir_for_windres]`: Windows-only (`#[cfg(windows)]`) helper converting `OUT_DIR` paths containing spaces into Windows 8.3 short paths so `windres` succeeds.
- `[Cargo.toml:inkmd_lib]`: Library target (`crate-type = ["rlib"]`) and package `inkmd` (`version = "1.0.1"`, `edition = "2021"`) declaring dependencies including `tauri` (`protocol-asset`), `tauri-plugin-dialog`, `ort` (`std`, `load-dynamic`, `directml`, `ndarray`), `tiny-skia`, `ndarray`, `reqwest` (`rustls-tls`, `stream`), `zip`, `tokio`, `serde`, `sha2`, `uuid`, and `chrono`.
- `[tauri.conf.json:com.inkmd.app]`: Tauri v2 desktop configuration defining dev server (`http://localhost:1420`), `frontendDist` (`../dist`), main window geometry (`1360x860`, min `820x560`), CSP (`ipc:` and `asset:` protocols with `assetProtocol.enable = true` and `scope = ["**"]`), and Windows `nsis`/`msi` bundle targets.
- [src](./src/README.md): Rust backend crate (`lib.rs`, `main.rs`, `types.rs`) rolling up `commands`, `inference`, `models`, `search`, and `vault`.

## Invariants
- `[build.rs:normalize_out_dir_for_windres]`: Only overwrites `OUT_DIR` on Windows when `OUT_DIR` contains spaces and `cmd /C for %I in (...) do @echo %~sI` succeeds with a non-empty, space-free existing path.
- `[build.rs:main]`: Emits `cargo:rustc-link-arg=<OUT_DIR>/libresource.a` on Windows only when `libresource.a` exists after `tauri_build::build()`.
- `[Cargo.toml:ort]`: Configures `ort` with `default-features = false` and `load-dynamic` so heavy ONNX Runtime libraries and `.onnx` model weights are never bundled into the installer binary.
- `[tauri.conf.json:app.security]`: Restricts network/script execution via CSP (`default-src 'self' ipc: http://ipc.localhost`) while enabling local `asset:` protocol loading for vault SVG/image embeds.

## Side Effects
- `[build.rs:normalize_out_dir_for_windres]`: Reads/mutates process environment variable `OUT_DIR` and spawns `cmd /C` during Windows Cargo builds.
- `[build.rs:main]`: Invokes `tauri_build::build()` (generating Tauri build artifacts/schemas) and prints `cargo:rustc-link-arg=...` directives to stdout for Cargo.

## Verification
- Run: `cargo test --manifest-path src-tauri/Cargo.toml`
