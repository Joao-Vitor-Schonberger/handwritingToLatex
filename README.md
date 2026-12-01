# InkMD — Caderno Manuscrito para Markdown + LaTeX (Offline-First)

Aplicativo desktop independente para Windows (otimizado para **Notebooks 2-em-1 e Telas Touch com Caneta**) que une a escrita manual livre à organização aberta de arquivos **Markdown (`.md`) + LaTeX**, mantendo compatibilidade direta com pastas (*Vaults*) do **Obsidian**.

---

## Visão da v1.0

* **Split-View Fluido:** Escreva livremente em um *Canvas* de rolagem vertical contínua à esquerda enquanto constrói sua nota `.md` estruturada à direita.
* **Conversão 100% Offline via ONNX + DirectML:** Circule qualquer trecho com o laço e toque no menu flutuante (`Texto`, `$Inline$`, `$$Bloco$$` ou `SVG`) para converter localmente usando aceleração de GPU integrada do Windows — zero dependência de nuvem ou chave de API.
* **Diagramas Inteligentes (`.svg`):** Esboços e desenhos geométricos são recortados vetorialmente para `assets/*.svg` adaptáveis aos temas Claro e Escuro.
* **Persistência Dual Não-Destrutiva:** Seus traços originais nunca são perdidos (salvos em `.inkmd/strokes/`), recebendo um indicador visual sutil quando já convertidos, sem poluir seus arquivos `.md`.
* **Editor Live Preview + Touch Toolbar:** Baseado em `CodeMirror 6` + `KaTeX`, com barra rápida de símbolos e formatação acionável por toque para uso confortável mesmo com o teclado do 2-em-1 dobrado.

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
