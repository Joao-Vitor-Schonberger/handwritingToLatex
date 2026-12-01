# 00 — Quadro Geral de Tasks e Orquestração Multi-Agente (v1.0)

Este quadro organiza toda a construção da **v1.0 do InkMD** em **3 Ondas de Execução**, permitindo paralelismo real entre agentes sem conflitos de escrita nos mesmos arquivos.

---

## Grafo de Dependências e Ondas de Execução

```mermaid
flowchart LR
    E1["Onda 1: EPIC-01\nScaffolding, Tipos & Shell"]
    E2["Onda 2A: EPIC-02\nVault, Sidecar & Busca (Rust)"]
    E3["Onda 2B: EPIC-03\nInk Canvas Touch & SVG (TS)"]
    E4["Onda 2C: EPIC-04\nONNX + DirectML & Modelos (Rust/TS)"]
    E5["Onda 2D: EPIC-05\nEditor Live Preview & Sidebar (TS)"]
    E6["Onda 3: EPIC-06\nIntegração E2E, QA & Instalador"]

    E1 --> E2
    E1 --> E3
    E1 --> E4
    E1 --> E5
    E2 --> E6
    E3 --> E6
    E4 --> E6
    E5 --> E6
```

---

## Status dos Épicos

| ID | Épico | Onda | Escopo de Pastas | Status |
| :--- | :--- | :---: | :--- | :---: |
| [EPIC-01](./EPIC-01-scaffolding-and-contracts.md) | Scaffolding Tauri v2, Contratos & Shell Split-View | **1** | Raiz, `src/shared/`, `src/app/`, `src-tauri/src/types.rs` | `[x] Concluído` |
| [EPIC-02](./EPIC-02-rust-vault-and-sidecar.md) | Core Vault, Sidecar `.inkmd` & Busca Rápida | **2** | `src-tauri/src/vault/`, `src-tauri/src/search/` | `[x] Concluído` |
| [EPIC-03](./EPIC-03-ink-canvas-and-touch.md) | Ink Canvas Contínuo, Gestos 2-em-1 & Exportador SVG | **2** | `src/features/canvas/`, `src/lib/svg-exporter/` | `[x] Concluído` |
| [EPIC-04](./EPIC-04-rust-onnx-engine.md) | Motor ONNX Offline, DirectML & Gerenciador de Modelos | **2** | `src-tauri/src/inference/`, `src-tauri/src/models/`, `src/features/model-setup/` | `[x] Concluído` |
| [EPIC-05](./EPIC-05-markdown-live-editor.md) | Editor `CodeMirror 6` Live Preview, `KaTeX` & Sidebar | **2** | `src/features/editor/`, `src/features/vault-sidebar/` | `[x] Concluído` |
| [EPIC-06](./EPIC-06-integration-qa-and-installer.md) | Integração Final E2E, Persistência & Build `< 20 MB` | **3** | `src/app/`, `src-tauri/src/commands/`, `src-tauri/tauri.conf.json` | `[x] Concluído` |

---

## Protocolo para o Coordenador de Agentes

<orchestration_protocol>
1. **Fase Inicial (Sequencial):** Execute o `EPIC-01` primeiro com um único agente até que `cargo check` e `npm run build` passem com todos os contratos tipados e *mocks* IPC funcionando.
2. **Fase Paralela (Fan-out):** Dispare até **4 agentes simultâneos** para `EPIC-02`, `EPIC-03`, `EPIC-04` e `EPIC-05` (usando *workspaces* isolados/branches se disponíveis, ou respeitando estritamente as pastas exclusivas de cada épico).
3. **Fase de Convergência:** Com os 4 épicos da Onda 2 concluídos e testados individualmente, execute o `EPIC-06` para conectar os eventos reais entre Canvas, Rust ONNX, Vault e Editor, rodar testes E2E e gerar o instalador Windows.
</orchestration_protocol>
