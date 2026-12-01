# EPIC-03 — Ink Canvas Contínuo, Gestos 2-em-1 & Exportador SVG

**Onda:** 2 (Paralelizável com EPIC-02, EPIC-04 e EPIC-05)  
**Escopo Exclusivo de Escrita:** `src/features/canvas/`, `src/lib/svg-exporter/`  
**Referências Obrigatórias:** [04-UX-TOUCH-AND-EDITOR.md](../docs/04-UX-TOUCH-AND-EDITOR.md), [02-ARCHITECTURE-AND-CONTRACTS.md](../docs/02-ARCHITECTURE-AND-CONTRACTS.md)

<objective>
Construir a superfície de escrita à mão de alta performance (60–120Hz) otimizada para telas Windows Touch / 2-em-1 com rejeição de palma estrita, gestos de dois dedos, rolagem vertical infinita, seleção por laço com menu flutuante `44x44px`, indicador visual pós-conversão e exportador `.svg` adaptável a temas Claro/Escuro.
</objective>

---

## Checklist de Tasks

- [x] **T3.1 — Engine de Duplo Canvas & Viewport Culling (`canvas/CanvasSurface.tsx`):**
  - Implementar arquitetura de dois `<canvas>` sobrepostos (`StaticStrokesCanvas` + `ActiveStrokeCanvas`) com suporte a `window.devicePixelRatio` para nitidez máxima em telas HiDPI.
  - Renderizar fundos configuráveis (`dots`, `grid`, `lines`, `blank`).
  - Usar `stroke.bbox` para desenhar no `StaticStrokesCanvas` apenas traços visíveis no viewport atual, garantindo fluidez mesmo em notas longas com milhares de traços.
  - Expandir `canvasHeight` automaticamente em `+1200px` quando o usuário escrever a menos de `400px` da borda inferior.

- [x] **T3.2 — Máquina de Estados `Pointer Events` (Caneta vs. Toque vs. Mouse Dev):**
  - `touch-action: none` obrigatório na superfície.
  - `pointerType === "pen"`: coletar `getCoalescedEvents()`, pressão real, gerar malha suave via `perfect-freehand` e suportar botão lateral/borracha da stylus (`buttons === 32` ou `button === 5`).
  - `pointerType === "touch"`: ignorar 1 dedo (rejeição absoluta de palma); rastrear 2 ponteiros ativos simultâneos para *Pan* 2D e *Pinch-to-Zoom* (`0.5x` a `3.0x`) ancorado no centroide entre os dedos.
  - `pointerType === "mouse"`: suportar scroll via `Wheel`, zoom via `Ctrl+Wheel` e escrita apenas quando a prop `allowMouseDrawing` estiver ativa.

- [x] **T3.3 — Barra de Ferramentas Touch (`>= 44x44px`) & Histórico Undo/Redo:**
  - Ferramentas: Caneta (`neutral`, `blue`, `red`, `green`, `amber` + 3 espessuras), Marca-texto, Borracha por traço (*stroke hit-testing* rápido), Laço, Seletor de Fundo, Toggle *"Destacar já convertidos"* e *Undo/Redo* completo por pilha de ações.

- [x] **T3.4 — Seleção por Laço Poligonal & Menu Flutuante de Conversão:**
  - Ao fechar o laço, identificar todos os traços contidos/intersectados (*Ray Casting / Point-in-Polygon*).
  - Exibir *bounding box* de seleção e posicionar menu flutuante inteligente (nunca cortado pelas bordas do painel) com botões `>= 44px`:
    - `[ Texto ]`, `[ $Inline$ ]`, `[ $$Bloco$$ ]`, `[ SVG ]`, `[ Excluir ]`.
  - Exibir estado *loading* durante a chamada assíncrona de conversão, marcar `stroke.converted = true` após sucesso (renderizando com opacidade `0.45` quando o destaque estiver ativo) e disparar callback `onConvertedOutput(markdownSnippet)` para o Shell/Editor.

- [x] **T3.5 — Exportador SVG Vetorial Adaptável (`src/lib/svg-exporter/`):**
  - Implementar `strokesToAdaptiveSvg(strokes: Stroke[]): string` recortando pelo *bounding box* com padding de `12px`.
  - Mapear `colorRole === "neutral"` para `fill="currentColor"` (garantindo visibilidade automática em temas Claro e Escuro no InkMD e no Obsidian) e cores explícitas para seus códigos hexadecimais.
  - Criar testes unitários (Vitest) validando o XML/SVG gerado, `viewBox`, recorte de coordenadas e presença de `currentColor`.

---

<acceptance_criteria>
1. Tocar com 1 dedo na tela nunca gera pontos ou riscos indesejados; 2 dedos fazem *pan/zoom* suave; caneta desenha com variação de espessura por pressão.
2. Em modo Dev (`allowMouseDrawing = true`), todo o fluxo de escrever, apagar, selecionar com laço e gerar SVG pode ser testado apenas com mouse.
3. O SVG gerado a partir de traços `neutral` renderiza escuro em fundo claro e claro em fundo escuro automaticamente.
</acceptance_criteria>
