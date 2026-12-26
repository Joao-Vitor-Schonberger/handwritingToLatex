# InkMD — Caderno Manuscrito para Markdown + LaTeX (Offline-First)

Aplicativo desktop independente para Windows (otimizado para **Notebooks 2-em-1 e Telas Touch com Caneta**) que une a escrita manual livre à organização aberta de arquivos **Markdown (`.md`) + LaTeX**, mantendo compatibilidade direta com pastas (*Vaults*) do **Obsidian**.

---

## System Overview

InkMD combines a React 19 + TypeScript + CodeMirror 6 + KaTeX frontend (`./src/README.md`) with a Tauri v2 + Rust backend (`./src-tauri/README.md`) communicating over 19 typed Tauri IPC commands and the `"model-download-progress"` event channel:

* **Split-View Fluido:** Escreva livremente em um *Canvas* de rolagem vertical contínua à esquerda enquanto constrói sua nota `.md` estruturada à direita.
* **Conversão 100% Offline via ONNX + DirectML:** Circule qualquer trecho com o laço e toque no menu flutuante (`Texto`, `$Inline$`, `$$Bloco$$` ou `SVG`) para converter localmente usando aceleração de GPU integrada do Windows (com fallback CPU) — zero dependência de nuvem ou chave de API.
* **Diagramas Inteligentes (`.svg`):** Esboços e desenhos geométricos são recortados vetorialmente para `assets/*.svg` adaptáveis aos temas Claro e Escuro.
* **Persistência Dual Não-Destrutiva:** Seus traços originais nunca são perdidos (salvos em `.inkmd/strokes/*.ink.json`), recebendo um indicador visual sutil quando já convertidos, sem poluir seus arquivos `.md`.
* **Editor Live Preview + Touch Toolbar:** Baseado em `CodeMirror 6` + `KaTeX`, com barra rápida de símbolos e formatação acionável por toque para uso confortável mesmo com o teclado do 2-em-1 dobrado.

---

## Local Interface & Invariants

- `[vite.config.ts:default]`: Exports Vite dev/build config using `@vitejs/plugin-react`, fixed dev server `port: 1420` (`strictPort: true`), optional `TAURI_DEV_HOST` WebSocket HMR on port `1421`, watcher exclusion `**/src-tauri/**`, and `envPrefix: ["VITE_", "TAURI_ENV_"]`.
- `[vitest.config.ts:default]`: Merges `vite.config.ts` with Vitest `jsdom` environment, `css: true`, and test glob `src/**/*.{test,spec}.{ts,tsx}`.
- `[package.json:scripts]`: Defines root frontend scripts `dev` (`vite`), `build` (`vite build`), `typecheck` (`tsc --noEmit`), `test` (`vitest run`), and `tauri` (`tauri`).
- **Invariants:**
  - `[vite.config.ts:server.strictPort]`: Port `1420` is fixed so `[src-tauri/tauri.conf.json:build.devUrl]` (`http://localhost:1420`) always matches the Vite dev server.
  - `[vite.config.ts:server.watch.ignored]`: Ignores `**/src-tauri/**` so Rust builds do not trigger Vite hot-reload loops.
- **Side Effects:**
  - `[vite.config.ts:host]`: Reads `process.env.TAURI_DEV_HOST` at config load time.

---

## Subdirectories & System Boundaries

- **Frontend (`src/`)**: [./src/README.md](./src/README.md) — React 19 + TypeScript application entrypoint, root shell (`./src/app/README.md`), feature modules (`./src/features/README.md`: ink canvas, CodeMirror 6 live preview editor & extensions, ONNX model setup, vault sidebar & search), adaptive SVG exporter (`./src/lib/README.md`), and shared types/IPC client (`./src/shared/README.md`).
- **Tauri Rust Backend (`src-tauri/`)**: [./src-tauri/README.md](./src-tauri/README.md) — Tauri v2 desktop package, build script, Cargo/Tauri configuration, and Rust backend crate (`./src-tauri/src/README.md`: 19 IPC command handlers, offline ONNX Runtime DirectML/CPU inference pipeline, ONNX model bundle manager, in-memory search/wikilink index, and Vault + `.inkmd` sidecar storage).

