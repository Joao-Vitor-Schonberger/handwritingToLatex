# 01 — Requisitos de Produto (PRD Consolidado v1.0)

## 1. Contexto e Objetivo
O **InkMD** resolve a desconexão entre **escrever/raciocinar à mão** (especialmente em disciplinas com notação matemática e diagramas) e **estruturar conhecimento em arquivos Markdown (`.md`) + LaTeX**.

A **v1.0** entrega um aplicativo desktop nativo para **Windows 10/11**, projetado prioritariamente para **Notebooks 2-em-1 e Telas Touch com Caneta Stylus**, operando **100% offline** via modelos ONNX acelerados localmente e salvando notas em uma estrutura de pastas (*Vault*) 100% compatível com o **Obsidian**.

---

## 2. Escopo e Roadmap

<scope_matrix>
| Versão | Foco | Entra nesta versão | Fica fora desta versão |
| :--- | :--- | :--- | :--- |
| **v1.0 (Atual)** | Captura Manuscrita → `.md` + LaTeX + `.svg` (100% Offline) | Split-View, Canvas vertical contínuo, Palm Rejection estrito, Laço explícito (`Texto`, `$Inline$`, `$$Bloco$$`, `SVG`), ONNX + DirectML, Live Preview (`CodeMirror 6` + `KaTeX`), Barra de toque, Árvore de Vault, Busca rápida, `[[wikilinks]]`, Temas Claro/Escuro. | APIs de IA em nuvem, Grafo 2D, Exportação PDF, Resolução algébrica (`=`) e Gráficos 2D. |
| **v1.1** | Organização PKM & Exportação | Grafo 2D de notas, painel de `#tags`, exportação para PDF. | Cálculo algébrico e IA generativa. |
| **v2.0** | Math Engine & IA Semântica | Motor algébrico local (CAS) ao escrever `=`, variáveis na página, gráficos 2D interativos e conector opcional de VLM/IA guiado por arquivo `.md` de instruções para conversão automática de página inteira. | — |
</scope_matrix>

---

## 3. Requisitos Funcionais (RF)

### Módulo A — Ergonomia Touch, Stylus e Canvas Contínuo
* **RF-01 (Discriminação Caneta vs. Toque):** Quando uma ferramenta de tinta ou laço estiver ativa, apenas `pointerType === "pen"` desenha ou seleciona (com curva de pressão). Eventos `pointerType === "touch"` de 1 dedo são descartados na superfície de escrita (*palm rejection*), enquanto 2 dedos controlam *pan* e *pinch-to-zoom*. Deve existir uma opção nas configurações (`Modo Dev: Permitir escrita com Mouse`) para testes em PCs sem caneta.
* **RF-02 (Canvas Vertical Contínuo):** Superfície com largura de página confortável e extensão vertical dinâmica (cresce automaticamente ao se aproximar do fim da folha), com opções de fundo: pontilhado (*dot grid*), quadriculado, pautado ou liso.
* **RF-03 (Ferramentas de Escrita):** Caneta (espessuras e paleta enxuta com cor "Automática/Neutra" que inverte entre Claro/Escuro), Marca-texto semitransparente, Borracha por traço (*stroke eraser*), Laço poligonal livre e *Undo/Redo* por nota. Todos os botões da UI devem ter área mínima clicável de `44x44px`.
* **RF-04 (Indicador Pós-Conversão):** Traços já convertidos permanecem intactos no arquivo `.ink.json` da nota e exibem um estilo visual sutil de *"já convertido"* (ex.: opacidade reduzida para `45%` ou contorno tracejado discreto ao passar o laço, com *toggle* na barra superior para mostrar/ocultar a distinção).

### Módulo B — Conversão Explícita 100% Offline (ONNX + SVG)
* **RF-05 (Menu Flutuante de Seleção):** Assim que o usuário fecha o laço ao redor de um conjunto de traços, exibe-se um menu flutuante colado à caixa delimitadora (*bounding box*) contendo 4 botões de toque rápido:
  1. `Texto` — Executa OCR textual manuscrito e insere texto simples no cursor do editor `.md`.
  2. `$Inline$` — Executa OCR matemático (HMER) e insere `$latex$` na posição atual do cursor.
  3. `$$Bloco$$` — Executa OCR matemático (HMER) e insere bloco `$$\nlatex\n$$` no cursor.
  4. `SVG` — Exporta os traços selecionados como arquivo vetorial recortado em `<pasta-da-nota>/assets/<slug>-<id>.svg` e insere `![[assets/<slug>-<id>.svg]]` no cursor.
