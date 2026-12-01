# AGENTS.md — Guia Mestre para Equipe de Agentes de IA

Bem-vindo ao repositório do **InkMD** (codinome de desenvolvimento). Este documento é a fonte primária de contexto e coordenação para agentes autônomos encarregados de implementar a **v1.0**.

<project_identity>
- **Produto:** Aplicativo Desktop independente (*Standalone*) que funde um caderno digital manuscrito a um cofre de notas em **Markdown (`.md`) + LaTeX** compatível com o Obsidian.
- **Plataforma Primária (v1.0):** Windows 10/11, otimizado para **Notebooks 2-em-1 e Telas Touch com Caneta Stylus**.
- **Stack Oficial:** `Tauri v2` + `Rust` (`ort` crate / ONNX Runtime com `DirectML`) + `React 18/19` + `TypeScript` + `Vite` + `CodeMirror 6` + `KaTeX`.
- **Diferencial Técnico da v1.0:** Operação **100% Offline** após o download único dos modelos ONNX no primeiro uso. Conversão explícita via laço de seleção (`Texto`, `$Inline$`, `$$Bloco$$`, `SVG`) inserindo diretamente na posição do cursor em um layout *Split-View* (*Canvas contínuo* à esquerda | *Editor Markdown Live Preview* à direita).
</project_identity>

<hard_constraints>
1. **NÃO use APIs de IA em nuvem na v1.0:** Nenhuma chamada para OpenAI, Gemini, Anthropic ou Mathpix deve existir na v1.0. Toda inferência de texto e LaTeX roda localmente via `ONNX Runtime` (`DirectML` com fallback CPU). Deixe apenas a `trait TranscriptionEngine` extensível para a v2.0.
2. **NÃO implemente cálculo algébrico (CAS) ou plotagem de gráficos na v1.0:** Recursos estilo *Math Notes* (`=` calculando expressões e gráficos 2D) pertencem exclusivamente à **v2.0**.
3. **NÃO implemente visualização de Grafo 2D ou exportação PDF na v1.0:** Pertencem à **v1.1**.
4. **Zero Poluição no Vault:** Arquivos `.md` salvos na pasta do usuário devem ser 100% limpos e compatíveis com o Obsidian. Coordenadas de traços vetoriais e estado da UI devem ficar **exclusivamente** na pasta oculta `.inkmd/` na raiz do Vault.
5. **Rejeição de Palma Estrita:** Na ferramenta de desenho, `pointerType === "touch"` de 1 dedo **jamais** deve riscar o canvas — apenas `pointerType === "pen"` (com modo opcional de debug via mouse para desenvolvimento em máquinas sem caneta).
6. **Instalador Enxuto (< 20 MB):** NUNCA versione ou empacote arquivos `.onnx` pesados dentro do binário/repositório Git. Os modelos são baixados no primeiro uso para `%LOCALAPPDATA%/InkMD/models/`.
</hard_constraints>

---

## Ordem Obrigatória de Leitura Antes de Codar

1. [docs/01-PRD-v1.0.md](./docs/01-PRD-v1.0.md) — Requisitos funcionais (RF-01 a RF-14) e não funcionais.
2. [docs/02-ARCHITECTURE-AND-CONTRACTS.md](./docs/02-ARCHITECTURE-AND-CONTRACTS.md) — **LEITURA CRÍTICA:** Árvore de pastas obrigatória, esquemas `.ink.json` e contratos exatos de comandos `Tauri IPC` entre Frontend e Rust.
3. [docs/03-ONNX-OFFLINE-PIPELINE.md](./docs/03-ONNX-OFFLINE-PIPELINE.md) — Especificação do motor ONNX + DirectML, pré-processamento de imagem e gerenciador de modelos.
4. [docs/04-UX-TOUCH-AND-EDITOR.md](./docs/04-UX-TOUCH-AND-EDITOR.md) — Regras ergonômicas de Touch/Pen (alvos mínimos de `44x44px`), *Split-View*, exportação SVG Light/Dark e `CodeMirror 6` *Live Preview*.
5. [tasks/00-TASK-BOARD.md](./tasks/00-TASK-BOARD.md) — Grafo de execução paralela e índice dos Épicos (`EPIC-01` a `EPIC-06`).

---

## Divisão em Trilhas Paralelas (Anti-Conflito entre Agentes)

<workstreams>
Após a conclusão do **EPIC-01 (Scaffolding & Shared Types)**, até **4 agentes** podem trabalhar simultaneamente sem conflito de arquivos respeitando o isolamento de diretórios abaixo:

| Trilha / Agente | Épico Responsável | Diretórios Exclusivos de Escrita |
| :--- | :--- | :--- |
| **Agente 1 — Core Vault & Sidecar (Rust)** | `EPIC-02` | `src-tauri/src/vault/`, `src-tauri/src/search/` |
| **Agente 2 — Ink Canvas & SVG (Frontend)** | `EPIC-03` | `src/features/canvas/`, `src/lib/svg-exporter/` |
| **Agente 3 — Motor ONNX & Modelos (Rust)** | `EPIC-04` | `src-tauri/src/inference/`, `src-tauri/src/models/`, `src/features/model-setup/` |
| **Agente 4 — Editor Markdown Live Preview (Frontend)** | `EPIC-05` | `src/features/editor/`, `src/features/vault-sidebar/` |
| **Integrador Final** | `EPIC-06` | `src/app/`, `src-tauri/src/commands/`, `src-tauri/tauri.conf.json` |
</workstreams>

<definition_of_done>
Uma task só pode ser marcada como `[x]` em `tasks/` quando:
1. Compila sem erros (`cargo check` / `cargo test` no Rust e `npm run typecheck` / `npm run build` no Frontend).
2. Respeita rigorosamente as assinaturas e tipos definidos em `docs/02-ARCHITECTURE-AND-CONTRACTS.md`.
3. Possui modo de teste/simulação funcional (incluindo *toggle* de "Permitir desenho com Mouse em modo Dev" para validação em máquinas sem tela touch).
4. Atualiza o checklist correspondente no arquivo do Épico e em `tasks/00-TASK-BOARD.md`.
</definition_of_done>
