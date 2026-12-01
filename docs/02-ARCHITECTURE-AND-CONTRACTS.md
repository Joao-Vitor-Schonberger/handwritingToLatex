# 02 — Arquitetura de Pastas e Contratos de Código / IPC

> [!IMPORTANT]
> **Regra de Ouro para Agentes Paralelos:** NENHUM agente deve alterar nomes de tipos compartilhados ou assinaturas de comandos `Tauri IPC` abaixo sem atualizar este documento. Estes contratos garantem que Frontend TypeScript e Backend Rust se integrem sem conflitos.

---

## 1. Estrutura Obrigatória do Repositório

```text
handwriting/
├── AGENTS.md
├── README.md
├── docs/
├── tasks/
├── package.json
├── tsconfig.json
├── vite.config.ts
├── index.html
├── src/                                  # Frontend React + TypeScript
│   ├── main.tsx
│   ├── app/                              # Shell principal, Split-View, ThemeProvider e Stores globais
│   ├── shared/                           # Tipos TypeScript espelhados do Rust + wrappers invoke()
│   │   ├── types.ts                      # CONTRATO OFICIAL TS
│   │   └── ipc.ts                        # Funções tipadas chamando invoke() do Tauri
│   ├── features/
│   │   ├── vault-sidebar/                # Árvore de arquivos, busca rápida e seletor de Vault
│   │   ├── canvas/                       # Ink Canvas contínuo, PointerEvents, Laço e Menu Flutuante
│   │   ├── editor/                       # CodeMirror 6 Live Preview + KaTeX + Touch Toolbar
│   │   └── model-setup/                  # Modal/Tela de download e status dos modelos ONNX no 1º uso
│   └── lib/
│       └── svg-exporter/                 # Conversão vetorial de traços -> string SVG adaptável
└── src-tauri/                            # Backend Nativo Rust (Tauri v2)
    ├── Cargo.toml
    ├── tauri.conf.json
    └── src/
        ├── main.rs
        ├── lib.rs
        ├── types.rs                      # CONTRATO OFICIAL RUST (serde Serialize/Deserialize)
        ├── commands/                     # Handlers #[tauri::command] finos delegando aos módulos
        ├── vault/                        # Leitura/escrita .md, assets/*.svg e sidecar .inkmd/strokes/
        ├── search/                       # Índice leve em memória p/ busca rápida e [[wikilinks]]
        ├── models/                       # Download HTTP streaming, verificação SHA-256 e cache local
        └── inference/                    # Trait TranscriptionEngine, rasterizador offscreen e sessões ort
```

---

## 2. Estrutura em Disco do Vault do Usuário

```text
<VaultRoot>/
├── Calculo-I/
│   ├── Limites.md                                # Markdown + LaTeX limpo (UTF-8)
│   └── assets/
│       └── limites-diag-a1b2c3.svg               # SVG recortado com currentColor
└── .inkmd/                                       # Oculto / Ignorado pelo Obsidian
    ├── workspace.json                            # Última nota, tema, proporção do Split-View
    └── strokes/
        └── Calculo-I__Limites.ink.json           # Caminho relativo com "/" substituído por "__"
```

> **Regra de Mapeamento de Nome Sidecar:** Para evitar árvore profunda espelhada ou colisões, o caminho relativo da nota a partir da raiz do Vault (sem extensão `.md`) tem separadores `/` ou `\` convertidos em `__` (duplo underscore) e caracteres especiais escapados, gerando `<VaultRoot>/.inkmd/strokes/<encoded_rel_path>.ink.json`. Quando `rename_note` ou `delete_note` rodar no Rust, o sidecar correspondente **deve** ser renomeado ou removido atomicamente.

---

## 3. Contratos de Tipos (`src/shared/types.ts` ↔ `src-tauri/src/types.rs`)

<contracts_types>
```typescript
// src/shared/types.ts (camelCase via #[serde(rename_all = "camelCase")] no Rust)

export type PenColorRole = "neutral" | "blue" | "red" | "green" | "amber";
export type ToolKind = "pen" | "highlighter" | "eraser" | "lasso";
export type BackgroundPattern = "dots" | "grid" | "lines" | "blank";
export type ConversionKind = "text" | "math_inline" | "math_block" | "svg";

export interface StrokePoint {
  x: number;          // Coordenada lógica do canvas em px
  y: number;          // Coordenada lógica do canvas em px
  pressure: number;   // 0.0 a 1.0 (default 0.5 se hardware não informar)
  t: number;          // Timestamp relativo em ms desde o início do traço
}

export interface Stroke {
  id: string;                 // UUID v4 ou nanoid curto
  tool: "pen" | "highlighter";
  colorRole: PenColorRole;    // "neutral" adapta entre #111827 (Light) e #F3F4F6 (Dark)
  baseWidth: number;          // Espessura base em px (ex.: 2.5 p/ caneta, 14 p/ marca-texto)
  points: StrokePoint[];
  bbox: [number, number, number, number]; // [minX, minY, maxX, maxY] pré-calculado p/ culling rápido
  converted: boolean;         // true após ser enviado p/ Texto, LaTeX ou SVG
}