---

## Global Invariants

- **Offline-Only Inference & Lean Binary:** All handwriting text/math transcription executes locally through `[src-tauri/src/inference/onnx_engine.rs:OnnxOfflineEngine]` (`ort` dynamic loading, DirectML with CPU fallback) or deterministic `[src-tauri/src/inference/mod.rs:MockDeterministicEngine]` when `INKMD_MOCK_OCR` is set; `.onnx` model weights are never bundled and live exclusively under `<models_root>/v1/` managed by `[src-tauri/src/models/mod.rs:ModelManager]`.
- **Zero Vault Markdown Pollution:** User `.md` notes remain clean Obsidian-compatible Markdown; vector strokes and workspace UI state are isolated in `<VaultRoot>/.inkmd/strokes/*.ink.json` and `<VaultRoot>/.inkmd/workspace.json` via `[src-tauri/src/vault/manager.rs:VaultManager]` and `[src-tauri/src/commands/mod.rs:save_workspace_state]`.
- **Strict Palm Rejection:** Single-finger `touch` pointers never draw, erase, pan, or interrupt active stylus input in `[src/features/canvas/pointerStateMachine.ts:handlePointerDown]`; only `pen` (or mouse when `allowMouseDrawing` is enabled) creates or erases strokes, and two-finger touch handles pan/zoom.
- **IPC & Wire Schema Parity:** Frontend contracts in `[src/shared/types.ts]` and `[src/shared/ipc.ts]` match Rust wire types in `[src-tauri/src/types.rs]` (`camelCase` structs/UI enums, `snake_case` `ConversionKind`/`ModelId`, exact `DirectML`/`CPU`/`Uninitialized` provider variants, and `"model-download-progress"` event channel) and the 19 commands registered in `[src-tauri/src/lib.rs:run]`.
- **Defense-in-Depth Containment & Sanitization:** Vault paths block traversal, symlink escapes, dot-prefixed folders, `assets`, and Windows reserved names (`[src-tauri/src/vault/paths.rs:normalize_rel_path]`, `[src/features/vault-sidebar/pathValidation.ts:validateEntryName]`); offline `.zip` imports block symlinks, Zip Slip, and oversized entries (`[src-tauri/src/models/mod.rs:ModelManager::import_offline_model_pack_sync]`); inline SVG embeds are sanitized via DOMParser (`[src/features/editor/extensions/livePreview.ts:sanitizeSvgMarkup]`).
- **Atomic Persistence & Save Flushing:** Markdown notes, sidecars, workspace state, and app config write atomically via `.tmp` + `sync_all()` + rename (`[src-tauri/src/vault/manager.rs:atomic_write_bytes]`, `[src-tauri/src/commands/mod.rs:atomic_write_json_file]`), and `[src/app/App.tsx:InkMdShell]` flushes pending debounced canvas/editor saves before note switches, vault changes, CRUD operations, and window close.

---

## Global Side Effects

- **Vault Filesystem I/O:** Reads and atomically writes `.md` notes, `<note_dir>/assets/<slug>-diag-<6hex>.svg` exports, `<VaultRoot>/.inkmd/strokes/*.ink.json` sidecars, and `<VaultRoot>/.inkmd/workspace.json` through `VaultManager` and Tauri command handlers.
- **App Data & Model Storage:** Reads/writes `app_config.json` and ONNX model files/staging directories under `%LOCALAPPDATA%/InkMD/` (or configured env overrides `INKMD_APP_CONFIG_PATH`, `INKMD_MODELS_DIR`, `INKMD_MODELS_MANIFEST`).
- **Outbound Model Downloads:** Performs outbound HTTP GET requests (with `Range` resume and SHA-256 verification) solely when downloading ONNX model bundles in `[src-tauri/src/models/mod.rs:ModelManager::download_models]`; zero cloud inference APIs are called.
- **Background Runtime Tasks & Dynamic Libraries:** Dynamically loads the ONNX Runtime library (`ORT_ENV`), executes Tokio blocking tasks for inference/hashing/zip extraction, and runs a 60s background idle session reaper (`[src-tauri/src/inference/onnx_engine.rs:OnnxOfflineEngine::spawn_idle_reaper]`).
- **Browser / WebView State:** Mutates DOM (`#root`, `document.documentElement` theme attributes, Canvas 2D contexts, CodeMirror 6 `EditorView`, KaTeX HTML), registers window/pointer/close listeners, and reads/writes `window.localStorage` (`"inkmd:theme"`, `"inkmd:app_config"`, `"inkmd:workspace:<vault>"`).

