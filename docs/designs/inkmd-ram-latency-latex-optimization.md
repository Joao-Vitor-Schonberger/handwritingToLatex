# Otimização de RAM, Velocidade e Confiabilidade do LaTeX no InkMD

*   **Author:** Joao-Vitor-Schonberger
*   **Status:** Draft
*   **Date:** 2026-12-26

--------------------------------------------------------------------------------

## Overview

Este documento especifica a otimização incremental do **InkMD** no Windows para reduzir o uso de memória RAM, diminuir o tempo de conversão de escrita à mão e eliminar falhas sintáticas recorrentes em blocos LaTeX (`$...$` e `$$...$$`). A proposta mantém integralmente a stack atual (`Tauri v2` + `Rust` + `React 19` + `CodeMirror 6` + `KaTeX`), a operação **100% offline** e todas as funcionalidades existentes: abertura de pasta como Vault compatível com Obsidian, escrita à mão no canvas, conversão para `.md` e reconhecimento/usabilidade de LaTeX.

Em vez de reescrever a interface ou o aplicativo inteiro, o plano atua atrás da fronteira `TranscriptionEngine` (`src-tauri/src/inference/mod.rs`) e nos pontos de validação/reparo do frontend (`src/features/canvas/`, `src/features/editor/`). O escopo se divide em três fases: (1) instrumentação de baseline e correções cirúrgicas no pipeline ONNX e na UX de erro; (2) redução de RAM com sessão única, uso de `Windows.UI.Input.Inking.InkRecognizerContainer` para texto simples e limpeza de dependências/caches; e (3) isolamento da inferência matemática em subprocesso worker efêmero com pacote de modelo quantizado (`models/v2/`).

## The Problem

No dispositivo alvo atual (**Samsung 730QFG**, `i5-1335U`, GPU integrada `Intel Iris Xe` com memória compartilhada e **7,7 GB de RAM total**), o InkMD apresenta três problemas principais:

