# EPIC-04 — Motor ONNX Offline, DirectML & Gerenciador de Modelos

**Onda:** 2 (Paralelizável com EPIC-02, EPIC-03 e EPIC-05)  
**Escopo Exclusivo de Escrita:** `src-tauri/src/inference/`, `src-tauri/src/models/`, `src/features/model-setup/`  
**Referências Obrigatórias:** [03-ONNX-OFFLINE-PIPELINE.md](../docs/03-ONNX-OFFLINE-PIPELINE.md), [02-ARCHITECTURE-AND-CONTRACTS.md](../docs/02-ARCHITECTURE-AND-CONTRACTS.md)

<objective>
Construir o pipeline de inferência 100% local em Rust utilizando `ONNX Runtime` (`ort`) acelerado por `DirectML` no Windows (com fallback CPU), rasterização limpa offscreen a partir dos vetores `Stroke[]`, pós-processamento LaTeX, descarga automática de memória ociosa e o assistente de download/importação única dos modelos no primeiro uso.
</objective>

---

## Checklist de Tasks

- [x] **T4.1 — Rasterizador Offscreen Vetor → Bitmap (`inference/rasterizer.rs`):**
  - Usando `tiny-skia` ou `image`/`imageproc`, renderizar `strokes: &[Stroke]` selecionados (ignorando `tool == "highlighter"`) em fundo branco puro `#FFFFFF` e tinta `#000000`, independente do tema ou zoom da UI.
  - Normalizar escala vertical e adicionar padding de `24px` ao redor do *bounding box*.
  - Implementar segmentador de linhas por projeção de histograma vertical Y para quando `ConversionKind == "text"` contiver múltiplas linhas escritas à mão.

- [x] **T4.2 — Trait `TranscriptionEngine` & Motor Mock para Testes (`inference/mod.rs`):**
  - Definir `trait TranscriptionEngine` limpa preparando extensibilidade futura para a v2.0.
  - Implementar `MockDeterministicEngine` (ativado quando `INKMD_MOCK_OCR=1` ou em testes unitários) para permitir testes E2E determinísticos sem exigir download de centenas de MB em CI.

- [x] **T4.3 — Sessões `ort` com `DirectML` e Pool Lazy (`inference/onnx_engine.rs`):**
  - Configurar crate `ort` tentando registrar `DirectMLExecutionProvider` primeiro no Windows e caindo de forma transparente para `CPUExecutionProvider` (reportando qual provider ficou ativo em `ModelBundleStatus.executionProvider`).
  - Implementar pipeline de inferência para `math_ocr` (Vision Encoder-Decoder ONNX → tokens → string LaTeX) e `text_ocr` (linha(s) rasterizadas → tokens CTC/Decoder → texto UTF-8).
  - Implementar *idle reaper*: liberar sessões da RAM/VRAM após `5 minutos` de inatividade e recarregá-las automaticamente sob demanda.

- [x] **T4.4 — Sanitizador e Formatador de Saída LaTeX (`inference/postprocess.rs`):**
  - Limpar wrappers externos duplicados (`$$`, `\[`, `\]`), corrigir desbalanceamento trivial de chaves `{}` no final da expressão e envolver em `$raw$` (`math_inline`) ou `$$\nraw\n$$` (`math_block`), populando `warnings` se alguma chave precisou ser auto-balanceada.

- [x] **T4.5 — Gerenciador de Modelos & Importação Offline (`src-tauri/src/models/`):**
  - Armazenar modelos em `%LOCALAPPDATA%\InkMD\models\v1\`.
  - Implementar `get_model_status()`, `download_models()` (streaming HTTP com `reqwest`, eventos de progresso `model-download-progress` e validação de hash `SHA-256`) e `import_offline_model_pack(zip_path)` para instalação via arquivo `.zip` local sem internet.

- [x] **T4.6 — UI de Setup e Status de Modelos (`src/features/model-setup/`):**
  - Criar modal/tela amigável e *touch-friendly* exibida quando `status.ready === false` (com botão "Baixar Modelos Offline (~X MB)", barra de progresso em tempo real, botão "Importar pacote .zip local" e opção "Continuar apenas com Canvas + SVG por enquanto").
  - Exibir indicador discreto na barra superior mostrando provider ativo (`DirectML` / `CPU` / `Offline Ready`).

---

<acceptance_criteria>
1. `cargo test` valida o rasterizador offscreen (gerando imagem preta no branco válida a partir de coordenadas), o sanitizador LaTeX e o `MockDeterministicEngine`.
2. O gerenciador verifica hashes `SHA-256` antes de marcar um modelo como instalado e nunca corrompe o diretório caso o download seja interrompido no meio.
3. Em máquinas Windows com GPU integrada Intel/AMD/NVIDIA, `DirectML` inicializa sem exigir instalação externa de CUDA/Python.
</acceptance_criteria>