---

## System Verification

- Frontend unit tests (Vitest): `npm test`
- Frontend TypeScript check: `npm run typecheck`
- Frontend production build: `npm run build`
- Rust backend unit & integration tests: `cargo test --manifest-path src-tauri/Cargo.toml`

---

## Mapa da Documentação

| Documento | Descrição |
| :--- | :--- |
| [AGENTS.md](./AGENTS.md) | **Ponto de partida para Agentes de IA:** regras rígidas de escopo, trilhas paralelas e critérios de aceite. |
| [docs/01-PRD-v1.0.md](./docs/01-PRD-v1.0.md) | Requisitos de produto, funcionais (RF), não funcionais (RNF) e roadmap v1.0 → v2.0. |
| [docs/02-ARCHITECTURE-AND-CONTRACTS.md](./docs/02-ARCHITECTURE-AND-CONTRACTS.md) | Arquitetura de pastas, esquemas de dados `.ink.json` e contratos exatos de IPC Frontend ↔ Rust. |
| [docs/03-ONNX-OFFLINE-PIPELINE.md](./docs/03-ONNX-OFFLINE-PIPELINE.md) | Pipeline de pré-processamento, modelos ONNX (Texto + LaTeX), DirectML e download no 1º uso. |
| [docs/04-UX-TOUCH-AND-EDITOR.md](./docs/04-UX-TOUCH-AND-EDITOR.md) | Especificação de caneta vs. toque, gestos de 2 dedos, SVG adaptável e editor *Live Preview*. |
| [tasks/00-TASK-BOARD.md](./tasks/00-TASK-BOARD.md) | Quadro geral de progresso e dependências entre épicos de implementação. |

---

## Backlog de Implementação (`tasks/`)

1. [EPIC-01: Scaffolding, Contratos & Shell UI](./tasks/EPIC-01-scaffolding-and-contracts.md)
2. [EPIC-02: Core Vault, Sidecar `.inkmd` & Busca (Rust)](./tasks/EPIC-02-rust-vault-and-sidecar.md)
3. [EPIC-03: Ink Canvas Contínuo, Gestos Touch & Exportador SVG](./tasks/EPIC-03-ink-canvas-and-touch.md)
4. [EPIC-04: Motor ONNX Offline, DirectML & Model Manager (Rust)](./tasks/EPIC-04-rust-onnx-engine.md)
5. [EPIC-05: Editor Markdown Live Preview, KaTeX & Barra de Toque](./tasks/EPIC-05-markdown-live-editor.md)
6. [EPIC-06: Integração E2E, Validação LaTeX & Instalador Windows](./tasks/EPIC-06-integration-qa-and-installer.md)

---

## Pré-Requisitos de Ambiente de Desenvolvimento (Windows)

* **Sistema Operacional:** Windows 10 (1903+) ou Windows 11 (x64) com `WebView2` instalado.
* **Rust Toolchain:** `rustup` estável (`rustc >= 1.80`, `cargo`) + *MSVC C++ Build Tools* (Visual Studio Build Tools).
* **Node.js:** `>= 20 LTS` (`npm` ou `pnpm`).
* **Tauri CLI:** `@tauri-apps/cli` (`^2.0.0`).
