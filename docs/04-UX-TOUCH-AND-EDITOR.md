# 04 — Especificação de UX Touch/Stylus, Exportação SVG e Editor Live Preview

Este documento detalha as regras de implementação de Frontend para o **EPIC-03** (Canvas & SVG) e **EPIC-05** (Editor Markdown & Vault UI).

---

## 1. Máquina de Estados de Entrada (`Pointer Events` em Telas 2-em-1)

Em notebooks Windows 2-em-1 (Surface, Galaxy Book 360, Yoga), a mão do usuário repousa sobre a tela enquanto a caneta escreve. O componente `InkCanvas` deve usar exclusivamente **Pointer Events API** (`onPointerDown`, `onPointerMove`, `onPointerUp`, `onPointerCancel`) com `touch-action: none` no CSS do container:

<input_rules>
1. **Caneta (`e.pointerType === "pen"`):**
   * Usa `e.getCoalescedEvents()` (quando disponível no WebView2/Chromium) para capturar todos os pontos intermediários de hardware em telas de **120Hz**, garantindo curvas perfeitas sem serrilhado.
   * Captura `e.pressure` (`0.0` a `1.0`) e passa para `perfect-freehand` para renderizar espessura orgânica variável.
   * Se o botão lateral/traseiro da caneta estiver pressionado (`e.buttons === 32` ou `e.button === 5`), ativa temporariamente a **Borracha por Traço** enquanto pressionado.
2. **Toque de Dedo (`e.pointerType === "touch"`):**
   * **1 Dedo:** Ignorado na superfície do canvas (Zero risco de palma ou dedo riscar a folha).
   * **2 Dedos simultâneos:** Calcula o centroide `(cx, cy)` e distância euclidiana `d` entre os dois ponteiros ativos para aplicar *Pan* (rolagem vertical/horizontal fluida) e *Pinch-to-Zoom* (`0.5x` a `3.0x`).
3. **Mouse (`e.pointerType === "mouse"`):**
   * Roda do mouse (`onWheel`) faz rolagem vertical (e `Ctrl + Wheel` faz zoom).
   * Botão do meio (ou `Espaço + Arrastar`) faz *Pan*.
   * Botão esquerdo só desenha/seleciona se a flag `allowMouseDrawing` estiver ativa (ligada por padrão em `import.meta.env.DEV` e alternável nas configurações).
</input_rules>

---

## 2. Performance de Renderização em Rolagem Vertical Contínua

* **Camada Dupla de `<canvas>` HTML5:**
  1. `StaticStrokesCanvas` (fundo): Renderiza apenas os traços finalizados que intersectam o *viewport* visível atual (`stroke.bbox` vs `viewportRect`), evitando redesenhar 3.000 traços fora da tela a cada frame.
  2. `ActiveStrokeCanvas` (topo): Limpa e desenha **apenas o traço atual em movimento** (ou o polígono do laço em andamento) a 60–120fps com custo computacional quase zero. Ao soltar a caneta (`pointerUp`), transfere o traço finalizado para a camada estática e agenda *auto-save* com *debounce* de `800ms` para `save_sidecar`.
* **Expansão Automática da Folha:** Sempre que um novo traço terminar a menos de `400px` do `canvasHeight` atual, expandir `canvasHeight += 1200px` suavemente.

---

## 3. Fluxo do Laço e Menu Flutuante (`44x44px`)

1. Com a ferramenta **Laço** ativa, o usuário desenha um caminho fechado (ou quase fechado, fechando automaticamente o segmento final ao soltar a caneta).
2. Filtra todos os traços cujo conjunto de pontos tenha interseção com o polígono (algoritmo *Point-in-Polygon / Ray Casting*).
3. Destaca os traços selecionados com um *bounding box* tracejado suave e posiciona o **Menu Flutuante** imediatamente abaixo (ou acima, se estiver no rodapé da tela):
   * `[ Texto ]` | `[ $Inline$ ]` | `[ $$Bloco$$ ]` | `[ SVG ]` | `[ Excluir ]`
   * Cada botão deve ter altura mínima de `44px`, padding horizontal confortável (`>= 14px`) e feedback visual imediato de *loading spinner* durante os `< 800ms` de inferência ONNX.
