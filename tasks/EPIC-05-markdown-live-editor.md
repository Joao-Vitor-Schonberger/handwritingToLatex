# EPIC-05 — Editor Markdown Live Preview (`CodeMirror 6` + `KaTeX`), Barra de Toque & Sidebar

**Onda:** 2 (Paralelizável com EPIC-02, EPIC-03 e EPIC-04)  
**Escopo Exclusivo de Escrita:** `src/features/editor/`, `src/features/vault-sidebar/`  
**Referências Obrigatórias:** [04-UX-TOUCH-AND-EDITOR.md](../docs/04-UX-TOUCH-AND-EDITOR.md), [02-ARCHITECTURE-AND-CONTRACTS.md](../docs/02-ARCHITECTURE-AND-CONTRACTS.md)

<objective>
Desenvolver o painel direito com editor Markdown *Live Preview* estilo Obsidian sobre `CodeMirror 6` + `KaTeX`, inserção inteligente na última posição do cursor vinda do Canvas, barra auxiliar de toque para uso sem teclado físico e a Sidebar de navegação do Vault com busca rápida e `[[wikilinks]]`.
</objective>

---

## Checklist de Tasks

- [x] **T5.1 — Core `CodeMirror 6` + Persistência de Cursor (`editor/MarkdownLiveEditor.tsx`):**
  - Configurar `EditorView` com `@codemirror/lang-markdown`, histórico undo/redo, quebra de linha suave (`EditorView.lineWrapping`) e temas adaptáveis Claro/Escuro.
  - Rastrear continuamente `lastSelectionRange` para expor método imperativo `insertSnippetAtCursor(snippet: string, mode: "inline" | "block")` — funcionando perfeitamente mesmo quando o foco estava no Canvas à esquerda!
  - Implementar *auto-save* com *debounce* de `500ms` chamando `saveMarkdown`.

- [x] **T5.2 — Extensões `Live Preview` (KaTeX, SVG Embeds e Wikilinks):**
  - **Matemática (`$...$` e `$$...$$`):** Decorar intervalos fora do cursor ativo com `WidgetType` renderizando `katex.renderToString(..., { throwOnError: false })`. Ao tocar/posicionar o cursor dentro da fórmula, revelar imediatamente o código LaTeX bruto para edição.
  - **Imagens e Diagramas (`![[assets/foo.svg]]` e `![](assets/foo.svg)`):** Quando o cursor não estiver na linha, renderizar preview visual do SVG/PNG resolvendo o caminho absoluto da pasta da nota no Vault (usando `convertFileSrc` do Tauri e injetando SVGs locais com suporte a `currentColor` quando aplicável).
  - **Wikilinks (`[[Nota]]` e `[[Nota|Apelido]]`):** Renderizar pill clicável/tocável fora do cursor que aciona `onNavigateWikilink(target)` ao toque; configurar autocompletar `@codemirror/autocomplete` ao digitar `[[` consultando `listWikilinkTargets()`.

- [x] **T5.3 — Barra de Toque Auxiliar (*Touch Toolbar* `>= 44x44px`):**
  - Criar barra de ferramentas compacta (colapsável) acima ou abaixo do editor, usando `onPointerDown={(e) => e.preventDefault()}` para preservar o cursor ativo do `CodeMirror`:
    - Estrutural: `H1`, `H2`, `Lista`, `[[Link]]`
    - Matemática: `$Inline$`, `$$Bloco$$`, `x^{}`, `x_{}`, `\frac{}{}`, `\sqrt{}`, `=`
    - Ações rápidas sem teclado: `Espaço`, `Enter`, `Backspace`, `Undo`, `Redo`

- [x] **T5.4 — Explorador de Vault & Modal de Busca Rápida (`src/features/vault-sidebar/`):**
  - Árvore de diretórios e notas `.md` com botões e itens confortáveis para toque (`min-height: 40–44px`), menu de contexto/ações para *Nova Nota*, *Nova Pasta*, *Renomear* e *Excluir*.
  - Botão "Abrir Pasta como Vault" usando diálogo nativo de diretório.
  - Modal de Busca Rápida (`Ctrl+P` / `Ctrl+Shift+F` ou botão de lupa no topo) consultando `searchVault(query)` com preview de trechos encontrados.

---

<acceptance_criteria>
1. Tocar numa equação renderizada em `KaTeX` abre seu código `$...$` na hora; tocar fora volta a renderizar sem saltos bruscos de layout.
2. Chamar `insertSnippetAtCursor("$$\\n\\int_0^1 x^2 dx\\n$$", "block")` enquanto o foco está fora do editor insere o bloco na última posição do cursor com quebras de linha limpas e já exibe a integral renderizada.
3. Todos os botões da *Touch Toolbar* editam o texto e posicionam o cursor dentro de `{}` (ex.: `\frac{| }{}`) sem precisar de teclado físico.
</acceptance_criteria>