* **RF-06 (SVGs Adaptáveis a Tema Claro/Escuro):** Traços desenhados com a cor "Neutra/Padrão" devem ser serializados no `.svg` com `stroke="currentColor"` (ou filtro equivalente compatível com Obsidian) para garantir contraste tanto em fundo branco quanto em fundo escuro. Cores explícitas (ex.: vermelho, azul, verde) mantêm seu código hexadecimal.
* **RF-07 (Gerenciador de Modelos no 1º Uso):** Na primeira execução sem modelos instalados, apresentar modal/tela clara de configuração inicial que baixa os pacotes `.onnx` para `%LOCALAPPDATA%/InkMD/models/`, valida integridade via SHA-256 e libera o uso 100% offline permanente. Permitir também "Importar pacote `.zip` local" caso a máquina nunca tenha acesso à rede.
* **RF-08 (Validação Sintática Pós-OCR):** Antes de inserir o LaTeX retornado pelo modelo ONNX, validar sintaxe (balanceamento de chaves `{}` e teste via parser `KaTeX`). Caso haja erro sintático menor (ex.: `{` pendente ao fim), aplicar sanitização determinística ou sinalizar visualmente o bloco para ajuste rápido.

### Módulo C — Split-View e Editor Markdown Live Preview
* **RF-09 (Modos de Visualização):** Alternância instantânea entre três layouts: **Somente Canvas**, **Split-View Redimensionável (50/50 padrão)** e **Somente Markdown**.
* **RF-10 (Live Preview estilo Obsidian):** Editor construído sobre `CodeMirror 6` que renderiza cabeçalhos, negrito/itálico, listas, imagens `![[...]]` / `![](...)` e fórmulas `KaTeX` (`$...$` e `$$...$$`) ao vivo, revelando o texto fonte Markdown/LaTeX apenas na linha ou expressão onde o cursor estiver ativo.
* **RF-11 (Barra de Toque para Edição sem Teclado):** Barra compacta acoplada ao editor `.md` contendo botões grandes (`>= 44px`) para inserir/envolver rapidamente: `#`, `##`, `- `, `[[ ]]`, `$ $`, `$$ $$`, `^`, `_`, `\frac{}{}`, `\sqrt{}`, `=`, `Backspace` e `Undo/Redo`.

### Módulo D — Vault Local (Compatibilidade Obsidian)
* **RF-12 (Gestão de Arquivos em Tempo Real):** Selecionar pasta local como Vault; criar, renomear, mover e excluir pastas e notas `.md`, sincronizando automaticamente o arquivo *sidecar* correspondente em `.inkmd/strokes/`.
* **RF-13 (Wikilinks e Busca Rápida):** Autocompletar `[[Nome da Nota]]` listando notas existentes no Vault, abrir a nota ao tocar/clicar no link (criando-a caso ainda não exista) e modal/barra de busca rápida por título e conteúdo textual.
* **RF-14 (Temas Claro e Escuro):** Alternância global persistida em `.inkmd/workspace.json`, ajustando UI, folha do canvas, tinta neutra e preview `KaTeX`.

---

## 4. Requisitos Não Funcionais (RNF)

* **RNF-01 (Fluidez de Escrita):** Captura e desenho de traços a `< 16ms` (60fps) e `< 8.3ms` (120fps). Nenhuma operação de disco ou inferência ONNX pode bloquear a *main thread* da UI.
* **RNF-02 (Aceleração DirectML):** O backend Rust deve priorizar `DirectML Execution Provider` no Windows para utilizar GPUs integradas (Intel/AMD/Qualcomm/NVIDIA), caindo automaticamente para CPU multithread caso DirectML não esteja disponível.
* **RNF-03 (Latência de Conversão Local):** `< 800ms` por seleção matemática em GPU integrada DirectML e `< 2.0s` em CPU pura.
* **RNF-04 (Leveza e Consumo):** Instalador Windows `.msi` / `.exe` `< 20 MB`; uso de RAM em repouso `< 200 MB` (com descarga automática da sessão ONNX da memória após `5 minutos` sem conversões, recarregando sob demanda).