export interface NoteSidecar {
  schemaVersion: 1;
  noteRelPath: string;        // Ex.: "Calculo-I/Limites.md"
  canvasHeight: number;       // Altura atual da folha contínua (default inicial: 1600)
  background: BackgroundPattern;
  viewport: {
    scrollTop: number;
    zoom: number;             // 0.5 a 3.0 (default 1.0)
  };
  strokes: Stroke[];
  updatedAt: string;          // ISO-8601
}

export interface VaultNode {
  name: string;
  relPath: string;            // Sempre usando "/" como separador (ex.: "Calculo-I/Limites.md")
  isDir: boolean;
  children?: VaultNode[];
}

export interface NotePayload {
  relPath: string;
  markdown: string;
  sidecar: NoteSidecar;
}

export interface SearchHit {
  relPath: string;
  title: string;
  snippet: string;
  lineNumber?: number;
}

export interface ConversionRequest {
  noteRelPath: string;
  kind: Exclude<ConversionKind, "svg">; // SVG pode ser salvo via comando dedicado save_svg_asset
  strokes: Stroke[];                    // Apenas os traços selecionados pelo laço!
}

export interface ConversionResponse {
  kind: Exclude<ConversionKind, "svg">;
  rawOutput: string;          // Texto puro ou expressão LaTeX sem delimitadores
  formattedMarkdown: string;  // Pronto para inserir no cursor (ex.: "$x^2$" ou "$$\n...\n$$")
  warnings: string[];         // Ex.: chaves auto-balanceadas
  elapsedMs: number;
}

export interface ModelBundleStatus {
  ready: boolean;
  modelsDir: string;
  executionProvider: "DirectML" | "CPU" | "Uninitialized";
  installedModels: {
    id: "text_ocr" | "math_ocr";
    name: string;
    installed: boolean;
    sizeBytes: number;
  }[];
}
```
</contracts_types>

---

## 4. Contratos de Comandos Tauri IPC (`invoke`)

<contracts_ipc>
Todos os comandos expostos em `src-tauri/src/commands/` devem seguir exatamente estes nomes e assinaturas:

### 4.1 Vault & Notas (`EPIC-02`)
* `open_vault(vault_path: String) -> Result<Vec<VaultNode>, String>`
  Valida diretório, garante criação de `.inkmd/strokes/`, inicializa índice de busca/wikilinks e retorna a árvore completa de pastas e `.md` (ignorando pastas iniciadas por `.` e pastas `assets`).
* `load_note(rel_path: String) -> Result<NotePayload, String>`
  Lê o `.md` e o `.ink.json` correspondente (ou cria `NoteSidecar` default em memória se ainda não houver traços).
* `save_markdown(rel_path: String, markdown: String) -> Result<(), String>`
  Grava atomicamente o `.md` em UTF-8 e atualiza o índice em memória para busca/`[[wikilinks]]`.
* `save_sidecar(rel_path: String, sidecar: NoteSidecar) -> Result<(), String>`
  Grava atomicamente o `.ink.json` correspondente em `.inkmd/strokes/`.
* `create_note(rel_path: String) -> Result<NotePayload, String>`
  Cria arquivo `.md` vazio (e diretórios pais se necessário) e retorna `NotePayload`.
* `create_folder(rel_path: String) -> Result<(), String>`
* `rename_entry(old_rel_path: String, new_rel_path: String) -> Result<(), String>`
  Renomeia nota/pasta e move sincronicamente o `.ink.json` correspondente.
* `delete_entry(rel_path: String) -> Result<(), String>`
  Remove nota/pasta e seu `.ink.json` correspondente.
* `search_vault(query: String) -> Result<Vec<SearchHit>, String>`
* `list_wikilink_targets() -> Result<Vec<String>, String>`
  Retorna lista rápida de títulos/caminhos relativos para o autocompletar `[[` do `CodeMirror 6`.
* `save_svg_asset(note_rel_path: String, svg_content: String) -> Result<String, String>`
  Cria `<pasta_da_nota>/assets/diag-<curto_hash>.svg`, grava `svg_content` e retorna a sintaxe Markdown pronta para inserção (ex.: `![[assets/diag-8f3a1b.svg]]`) além de permitir resolução do caminho local para preview no editor.

### 4.2 Modelos ONNX & Inferência (`EPIC-04`)
* `get_model_status() -> Result<ModelBundleStatus, String>`
* `download_models() -> Result<ModelBundleStatus, String>`
  Emite eventos Tauri `model-download-progress` com payload `{ modelId: string, downloadedBytes: number, totalBytes: number, stage: "downloading" | "verifying" | "ready" }`.
* `import_offline_model_pack(zip_path: String) -> Result<ModelBundleStatus, String>`
* `transcribe_strokes(request: ConversionRequest) -> Result<ConversionResponse, String>`
  Recebe os vetores `Stroke[]` selecionados, rasteriza offscreen em Rust (tinta preta sobre fundo branco com margem limpa — independente de tema escuro ou zoom da UI!), roda o motor ONNX correspondente (`text_ocr` ou `math_ocr`) e devolve `ConversionResponse`.
</contracts_ipc>