4. Assim que a conversão retorna com sucesso:
   * Dispara evento/callback `insertAtEditorCursor(formattedMarkdown)` no Editor `.md`.
   * Marca `stroke.converted = true` nos traços selecionados, reduzindo sua opacidade visual para `0.45` (caso o *toggle* "Destacar já convertidos" esteja ativo).

---

## 4. Especificação do Exportador SVG Adaptável (`src/lib/svg-exporter/`)

Quando o usuário escolhe `[ SVG ]`, a geração acontece instantaneamente no Frontend e a gravação em disco usa `save_svg_asset`:
1. Calcula o *bounding box* exato dos traços selecionados + margem de `12px`.
2. Translada todas as coordenadas por `(-minX + 12, -minY + 12)` para o SVG começar em `(0, 0)`.
3. Converte cada traço em `<path d="..." />` suave (contorno preenchido gerado por `perfect-freehand` ou curva quadrática SVG):
   * Se `stroke.colorRole === "neutral"`, utiliza `fill="currentColor"` (ou `stroke="currentColor"`). No preview do InkMD, `color` herda o texto do tema ativo; no Obsidian, `svg` com `currentColor` ou estilo adaptável permanece nítido em temas claros e escuros.
   * Se `stroke.colorRole` for colorido (`blue`, `red`, `green`, `amber`), aplica a cor hexadecimal correspondente da paleta semântica.

---

## 5. Editor Markdown `Live Preview` (`CodeMirror 6` + `KaTeX`)

Localizado em `src/features/editor/`:

### 5.1 Comportamento Live Preview
Implementar extensões `CodeMirror 6` (`@codemirror/view`, `@codemirror/state`, `@codemirror/lang-markdown`):
* **Regra de Revelação pelo Cursor:** Uma decoração visual (`Decoration.replace` ou `Decoration.widget`) **só é aplicada quando a seleção/cursor do usuário NÃO está dentro do intervalo `[from, to]` daquele elemento**. Assim que o usuário toca ou clica sobre uma fórmula renderizada, ela se abre instantaneamente exibindo `$x_1$` para edição direta; ao mover o cursor para fora, volta a renderizar via `KaTeX`.
* **Elementos Renderizados no Live Preview:**
  * Matemática Inline `$...$` → `katex.renderToString(tex, { displayMode: false, throwOnError: false })`
  * Matemática em Bloco `$$...$$` → Widget de bloco centralizado com `displayMode: true`
  * Embeds de Imagem/SVG `![[assets/arquivo.svg]]` e `![](assets/arquivo.svg)` → Widget `<img>` / SVG inline resolvendo o caminho local do Vault via protocolo seguro `convertFileSrc` do Tauri
  * Links Internos `[[Nota]]` ou `[[Nota|Apelido]]` → Pill clicável que navega para a nota alvo ao tocar
  * Estilização tipográfica de títulos (`#` a `####`), listas e blocos de código

### 5.2 Inserção Inteligente na Posição do Cursor
* O editor deve manter a última posição conhecida do cursor (`lastSelectionPos`) mesmo quando o usuário toca no Canvas à esquerda (que tira o foco DOM do editor).
* Quando uma conversão chega do Canvas:
  * Se for `$Inline$` ou `Texto`, insere exatamente em `lastSelectionPos` (adicionando espaço simples se colado em palavra anterior).
  * Se for `$$Bloco$$` ou `SVG`, garante quebra de linha dupla `\n\n` antes e depois caso não esteja em linha vazia, posicionando o cursor logo após o bloco inserido.

### 5.3 Barra de Toque Auxiliar (*Touch Toolbar*)
Fixada no topo ou rodapé do painel direito (colapsável), com botões `>= 44x44px` que usam `onPointerDown={(e) => e.preventDefault()}` para **não roubar o foco do cursor do CodeMirror**:
* Formatação estrutural: `H1`, `H2`, `Lista (-)`, `Link [[]]`.
* Matemática rápida: `$...$`, `$$...$$`, `x^{}` (posiciona cursor dentro de `{}`), `x_{}`, `\frac{}{}`, `\sqrt{}`.
* Edição sem teclado: `Espaço`, `Enter`, `Backspace`, `Undo`, `Redo`.
