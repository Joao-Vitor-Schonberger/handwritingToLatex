# EPIC-02 — Core Vault, Sidecar `.inkmd` & Busca Rápida (Rust)

**Onda:** 2 (Paralelizável com EPIC-03, EPIC-04 e EPIC-05)  
**Escopo Exclusivo de Escrita:** `src-tauri/src/vault/`, `src-tauri/src/search/`  
**Referências Obrigatórias:** [02-ARCHITECTURE-AND-CONTRACTS.md](../docs/02-ARCHITECTURE-AND-CONTRACTS.md), [01-PRD-v1.0.md](../docs/01-PRD-v1.0.md)

<objective>
Implementar em Rust toda a camada de persistência *Local-First* compatível com o Obsidian: leitura/escrita atômica de `.md`, gerenciamento sincronizado dos arquivos vetoriais `.inkmd/strokes/*.ink.json`, gravação de diagramas `.svg` em `assets/` e índice rápido em memória para busca textual e autocompletar de `[[wikilinks]]`.
</objective>

---

## Checklist de Tasks

- [x] **T2.1 — Codificador de Caminhos & Inicialização do Vault (`vault/paths.rs`):**
  - Normalizar caminhos relativos sempre com `/` no JSON/IPC mesmo rodando no Windows (`\`), bloqueando qualquer tentativa de *path traversal* (`..` fora da raiz do Vault).
  - Implementar função determinística e reversível/segura `note_rel_to_sidecar_filename("Calculo-I/Limites.md") -> "Calculo-I__Limites.ink.json"`.
  - Garantir criação automática de `<VaultRoot>/.inkmd/strokes/` na abertura do Vault.

- [x] **T2.2 — Operações CRUD Atômicas de Notas e Sidecars (`vault/manager.rs`):**
  - Implementar gravação atômica (escrever em `.tmp` na mesma pasta e usar `std::fs::rename`) para `save_markdown` e `save_sidecar`, prevenindo corrupção de notas caso a bateria do 2-em-1 acabe durante o *auto-save*.
  - Implementar `open_vault` varrendo diretórios recursivamente, ordenando pastas antes de arquivos alfabeticamente e ocultando pastas iniciadas por `.` (como `.obsidian`, `.git`, `.inkmd`) e pastas `assets` na árvore de notas.
  - Implementar `load_note`, `create_note` e `create_folder`.

- [x] **T2.3 — Sincronismo de Renomeação e Exclusão:**
  - Implementar `rename_entry`: ao renomear uma nota `.md` (ou uma pasta inteira contendo várias notas!), localizar e renomear todos os arquivos `.ink.json` correspondentes dentro de `.inkmd/strokes/`.
  - Implementar `delete_entry`: remover o `.md` (ou pasta) e limpar os respectivos `.ink.json`.

- [x] **T2.4 — Persistência de Diagramas SVG (`save_svg_asset`):**
  - Dado `note_rel_path` (ex.: `"Fisica/Aula01.md"`) e `svg_content`, criar `<VaultRoot>/Fisica/assets/` se não existir, gerar nome único `aula01-diag-<6chars>.svg`, salvar o arquivo UTF-8 e retornar `"![[assets/aula01-diag-<6chars>.svg]]"`.

- [x] **T2.5 — Índice Leve em Memória para Busca e `[[wikilinks]]` (`src-tauri/src/search/`):**
  - Ao abrir o Vault (e incrementalmente a cada `save_markdown` / `create_note` / `rename_entry` / `delete_entry`), manter mapa em memória de notas.
  - Implementar `list_wikilink_targets()` retornando nomes curtos (e caminhos relativos quando houver homônimos em pastas diferentes).
  - Implementar `search_vault(query)` case-insensitive buscando primeiro em títulos (maior peso) e depois em linhas do corpo `.md`, retornando até 50 `SearchHit` com snippet e número da linha.

- [x] **T2.6 — Testes Unitários em Rust:**
  - Criar testes usando diretórios temporários (`tempfile`) cobrindo: criação de Vault, escrita/leitura dual `.md` + `.ink.json`, renomeação de nota e pasta sincronizando sidecars, geração de SVG em `assets/` e busca textual.

---

<acceptance_criteria>
1. `cargo test` passa 100% nos módulos `vault` e `search`.
2. Nenhum arquivo estranho é criado fora de `.inkmd/` e `assets/`, mantendo a pasta 100% limpa se aberta no Obsidian.
3. Renomear uma pasta com subnotas não deixa sidecars órfãos nem perde os traços das notas movidas.
</acceptance_criteria>
