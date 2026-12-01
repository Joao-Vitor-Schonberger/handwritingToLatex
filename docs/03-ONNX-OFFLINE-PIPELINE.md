# 03 — Pipeline ONNX 100% Offline e Gerenciamento de Modelos

Este documento detalha a implementação do **EPIC-04** (`src-tauri/src/inference/` e `src-tauri/src/models/`).

---

## 1. Decisão Arquitetural: Rasterização Offscreen a partir dos Vetores

> [!TIP]
> **Nunca tire print/screenshot do Canvas HTML da interface para enviar ao OCR!**
> Se o usuário estiver no Modo Escuro, com zoom em `60%`, fundo pontilhado ou usando caneta colorida, um screenshot degradará drasticamente a acurácia do modelo ONNX.

Em vez disso, o comando `transcribe_strokes` recebe os vetores `Stroke[]` selecionados pelo laço e **rasteriza uma imagem limpa em memória no Rust** (usando `tiny-skia` ou `imageproc`):
1. Filtra traços `tool == "highlighter"` (marca-texto não deve borrar caracteres no OCR; usa-se apenas `tool == "pen"`).
2. Calcula o *bounding box* global dos traços selecionados.
3. Normaliza escala para altura ideal de linha (~48–64px por linha de escrita) e adiciona margem branca uniforme (`padding = 24px`).
4. Desenha fundo branco puro (`#FFFFFF`) e traços pretos (`#000000`) com antialiasing suave e modulação moderada de pressão (`0.7 * width` a `1.25 * width`).
5. Entrega o tensor `ndarray` normalizado para a sessão `ort` (`ONNX Runtime`).

---

## 2. Configuração do `ONNX Runtime` (`ort`) com `DirectML` no Windows

No `src-tauri/Cargo.toml`:
* Utilizar crate `ort` com feature `directml` habilitada para Windows (`target_os = "windows"`).
* Ordem de tentativa de inicialização da `Session`:
  1. `DirectMLExecutionProvider` (usa GPU integrada Intel Iris/UHD, AMD Radeon, Qualcomm Adreno ou GPU dedicada NVIDIA sem precisar de CUDA Toolkit instalado).
  2. Fallback automático: `CPUExecutionProvider` com `intra_threads = num_cpus::get().min(4)`.
* **Economia de RAM/Bateria em 2-em-1:** Manter as sessões `ort::Session` encapsuladas em `Arc<Mutex<LazySessionPool>>` com timestamp de último uso. Uma *background task* leve em Tokio verifica a cada 60s: se `elapsed > 300s` (5 minutos sem conversão), faz `drop` das sessões liberando RAM/VRAM, recarregando de forma transparente na próxima seleção.

---

## 3. Abstração Extensível (`trait TranscriptionEngine`)

Para preparar o terreno da **v2.0** (onde entrará suporte opcional a VLMs guiados por arquivo `.md` de instruções), toda inferência deve implementar a seguinte trait em `src-tauri/src/inference/mod.rs`:

```rust
pub trait TranscriptionEngine: Send + Sync {
    fn provider_name(&self) -> &'static str;
    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError>;
    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError>;
}
```

Na **v1.0**, implementamos:
* `OnnxOfflineEngine` — Implementação de produção usando modelos ONNX locais.
* `MockDeterministicEngine` — Ativável via variável de ambiente `INKMD_MOCK_OCR=1` durante testes automatizados de integração/CI antes do download dos pesos reais.

---

## 4. Seleção de Modelos ONNX para a v1.0

Os modelos são armazenados fora do repositório em `%LOCALAPPDATA%\InkMD\models\v1\`:

### 4.1 Motor Matemático (`math_ocr` — HMER → LaTeX)
* **Arquitetura Alvo:** Modelo Encoder-Decoder Vision-to-LaTeX exportado em ONNX (`encoder_model.onnx` + `decoder_model_merged.onnx` + `tokenizer.json`), padrão família **Texify / UniMERNet-tiny / TrOCR-Math / RapidLatexOCR** (pesos quantizados `FP16`/`INT8` totalizando ~120 MB a 250 MB).
* **Pós-processamento LaTeX obrigatório em Rust:**
  * Remover delimitadores externos redundantes caso o modelo retorne `\[ ... \]` ou `$$ ... $$`.
  * Normalizar espaços excessivos e balancear chaves `{` / `}` órfãs simples no final da string.
  * Formatar conforme `ConversionKind`:
    * `math_inline` → `$<latex>$`
    * `math_block` → `$$\n<latex>\n$$`

### 4.2 Motor de Texto Manuscrito (`text_ocr` — Escrita Manual → UTF-8)
* **Estratégia Primária (ONNX Multi-linha):** Segmentação horizontal de linhas (projeção de histograma Y nos próprios vetores `Stroke[]` — muito mais exata em escrita digital do que segmentar pixels!) seguida de reconhecimento linha a linha via **PP-OCRv4 Rec (Latin/Portuguese ONNX)** ou **TrOCR-handwritten ONNX** (~40 MB a 150 MB).
* **Acelerador / Fallback Nativo Opcional no Windows:** Caso desejado pelo agente do `EPIC-04`, no Windows 10/11 o crate oficial `windows` permite consultar `Windows.UI.Input.Inking.InkRecognizerContainer` / `Windows.Media.Ocr` como fallback secundário caso o modelo ONNX de texto não esteja baixado. Contudo, o pipeline ONNX autossuficiente deve ser o caminho padrão garantido.

---

## 5. Manifesto de Download e Integridade (`models_manifest.json`)

O módulo `src-tauri/src/models/` deve ler um manifesto de URLs + hashes SHA-256 configurável:
1. Ao chamar `download_models()`, faz download via `reqwest` com *stream* assíncrono e suporte a retomada simples (arquivos `.part`).
2. Emite eventos `model-download-progress` a cada `100ms` para atualizar a barra de progresso no Frontend (`EPIC-04` / `model-setup`).
3. Calcula o hash `SHA-256` ao fim do download antes de mover `.part` para `.onnx`.
4. Também suporta `import_offline_model_pack(zip_path)` extraindo um arquivo `.zip` local diretamente para `%LOCALAPPDATA%\InkMD\models\v1\`, garantindo instalação até em ambientes totalmente isolados da internet (*air-gapped*).