1.  **Erros frequentes na montagem de blocos LaTeX:** Comandos incorretos, barras invertidas trocadas ou ausentes e parênteses/colchetes/chaves desbalanceados. A auditoria do código identificou causas diretas no pipeline:
    *   `onnx_engine.rs:run_enc_dec` aplica `recent_repeat_penalty` em qualquer token (exceto `eos_token_id`) repetido 2+ vezes nos últimos 4 tokens, penalizando delimitadores válidos como `}}`, `{{`, `\\`, `^{2}_{0}`.
    *   Entradas `Int64` não reconhecidas recebem `input_ids_arr` como fallback genérico, podendo corromper `position_ids` ou `cache_position`.
    *   `rasterizer.rs:resize_with_white_pad` faz downscale apenas bilinear 2×2, apagando traços finos (`\`, `/`, `(`, `)`, `[`, `]`, `-`) ao reduzir equações de até `2048px`.
    *   `postprocess.rs:sanitize_latex` apenas remove `}` órfãos e empilha `}` faltantes no final da string, sem validar `\left`/`\right`, `()`, `[]`, `\{`/`\}` ou `\begin`/`\end`.
    *   `InkCanvasPane.tsx` insere o LaTeX e marca os traços como `converted: true` mesmo quando o KaTeX falha, e `livePreview.ts` descarta a mensagem `error` do parser.
2.  **Conversão lenta:** `run_enc_dec` copia `hidden_arr` e todos os tensores `present.*` do KV-cache via `.to_owned()` entre GPU e CPU a cada token gerado (até 512 passos), e `rasterize_strokes` aloca múltiplos buffers RGBA redundantes (`DEFAULT_PADDING_PX = 24` seguido de `crop_to_ink(10)` e `resize_*`).
3.  **Alto consumo de RAM e peso local:** `SessionPool` mantém pipelines de texto e matemática residentes simultaneamente por `IDLE_SESSION_TTL_SECS = 300` (até 4–6 sessões ONNX vivas), e o runtime `onnxruntime.dll`/DirectML e o arena allocator de CPU permanecem dentro de `inkmd.exe`. Em um notebook com 7,7 GB de RAM compartilhada, reter dois modelos ONNX em memória compete diretamente com o sistema operacional e com a GPU integrada.

Uma reescrita completa da stack (WinUI 3, C++/Qt, Flutter ou Electron) não resolve nenhum desses defeitos de inferência, pré-processamento ou decodificação, além de descartar componentes já implementados e validados (`vault/paths.rs`, rejeição de palma, persistência atômica e live preview).

## Goals

*   **Orçamento de RAM:** Manter o consumo total do InkMD (host Rust + WebView2 + inferência) abaixo de **1,0–1,5 GB de RAM** no dispositivo alvo (`7,7 GB` RAM total), retornando ao piso ocioso após o término da conversão (via descarregamento de sessão e subprocesso worker efêmero).
*   **Redução de peso local:** Substituir o modelo ONNX de texto simples por `Windows.UI.Input.Inking.InkRecognizerContainer` (offline, nativo do Windows), eliminando um modelo inteiro do disco e da memória, e versionar o modelo matemático quantizado (INT8) sob `models/v2/`.
*   **Eliminação de defeitos sintáticos evitáveis no LaTeX:** Corrigir `recent_repeat_penalty`, vinculação `Int64`, downscale em `resize_with_white_pad` e cadeia de decodificação do tokenizer; validar toda saída matemática com KaTeX antes de marcar traços como `converted: true`.
*   **Ganho de agilidade e feedback:** Eliminar cópias redundantes no KV-cache e buffers intermediários na rasterização, adicionar telemetria por estágio (`rasterize`, `encoder`, `decoder`, provider ativo, motivo de parada), cancelar conversões em andamento e oferecer fallback de 1 toque para SVG e teclas rápidas de reparo de delimitadores no `TouchToolbar`.
*   **Compatibilidade integral:** Preservar operação 100% offline, abertura de pasta como Vault compatível com Obsidian, isolamento em `.inkmd/strokes/*.ink.json` (codificação bijetiva intacta) e `NoteSidecar` retrocompatível.

## Non-Goals

*   Reescrever a aplicação em outra stack de UI/desktop (WinUI 3/C#, C++/Qt, Flutter ou Electron).
*   Adicionar chamadas a APIs de IA em nuvem (viola a restrição obrigatória 100% offline).
*   Implementar suporte a Linux, macOS ou tablets nesta etapa (foco exclusivo no dispositivo Windows atual).
*   Alterar o formato dos arquivos `.md` do usuário ou quebrar sidecars `.inkmd/strokes/*.ink.json` existentes.
*   Implementar recursos de roadmap futuro: CAS / plotagem de gráficos (v2.0) ou grafo 2D / exportação PDF (v1.1).

## Open Questions

*   **Question 1 (Escolha do modelo matemático quantizado):** Qual checkpoint matemático offline quantizado (INT8/Q4) oferece o melhor equilíbrio entre tamanho em disco, pico de RAM e precisão em equações manuscritas no `i5-1335U` + `Intel Iris Xe` (e qual versão exata de `onnxruntime.dll` é exigida pelo crate `ort = "2.0.0-rc.15"` frente à `1.17` presente em `C:\WINDOWS\system32\onnxruntime.dll`)?
*   **Question 2 (Pacote de idioma do Windows Ink):** Quais idiomas de escrita à mão (`pt-BR`, `en-US`) estão instalados no Windows alvo para uso com `InkRecognizerContainer`, e qual deve ser o comportamento exibido ao usuário caso o pacote de idioma não esteja instalado?
*   **Question 3 (Ambiente local de compilação):** Este dispositivo não possui `node`/`npm`, `rustup`/`cargo` nem Visual Studio C++ Build Tools instalados, e `%LOCALAPPDATA%\InkMD` ainda não existe. O benchmark e a compilação das Fases 1–3 serão feitos neste notebook após instalar a toolchain ou em outra máquina de desenvolvimento?
*   **Question 4 (DirectML vs. CPU em modelo INT8 pequeno):** Após corrigir o KV-cache e quantizar o modelo matemático para INT8, o DirectML na `Intel Iris Xe` (RAM compartilhada) supera a CPU `i5-1335U` em latência e memória, ou rodar em CPU dentro do worker efêmero apresenta menor pico de RAM e menor latência? (Depende da medição da Fase 1.)

## Critical User Journeys (CUJs)

### CUJ 1: Converter equação manuscrita para LaTeX válido com baixo consumo de RAM

*   **Given**: Um Vault está aberto no Samsung 730QFG (7,7 GB RAM), o modelo matemático quantizado está instalado em `models/v2/` e o subprocesso worker está desligado (app em repouso, sem sessões ONNX residentes).
*   **When**: O usuário escreve uma equação com frações, barras, parênteses e colchetes no canvas, seleciona com o laço e toca em `$Inline$` ou `$$Bloco$$`.
*   **Then**: O worker efêmero inicia, carrega apenas o modelo matemático, converte a seleção (sem penalizar delimitadores repetidos nem perder traços finos no downscale), valida o resultado com KaTeX antes de inseri-lo no editor `.md`, marca os traços como `converted: true` apenas se a sintaxe for válida e encerra após o TTL ocioso, devolvendo 100% da RAM de inferência ao Windows.

### CUJ 2: Recuperação rápida quando o reconhecimento LaTeX falha ou demora

*   **Given**: O usuário disparou a conversão de uma equação manuscrita ambígua ou complexa.
*   **When**: O KaTeX detecta erro sintático na saída gerada (ou o tempo de espera excede o conforto do usuário).
*   **Then**: O sistema não marca os traços como convertidos em silêncio; exibe a mensagem real do erro KaTeX com opção de editar usando as teclas rápidas do `TouchToolbar` (`\`, `{`, `}`, `(`, `)`, `[`, `]`, `\left`, `\right`, `^`, `_`), tentar novamente ou cancelar/inserir como `SVG` em 1 toque.

### CUJ 3: Converter texto simples manuscrito sem carregar modelo ONNX

*   **Given**: O usuário está no Windows com pacote de idioma de escrita à mão instalado e sem nenhum modelo matemático carregado na RAM.
*   **When**: O usuário seleciona texto manuscrito com o laço e toca em `Texto`.
*   **Then**: O backend roteia a requisição para o adaptador `Windows.UI.Input.Inking.InkRecognizerContainer` atrás de `TranscriptionEngine`, operando diretamente sobre os vetores de traço (sem rasterização nem inicialização de `onnxruntime.dll`), e insere o texto reconhecido no arquivo `.md`.

### CUJ 4: Diagnóstico mensurável de desempenho e memória

*   **Given**: Um conjunto fixo de traços de referência (`.ink.json` com equações e texto).
*   **When**: O desenvolvedor executa a conversão com telemetria habilitada.
*   **Then**: O sistema reporta tempos separados (`rasterize`, `encoder`, `decoder`, `tokens`, `provider` ativo, fallback de GPU para CPU se ocorreu e motivo de parada do decoder), permitindo comparar RAM privada e latência antes e depois de cada fase.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

A arquitetura preserva a stack `Tauri v2` + `Rust` + `React 19` + `CodeMirror 6` + `KaTeX`, os 19 comandos IPC existentes em `src-tauri/src/commands/mod.rs` e o isolamento `.inkmd/strokes/*.ink.json` em `src-tauri/src/vault/paths.rs`. As mudanças se concentram em quatro frentes atrás da trait `TranscriptionEngine` e na camada de validação/UX do frontend.

### Visão Geral do Fluxo de Dados

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Frontend (WebView2 — React 19 + CodeMirror 6 + KaTeX)                   │
│                                                                         │
│  InkCanvasPane ──► LassoFloatingMenu (Cancelar / Fallback SVG 1 toque)  │
│       │                                                                 │
│       ▼  IPC: transcribe_strokes(ConversionRequest)                     │
│  [Gate pré-inserção KaTeX: render single-pass com displayMode]          │
│       ├── válido ──► insere no editor + marca strokes converted: true   │
│       └── inválido ─► mantém strokes ativos + exibe erro + TouchToolbar │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ Tauri IPC (retrocompatível)
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Host Rust (inkmd.exe — sem onnxruntime.dll residente em repouso)        │
│                                                                         │
│  commands/mod.rs ──► InferenceManager (trait TranscriptionEngine)       │
│                             │                                           │
│           ┌─────────────────┴───────────────────┐                       │
│           │ ConversionKind::Text                │ MathInline / MathBlock│
│           ▼                                     ▼                       │
│  WindowsInkTextEngine                 SubprocessMathEngine              │
│  (Windows.UI.Input.Inking.            (gerencia TTL ocioso 30–60s,      │
│   InkRecognizerContainer)              spawna worker sob demanda,       │
│  - opera direto nos vetores (x,y,t)    kill/exit devolve 100% RAM ao SO)│
│  - 0 MB de modelo extra                         │ stdin/stdout JSON     │
│  - fallback se idioma ausente                   ▼                       │
│                                      ┌────────────────────────────────┐ │
│                                      │ inkmd-ocr-worker.exe (efêmero) │ │
│                                      │ - carrega 1 único modelo math  │ │
│                                      │   quantizado INT8 (models/v2/) │ │
│                                      │ - ort (DirectML ou CPU)        │ │
│                                      │ - rasterizer sem perda de      │ │
│                                      │   traços finos + decoder fix   │ │
│                                      │ - saída: ConversionResponse +  │ │
│                                      │   stage timings / diagnostics  │ │
│                                      └────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

### 1. Fase 1 — Correções Cirúrgicas no Pipeline ONNX, Telemetria e UX LaTeX

#### 1.1 Correção da decodificação e pré-processamento (`src-tauri/src/inference/`)
*   **Remover penalidade de repetição em tokens estruturais (`onnx_engine.rs:run_enc_dec`):** Deixar de aplicar `recent_repeat_penalty` em tokens LaTeX que legitimamente se repetem em janelas de 4 tokens (`{`, `}`, `\`, `(`, `)`, `[`, `]`, `^`, `_`, `&`, `0`–`9`, espaço). Pré-calcular qualquer conjunto de penalidade fora do loop `0..vocab_sz`.
*   **Eliminar fallback genérico de entradas `Int64` (`onnx_engine.rs:run_enc_dec`):** Mapear explicitamente nomes esperados (`input_ids`, `decoder_input_ids`, `position_ids`, `cache_position`, `token_type_ids`). Caso um modelo exija uma entrada `Int64` desconhecida, retornar erro explícito de schema de modelo em vez de injetar `input_ids_arr`.
*   **Reaproveitamento do KV-cache sem cópias por token (`onnx_engine.rs:run_enc_dec`):**
    *   Cachear metadados de entrada/saída (`input_specs`, `present_outputs`) na carga do pipeline (`LoadedEncDecPipeline`) em vez de realocar strings a cada inferência.
    *   Separar tensores de cross-attention (`present.*.encoder.*`, constantes após o primeiro passo) dos tensores de self-attention para não re-copiar/re-enviar o cache do encoder a cada token.
    *   Usar `ort` `IoBinding` (quando suportado pelo provider) ou buffers reutilizáveis para reduzir alocações e viagens GPU↔CPU. Registrar aviso explícito se `supports_kv_cache` estiver desativado (evitando queda silenciosa para $O(T^2)$).
*   **Preservação de traços finos na rasterização (`rasterizer.rs`):**
    *   Alterar `resize_with_white_pad` para usar média de área combinada com `min_luma` (como já ocorre em `resize_stretch` quando o fator de redução excede `1.2x`), impedindo que `\`, `/`, `(`, `)`, `[`, `]` e `-` desapareçam ao reduzir de `2048px` para a resolução do modelo.
    *   Unir a renderização e o recorte: calcular a bounding box útil dos traços antes de alocar o `Pixmap` final e construir um único `Path` por traço (ou por trecho contínuo) em vez de alocar `PathBuilder` por par de pontos (`pts.windows(2)`).
*   **Cadeia completa do tokenizer e normalização (`onnx_engine.rs`):**
    *   Processar todos os estágios do `Sequence` em `tokenizer.json` (`Replace`, `Strip`, `Fuse`, `ByteFallback`, `AddedToken`) ou avaliar adoção da crate `tokenizers` caso não aumente excessivamente o binário.
    *   Garantir que `run_ctc` e `run_enc_dec` respeitem `ImagePreprocessSpec` sem valores hardcoded divergentes quando `preprocessor_config.json` existir.
*   **Validação estrutural de LaTeX (`postprocess.rs:sanitize_latex`):**
    *   Substituir a remoção/inserção cega de `}` no final da string por um validador de pilha puro em Rust que verifica pares `{}`, `()`, `[]`, `\{`/`\}`, `\left`/`\right` e `\begin{env}`/`\end{env}` e retorna avisos estruturados (ex.: delimitador desbalanceado, comando possivelmente malformado).
    *   Manter a saída original intacta quando houver erro estrutural em vez de mascará-lo com `}` ao final.
*   **Telemetria por estágio (`types.rs`, `onnx_engine.rs`):**
    *   Adicionar campo **opcional e aditivo** (`#[serde(default, skip_serializing_if = "Option::is_none")]`) em `ConversionResponse`: `diagnostics?: ConversionDiagnostics`, contendo `providerUsed`, `fallbackReason`, `rasterizeMs`, `encoderMs`, `decoderMs`, `tokenCount` e `stopReason` (`eos` | `max_length` | `repeat_guard`).
    *   Deixar de descartar erros de criação de sessão DirectML e de `attempt == 0`; registrá-los em `fallbackReason` e log estruturado.

#### 1.2 Correção da UX de LaTeX e erro (`src/features/editor/`, `src/features/canvas/`)
*   **Parse único do KaTeX (`latexValidation.ts:renderKatexHtml`):** Eliminar a segunda chamada `katex.renderToString` passando `displayMode` corretamente na única passada e extraindo `{ html, hasError, error }`.
*   **Exibir erro real no Live Preview (`livePreview.ts`):** Propagar a mensagem `error` do KaTeX como `title`/tooltip e indicador visual acessível na fórmula inválida.
*   **Gate pré-inserção no Canvas (`InkCanvasPane.tsx`):** Para `math_inline` e `math_block`, validar a saída com KaTeX antes de marcar os traços como `converted: true`. Se inválida, manter os traços ativos (sem esmaecer para `0.45`) e exibir feedback com ações diretas: **Inserir mesmo assim**, **Usar SVG** ou **Tentar novamente**.
*   **Cancelamento e fallback (`LassoFloatingMenu.tsx`):** Incluir botão **Cancelar** (sinalizando cancelamento lógico no frontend para ignorar o retorno atrasado e liberar a UI) e ação direta **Usar SVG** quando a conversão exceder um limiar curto (ex.: `1,5–2,0 s`).
*   **Teclas de reparo para 2-em-1 (`TouchToolbar.tsx`):** Adicionar grupo compacto com `\`, `{`, `}`, `(`, `)`, `[`, `]`, `\left(`, `\right)`, `^` e `_` para corrigir erros de reconhecimento sem abrir o teclado virtual do Windows.

### 2. Fase 2 — Corte de RAM e Texto Nativo Offline do Windows

*   **Sessão única por vez (`evict-before-load`):** Enquanto a inferência ainda estiver no processo principal (antes da conclusão da Fase 3), descarregar proativamente a pipeline oposta antes de carregar uma nova e reduzir `IDLE_SESSION_TTL_SECS` de `300` para `45–60 s`.
*   **Roteamento híbrido atrás de `TranscriptionEngine`:**
    *   Criar `WindowsInkTextEngine` (sob `#[cfg(windows)]`) usando `Windows.UI.Input.Inking.InkRecognizerContainer` alimentado diretamente por `StrokePoint { x, y, t, pressure }` — sem rasterização e sem carregar `onnxruntime.dll`.
    *   Caso nenhum pacote de escrita à mão compatível esteja instalado no Windows, retornar erro categorizado orientando o usuário a instalar o idioma nas Configurações do Windows ou manter fallback opcional se configurado.
*   **Higiene de dependências e caches:**
    *   Em `src-tauri/Cargo.toml`, trocar `tokio = { version = "1", features = ["full"] }` apenas pelas features efetivamente usadas (`rt-multi-thread`, `macros`, `sync`, `time`, `fs`, `io-util`).
    *   Em `src/app/App.tsx`, aplicar limite LRU (ex.: 50 entradas) em `savedSvgCacheRef` em vez de um `Map` ilimitado.
    *   Consolidar `app_config.json` e `.inkmd/workspace.json` (Rust) como única fonte de verdade em runtime Tauri; restringir `localStorage` ao modo mock/browser.

### 3. Fase 3 — Subprocesso Worker Efêmero e `models/v2/` Quantizado

*   **Isolamento em subprocesso (`SubprocessMathEngine`):**
    *   Extrair a execução ONNX matemática para um binário auxiliar leve (`inkmd-ocr-worker.exe`), comunicado via `stdin`/`stdout` (JSON delimitado por linha, protocolo versionado) usando os mesmos tipos de `src-tauri/src/types.rs`.
    *   Política de vida útil: inicia sob demanda no primeiro pedido `math_inline` / `math_block`, permanece vivo por uma janela curta de inatividade (`30–60 s`) para conversões seguidas rápidas e encerra sozinho ao expirar — garantindo devolução de **100% da RAM de `onnxruntime.dll`/DirectML** ao Windows e isolando crashes de driver GPU do processo `inkmd.exe`.
    *   Permite cancelamento real: se o usuário acionar **Cancelar** no laço durante uma inferência travada, o host pode encerrar o subprocesso imediatamente sem travar o editor nem perder traços pendentes.
*   **Versionamento de modelos (`models/v2/`):**
    *   Manter suporte ao diretório `models/v1/` enquanto `models/v2/` armazena o único modelo matemático quantizado (`INT8`/`Q4`) e sua DLL `onnxruntime.dll` compatível.
    *   Adicionar ponteiro de variante/versão opcional em `AppConfig` (`#[serde(default)]`) para rollback imediato em caso de regressão de precisão.
    *   Opcionalmente, adicionar decodificação restrita por pilha/gramática LaTeX (token masking em `{`, `}`, `\left`, `\right`, `\begin`, `\end` e comandos conhecidos do KaTeX) no loop do worker se a Fase 1 mostrar que erros de comandos alucinados persistem mesmo após corrigir `recent_repeat_penalty` e o downscale.

### Reconciliação de Contratos e Compatibilidade

*   `src-tauri/src/vault/paths.rs`: **zero alteração** na codificação bijetiva `%5F`/`%25`/`__` dos sidecars `.inkmd/strokes/*.ink.json`.
*   `src-tauri/src/types.rs` e `src/shared/types.ts`: todas as adições (`ConversionDiagnostics`, variante de modelo em `AppConfig`) serão opcionais com `#[serde(default, skip_serializing_if = "Option::is_none")]`.
*   `src-tauri/src/commands/mod.rs`: `read_app_config_from` e `read_workspace_state_for_root` deixarão de sobrescrever silenciosamente arquivos JSON corrompidos com `Default::default()` sem gerar backup `.bak` antes de salvar.

### Decisões de Arquitetura com Alternativas Viáveis (Confirmação do Autor)

Antes de seguir para a seção de **Alternatives Considered**, dois pontos têm trade-offs abertos que valem registro explícito:
1. **Protocolo e ciclo de vida do worker efêmero:** `stdin/stdout` JSON com TTL de `30–60 s` (mais simples, menor overhead de manutenção, recarga fria apenas após ociosidade) vs. encerrar após *cada* conversão (menor RAM instantânea, maior latência em sequências rápidas de equações).
2. **Estratégia do tokenizer em Rust:** consertar a cadeia `Sequence` no tokenizer manual existente (zero dependência nova, risco de borda em casos raros) vs. usar a crate `tokenizers` (suporte completo ao formato Hugging Face, leve aumento no tempo de compilação e tamanho do worker).

## Alternatives Considered

### Alternative A: Reescrita total da stack (WinUI 3/C#, C++/Qt ou Flutter)

*   **Pros**: Elimina a dependência do WebView2 e pode reduzir parte do piso ocioso de RAM da interface em alguns cenários nativos.
*   **Cons**: Descarta código já implementado e testado (`vault/paths.rs` com codificação bijetiva de sidecars e proteção contra path traversal, canvas com rejeição de palma, `CodeMirror 6` Live Preview, `KaTeX`, `perfect-freehand`). Não corrige nenhum dos defeitos reais de lentidão e precisão encontrados em `onnx_engine.rs`, `rasterizer.rs` e `postprocess.rs`.
*   **Reason for Rejection**: Rejected by author: custo de migração alto sem resolver o gargalo principal (conversão lenta e blocos LaTeX quebrados). Só será reconsiderada se o benchmark da Fase 1 provar que o WebView2 sozinho, sem modelos carregados, inviabiliza o orçamento de 1,0–1,5 GB.

### Alternative B: Migração para Electron

*   **Pros**: Ecossistema JavaScript amplo e empacotamento familiar para apps web.
*   **Cons**: Embute um runtime Chromium completo, aumentando o tamanho do instalador e o piso de RAM base em cerca de 100–200 MB em comparação ao `Tauri v2` + `WebView2` já presente no Windows.
*   **Reason for Rejection**: Rejected by author: vai diretamente contra a prioridade de diminuir RAM e tamanho do aplicativo.

### Alternative C: Corrigir LaTeX apenas com mais regras regex em `postprocess.rs`

*   **Pros**: Baixo esforço inicial e nenhuma mudança no pipeline de decodificação ou rasterização.
*   **Cons**: Remendar texto depois da decodificação mascara corrupção semântica (como empilhar `}` no final da string) e não corrige `recent_repeat_penalty` bloqueando delimitadores válidos, nem o fallback genérico `Int64`, nem a perda de traços finos no downscale bilinear de `resize_with_white_pad`.
*   **Reason for Rejection**: Rejected by author: aborda o sintoma e não a causa raiz dos comandos, barras, parênteses e colchetes incorretos.

### Alternative D: Usar modelos locais maiores (VLMs / EncDec em FP32) para ganhar precisão

*   **Pros**: Maior capacidade de reconhecer escrita cursiva complexa sem ajustar pré-processamento.
*   **Cons**: Exige centenas de MB a gigabytes adicionais de disco e RAM, competindo com os 7,7 GB de RAM compartilhada da GPU `Intel Iris Xe` no dispositivo alvo.
*   **Reason for Rejection**: Rejected by author: viola a prioridade explícita de reduzir o uso de RAM e manter o aplicativo leve.

### Alternative E: APIs de IA em nuvem (OpenAI / Gemini / Mathpix)

*   **Pros**: Zero uso local de RAM/GPU para inferência e alta precisão em LaTeX manuscrito.
*   **Cons**: Exige internet, chave de API, envio de dados do usuário e possível custo recorrente.
*   **Reason for Rejection**: Rejected by author: operação 100% offline é restrição obrigatória do projeto.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Performance & RAM Budget**: Piso ocioso (sem worker matemático ativo) mantido em `WebView2` + host Rust (~120–250 MB típicos); pico total durante conversão matemática abaixo de **1,0–1,5 GB** no `Samsung 730QFG` (`7,7 GB RAM` compartilhada); retorno à RAM ociosa após término do TTL do worker (`30–60 s`).
*   **Security & Privacy**: Operação 100% offline na inferência (nenhuma chamada externa); preservação integral das defesas de `vault/paths.rs` (traversal, symlinks, nomes reservados do Windows) e sanitização SVG em `livePreview.ts`.
*   **Rollout & Rollback**: Novos campos de schema (`ConversionDiagnostics`, versão de modelo em `AppConfig`) são aditivos com `#[serde(default, skip_serializing_if = "Option::is_none")]`; modelos quantizados vivem em `models/v2/` mantendo `models/v1/` intacto para rollback; arquivos JSON corrompidos geram backup `.bak` antes de eventual reset.

--------------------------------------------------------------------------------

### Future Improvements

*   **Reconhecimento vetorial online para LaTeX:** Avaliar um reconhecedor compacto treinado em dados de tinta online (InkML / MathWriting) que consuma diretamente `StrokePoint { x, y, pressure, t }`, eliminando completamente a rasterização em pixels e alocações de imagem.
*   **Decodificação restrita por gramática/AST (constrained decoding):** Aplicar máscara de pilha de delimitadores e lista de comandos suportados pelo KaTeX dentro do loop de decodificação caso erros estruturais persistam após as correções da Fase 1.
*   **Indicador global de saúde LaTeX na nota:** Exibir contagem de fórmulas inválidas na barra de status de `MarkdownLiveEditor.tsx` com atalho para saltar até o próximo bloco quebrado.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Todas as alterações abaixo são organizadas em uma lista unificada, executáveis em três fases sequenciais (Fase 1: correções + telemetria + UX; Fase 2: corte de RAM + texto nativo Windows; Fase 3: subprocesso worker efêmero + `models/v2/`).

### Target Files to Create/Modify

#### Backend Rust & Contratos IPC (`src-tauri/`)

1.  `src-tauri/Cargo.toml` (**Modify**)
    *   **Type / Scope**: Build Configuration / Rust Dependencies
    *   **Proposed Changes**: Substituir `tokio = { version = "1", features = ["full"] }` apenas pelas features usadas (`rt-multi-thread`, `macros`, `sync`, `time`, `fs`, `io-util`). Declarar o target binário `[[bin]] name = "inkmd-ocr-worker"` (Fase 3) e, sob `[target.'cfg(windows)'.dependencies]`, a dependência WinRT necessária para `Windows.UI.Input.Inking.InkRecognizerContainer` (Fase 2). Manter `ort` com `load-dynamic` e sem empacotar arquivos `.onnx`.

2.  `src-tauri/src/types.rs` (**Modify**)
    *   **Type / Scope**: Shared Wire Schema (Rust)
    *   **Proposed Changes**: Adicionar struct opcional `ConversionDiagnostics` (`provider_used`, `fallback_reason`, `rasterize_ms`, `encoder_ms`, `decoder_ms`, `token_count`, `stop_reason`) e incluí-la em `ConversionResponse` com `#[serde(default, skip_serializing_if = "Option::is_none")]`. Adicionar campo opcional `model_version` (`"v1"` | `"v2"`) em `AppConfig` para rollback controlado. Preservar todos os campos e nomes de serialização existentes.

3.  `src-tauri/src/inference/onnx_engine.rs` (**Modify**)
    *   **Type / Scope**: Rust Inference Pipeline (ONNX Runtime)
    *   **Proposed Changes**:
        *   *(Fase 1)* Remover penalidade `recent_repeat_penalty` sobre tokens estruturais de LaTeX (`{`, `}`, `\`, `(`, `)`, `[`, `]`, `^`, `_`, `&`, dígitos e espaço) e mover o cálculo de janela para fora do loop `0..vocab_sz`.
        *   *(Fase 1)* Substituir o fallback genérico `Int64` por mapeamento explícito de `input_ids`, `decoder_input_ids`, `position_ids`, `cache_position` e `token_type_ids`; retornar erro claro para entradas `Int64` não reconhecidas.
        *   *(Fase 1)* Cachear `input_specs` e `present_outputs` em `LoadedEncDecPipeline`, separar cache estático de cross-attention (`present.*.encoder.*`) do cache de self-attention e reutilizar buffers/`IoBinding` onde suportado para reduzir cópias `.to_owned()` GPU↔CPU. Registrar aviso quando `supports_kv_cache` estiver desativado.
        *   *(Fase 1)* Corrigir `Tokenizer::decode` para processar todos os estágios do `Sequence` em `tokenizer.json` (`Replace`, `Strip`, `Fuse`, `ByteFallback`, `AddedToken`) e respeitar `ImagePreprocessSpec` em `run_ctc` e `run_enc_dec`.
        *   *(Fase 1)* Preencher `ConversionDiagnostics` e registrar erros de criação DirectML e fallback em `attempt == 0` em vez de silenciá-los.
        *   *(Fase 2)* Em `transcribe_text` e `transcribe_math`, executar `evict` proativo da pipeline oposta *antes* de carregar a nova (`evict-before-load`) e reduzir `IDLE_SESSION_TTL_SECS` de `300` para `45`.

4.  `src-tauri/src/inference/rasterizer.rs` (**Modify**)
    *   **Type / Scope**: Rust Stroke Rasterization
    *   **Proposed Changes**:
        *   *(Fase 1)* Atualizar `resize_with_white_pad` para aplicar downscale por média de área + `0.35 * min_luma` quando o fator de redução for `> 1.2x`, preservando traços finos (`\`, `/`, `(`, `)`, `[`, `]`, `-`).
        *   *(Fase 1)* Eliminar o ciclo duplo de padding/recorte (`DEFAULT_PADDING_PX = 24` -> `crop_to_ink(10)` -> `resize_*`) calculando a bounding box final antes da alocação do `Pixmap` e construindo um único `Path` por traço contínuo em vez de `PathBuilder` por segmento (`pts.windows(2)`).

5.  `src-tauri/src/inference/postprocess.rs` (**Modify**)
    *   **Type / Scope**: Rust LaTeX Post-Processing & Validation
    *   **Proposed Changes**: Substituir a remoção de `}` órfãos e o preenchimento automático de `}` no final da string por um validador de pilha puro em Rust cobrindo `{}`, `()`, `[]`, `\{`/`\}`, `\left`/`\right` e `\begin{env}`/`\end{env}`. Emitir avisos estruturados em `FormattedOutput.warnings` sem mascarar erros estruturais alterando o final da expressão. Ajustar `has_multiline_env` para não tratar `\\` em linha única como bloco multilinha indevido.

6.  `src-tauri/src/inference/windows_ink.rs` (**Create**)
    *   **Type / Scope**: Windows Native Offline Text OCR (`#[cfg(windows)]`)
    *   **Proposed Changes**: Implementar `WindowsInkTextEngine` implementando `TranscriptionEngine` usando `Windows.UI.Input.Inking.InkRecognizerContainer`, convertendo `StrokePoint { x, y, pressure, t }` diretamente em traços WinRT (sem rasterização e sem carregar `onnxruntime.dll`). Retornar erro categorizado caso nenhum pacote de escrita à mão esteja instalado no Windows. Fornecer stub compatível sob `#[cfg(not(windows))]`.

7.  `src-tauri/src/inference/subprocess_engine.rs` (**Create**)
    *   **Type / Scope**: Ephemeral Worker Host Adapter (Fase 3)
    *   **Proposed Changes**: Implementar `SubprocessMathEngine` implementando `TranscriptionEngine`. Gerencia o ciclo de vida de `inkmd-ocr-worker.exe` via `stdin`/`stdout` (JSON delimitado por linha, protocolo `v1`): inicia sob demanda, mantém janela ociosa curta (`30–60 s`), encerra ao expirar para devolver 100% da RAM ao Windows e expõe `cancel_active()` para encerrar o processo filho imediatamente se o usuário cancelar no laço.

8.  `src-tauri/src/bin/inkmd_ocr_worker.rs` (**Create**)
    *   **Type / Scope**: Ephemeral Worker Binary (Fase 3)
    *   **Proposed Changes**: Binário CLI mínimo que inicializa `OnnxOfflineEngine` apenas com o diretório do modelo matemático (`models/v2/` ou `models/v1/` conforme argumento), lê requisições JSON por linha em `stdin`, escreve `ConversionResponse` (com `ConversionDiagnostics`) em `stdout` e encerra em EOF ou após timeout ocioso.

9.  `src-tauri/src/inference/mod.rs` (**Modify**)
    *   **Type / Scope**: Rust Inference Facade
    *   **Proposed Changes**: Exportar `windows_ink` e `subprocess_engine`. Atualizar `build_engine` e `InferenceManager::transcribe` para rotear `ConversionKind::Text` para `WindowsInkTextEngine` (quando disponível) e `MathInline`/`MathBlock` para `SubprocessMathEngine` (Fase 3) ou `OnnxOfflineEngine` em sessão única (Fases 1–2). Expor `cancel_active_conversion()` no `InferenceManager`.

10. `src-tauri/src/models/mod.rs` (**Modify**)
    *   **Type / Scope**: Rust Model Bundle Manager
    *   **Proposed Changes**: Suportar seleção de diretório versionado (`models_dir_for(version: &str)` para `v1` e `v2`) sem sobrescrever `v1` durante testes ou importação de pacotes quantizados (`INT8`/`Q4`). Preservar `invalidate_sessions()` e a verificação SHA-256 / Zip Slip.

11. `src-tauri/src/commands/mod.rs` (**Modify**)
    *   **Type / Scope**: Tauri IPC Handlers & Config Persistence
    *   **Proposed Changes**: Atualizar `read_app_config_from` e `read_workspace_state_for_root` para criar backup `<file>.bak` quando um JSON existente falhar ao deserializar em vez de sobrescrevê-lo silenciosamente com `Default::default()`. Conectar o roteamento de `AppConfig.model_version` em `AppState` e registrar comando opcional `cancel_transcription` se usado para kill imediato do worker na Fase 3.

12. `src-tauri/src/lib.rs` (**Modify**)
    *   **Type / Scope**: Tauri App Bootstrap
    *   **Proposed Changes**: Registrar `cancel_transcription` em `tauri::generate_handler!` caso adicionado na Fase 3.

#### Frontend (`src/`)

13. `src/shared/types.ts` (**Modify**)
    *   **Type / Scope**: Shared TypeScript IPC Types
    *   **Proposed Changes**: Espelhar os campos opcionais `ConversionDiagnostics` em `ConversionResponse` e `modelVersion?: "v1" | "v2"` em `AppConfig`.

14. `src/shared/ipc.ts` (**Modify**)
    *   **Type / Scope**: Tauri IPC Client
    *   **Proposed Changes**: Em runtime Tauri (`isTauriRuntime() === true`), deixar de espelhar `app_config` e `workspace_state` em `window.localStorage` (manter `localStorage` somente no fallback mock/browser). Adicionar wrapper opcional `cancelTranscription()` para a Fase 3.

15. `src/app/App.tsx` (**Modify**)
    *   **Type / Scope**: Root App Shell
    *   **Proposed Changes**: Aplicar limite LRU (50 entradas) em `savedSvgCacheRef`. Repassar diagnóstico/erro real de KaTeX para o fluxo de conversão e feedback em tela sem marcar traços inválidos como convertidos.

16. `src/features/editor/latexValidation.ts` (**Modify**)
    *   **Type / Scope**: KaTeX Validation Utility
    *   **Proposed Changes**: Refatorar `renderKatexHtml(latex, displayMode)` para executar `katex.renderToString` **uma única vez**, capturando erro de sintaxe sem perder `displayMode` e retornando `{ html, hasError, error }`.

17. `src/features/editor/extensions/livePreview.ts` (**Modify**)
    *   **Type / Scope**: CodeMirror 6 Live Preview Extension
    *   **Proposed Changes**: Em `MathWidget.toDOM`, usar a mensagem `error` retornada por `renderKatexHtml` em `title` e `aria-label` da fórmula inválida, substituindo o rótulo genérico.

18. `src/features/editor/TouchToolbar.tsx` (**Modify**)
    *   **Type / Scope**: Touch Formatting Toolbar
    *   **Proposed Changes**: Adicionar botões de reparo rápido para `\`, `{`, `}`, `(`, `)`, `[`, `]`, `\left(`, `\right)`, `^` e `_` e padronizar rótulos/tooltips de botões (evitando mistura de inglês e português onde aplicável).

19. `src/features/canvas/InkCanvasPane.tsx` (**Modify**)
    *   **Type / Scope**: Canvas Pane Orchestration
    *   **Proposed Changes**: Validar saídas `math_inline`/`math_block` com KaTeX *antes* de inserir no editor e marcar os traços como `converted: true`. Se houver erro sintático, manter os traços ativos (não esmaecidos) e oferecer ações: **Inserir mesmo assim**, **Usar SVG** e **Tentar novamente**. Tratar cancelamento solicitado pelo usuário e notificar caso uma troca de nota aborte uma conversão em andamento.

20. `src/features/canvas/LassoFloatingMenu.tsx` (**Modify**)
    *   **Type / Scope**: Floating Lasso Conversion Menu
    *   **Proposed Changes**: Durante `isConverting`, exibir estágio/tempo decorrido, botão **Cancelar** e atalho direto **Usar SVG** (exibido após limiar de `1,5–2,0 s` ou continuamente durante espera). Exibir mensagens de erro categorizadas (idioma Windows Ink ausente, modelo ausente, erro sintático LaTeX, erro de runtime).

#### Documentação (`README.md`)

21. `src-tauri/src/inference/README.md`, `src-tauri/src/models/README.md`, `src/features/canvas/README.md`, `src/features/editor/README.md` (**Modify**)
    *   **Type / Scope**: Package EGM Contracts
    *   **Proposed Changes**: Atualizar as interfaces, invariantes e efeitos colaterais documentados após a conclusão de cada fase (incluindo `WindowsInkTextEngine`, `SubprocessMathEngine`, `ConversionDiagnostics`, gate pré-inserção KaTeX e novas teclas do `TouchToolbar`).

### Verification Plan

*   **Compilation/Build**:
    *   `npm run typecheck` e `npm run build`
    *   `cargo check --manifest-path src-tauri/Cargo.toml` e `cargo build --release --manifest-path src-tauri/Cargo.toml` (incluindo `inkmd-ocr-worker.exe` na Fase 3)
*   **Unit Tests**:
    *   `npm test` (Vitest): cobrir parse único de `latexValidation.ts` (incluindo `displayMode`), tooltip de erro em `livePreview.ts`, novas teclas de `TouchToolbar.tsx`, cancelamento/fallback SVG em `LassoFloatingMenu.tsx` e gate pré-inserção em `InkCanvasPane.tsx`.
    *   `cargo test --manifest-path src-tauri/Cargo.toml`: cobrir isenção de tokens estruturais em `recent_repeat_penalty`, rejeição de entradas `Int64` desconhecidas, preservação de traços finos em `resize_with_white_pad`, validador de pilha de delimitadores em `postprocess.rs`, cadeia `Sequence` do tokenizer, backup `.bak` em JSON corrompido em `commands/mod.rs` e protocolo `stdin`/`stdout` + encerramento ocioso de `SubprocessMathEngine`.
*   **Regression & Compatibility**:
    *   Garantir que toda a suíte existente em `src-tauri/src/vault/paths.rs` (codificação bijetiva `%5F`/`%25`/`__`, traversal, symlinks) continue passando sem alterações.
*   **Benchmark no Dispositivo Alvo (Samsung 730QFG, 7,7 GB RAM, i5-1335U, Intel Iris Xe)**:
    *   Medir **working set privado (MB)** em 4 pontos: (1) app ocioso sem worker; (2) após conversão de texto via `WindowsInkTextEngine`; (3) pico durante conversão matemática (`models/v2/` INT8, testando `DirectML` vs. `CPU`); (4) 60s após término (confirmar retorno ao piso ocioso abaixo de 1,0–1,5 GB).
    *   Medir **latência por estágio** (`rasterize_ms`, `encoder_ms`, `decoder_ms`, `token_count`, `stop_reason`) e taxa de blocos LaTeX aceitos pelo KaTeX sem erro sobre um corpus fixo de equações manuscritas `.ink.json` (incluindo frações, barras, parênteses, colchetes e `\begin`/`\end`).

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
