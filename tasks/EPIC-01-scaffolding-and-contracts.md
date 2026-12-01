# EPIC-01 — Scaffolding Tauri v2, Contratos Compartilhados & Shell UI

**Onda:** 1 (Pré-requisito bloqueante para todos os outros épicos)  
**Referências Obrigatórias:** [02-ARCHITECTURE-AND-CONTRACTS.md](../docs/02-ARCHITECTURE-AND-CONTRACTS.md), [01-PRD-v1.0.md](../docs/01-PRD-v1.0.md)

<objective>
Inicializar o projeto `Tauri v2` + `React` + `TypeScript` + `Vite`, instalar dependências base, implementar 100% dos tipos compartilhados (`types.ts` e `types.rs`), criar *stubs* compiláveis de todos os comandos IPC e construir o layout principal com suporte a Tema Claro/Escuro e *Split-View* redimensionável (`Somente Canvas`, `50/50`, `Somente Markdown`).
</objective>

---

## Checklist de Tasks

- [x] **T1.1 — Inicialização Tauri v2 + Frontend Vite/React/TS:**
  - Configurar `package.json` com `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-dialog` (para seleção de pasta do Vault e arquivo `.zip` offline), `lucide-react` (ícones limpos), `perfect-freehand`, `katex` e pacotes `@codemirror/*`.
  - Configurar `src-tauri/Cargo.toml` com `tauri` v2, `tauri-plugin-dialog`, `serde`, `serde_json`, `tokio`, `thiserror`, `uuid` / `sha2`.
  - Criar a estrutura completa de diretórios vazios prevista na Seção 1 de `docs/02-ARCHITECTURE-AND-CONTRACTS.md`.

- [x] **T1.2 — Implementação Fiel dos Contratos (`types.ts` & `types.rs`):**
  - Implementar `src/shared/types.ts` e `src-tauri/src/types.rs` com paridade 1:1 (`#[serde(rename_all = "camelCase")]`).
  - Implementar `src/shared/ipc.ts` expondo funções assíncronas fortemente tipadas para cada comando listado na Seção 4 de `docs/02-ARCHITECTURE-AND-CONTRACTS.md`, incluindo fallback gracioso em memória quando rodando no navegador puro (`window.__TAURI_INTERNALS__` ausente) para facilitar desenvolvimento de UI.

- [x] **T1.3 — Stubs de Comandos Tauri (`src-tauri/src/commands/`):**
  - Registrar todos os comandos (`open_vault`, `load_note`, `save_markdown`, `save_sidecar`, `create_note`, `create_folder`, `rename_entry`, `delete_entry`, `search_vault`, `list_wikilink_targets`, `save_svg_asset`, `get_model_status`, `download_models`, `import_offline_model_pack`, `transcribe_strokes`) retornando respostas *stub* válidas para destravar a Onda 2.

- [x] **T1.4 — Sistema de Temas (Claro/Escuro) & Tokens Touch-Friendly:**
  - Definir variáveis CSS semânticas (`--bg-app`, `--bg-canvas`, `--ink-neutral`, `--accent`, `--border`, etc.) garantindo que `--ink-neutral` seja `#111827` no tema claro e `#F3F4F6` no tema escuro.
  - Garantir utilitários globais de ergonomia Touch (`min-height: 44px; min-width: 44px` para botões de barra, `user-select: none` na chrome do app).

- [x] **T1.5 — Shell Principal e Split-View Redimensionável (`src/app/`):**
  - Implementar barra superior compacta (Seletor de Vault/Sidebar toggle, Nome da nota ativa, Seletor de Modo `[Canvas | Split | Markdown]`, Toggle Tema Claro/Escuro, Status/Configuração de Modelos ONNX e Toggle `Modo Dev: Escrita com Mouse`).
  - Implementar divisor central arrastável por toque/caneta/mouse (*splitter* com área de pega generosa de `24px` invisível).

---

<acceptance_criteria>
1. `npm run typecheck` e `npm run build` executam com zero erros.
2. `cargo check` e `cargo test` dentro de `src-tauri/` compilam sem erros.
3. A janela do app abre exibindo a Sidebar colapsável, o painel de Canvas placeholder à esquerda e o painel de Editor placeholder à direita, alternando entre os 3 modos de visualização e temas Claro/Escuro.
</acceptance_criteria>
