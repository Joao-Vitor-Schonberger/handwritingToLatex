pub mod onnx_engine;
pub mod postprocess;
pub mod rasterizer;
pub mod subprocess_engine;
pub mod windows_ink;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use crate::types::{
    ConversionKind, ConversionRequest, ConversionResponse, ExecutionProviderKind, Stroke,
};

use self::onnx_engine::OnnxOfflineEngine;

#[derive(Debug, thiserror::Error)]
pub enum InferenceError {
    #[error("Nenhum traço de caneta válido selecionado para conversão")]
    EmptySelection,
    #[error("Conversão SVG deve usar o comando save_svg_asset")]
    UnsupportedConversionKind,
    #[error("Modelos ONNX não instalados em '{models_dir}'")]
    ModelsNotInstalled { models_dir: String },
    #[error("Falha na rasterização offscreen: {0}")]
    Rasterization(String),
    #[error("Falha ao inicializar runtime ONNX: {0}")]
    RuntimeLoad(String),
    #[error("Erro na execução ONNX: {0}")]
    Ort(String),
    #[error("Erro no tokenizer/vocabulário: {0}")]
    Tokenizer(String),
    #[error("Pacote de escrita à mão do Windows ausente ou desabilitado: {0}")]
    LanguagePackMissing(String),
    #[error("Conversão cancelada pelo usuário")]
    Cancelled,
    #[error("Erro de I/O durante inferência: {0}")]
    Io(#[from] std::io::Error),
}

/// Extensible transcription engine contract (v1.0 ONNX offline + v2.0 VLM-ready).
pub trait TranscriptionEngine: Send + Sync {
    fn provider_name(&self) -> &'static str;

    fn execution_provider(&self) -> ExecutionProviderKind {
        match self.provider_name() {
            "DirectML" => ExecutionProviderKind::DirectML,
            "CPU" => ExecutionProviderKind::Cpu,
            _ => ExecutionProviderKind::Uninitialized,
        }
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError>;
    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError>;

    fn invalidate_sessions(&self) {}
    fn cancel_active(&self) {}
    fn spawn_idle_reaper(&self) {}
}

#[derive(Debug, Default)]
pub struct MockDeterministicEngine;

impl MockDeterministicEngine {
    pub fn is_enabled_from_env() -> bool {
        std::env::var("INKMD_MOCK_OCR")
            .is_ok_and(|v| matches!(v.trim(), "1" | "true" | "TRUE"))
    }
}

impl TranscriptionEngine for MockDeterministicEngine {
    fn provider_name(&self) -> &'static str {
        "CPU"
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let lines = rasterizer::rasterize_text_lines(strokes)?;
        let pen_count = rasterizer::filter_pen_strokes(strokes).len();
        if lines.len() <= 1 {
            Ok(format!("Texto manuscrito ({pen_count} traços)"))
        } else {
            Ok(lines
                .iter()
                .enumerate()
                .map(|(i, _)| format!("Linha manuscrita {}", i + 1))
                .collect::<Vec<_>>()
                .join("\n"))
        }
    }

    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let _img = rasterizer::rasterize_strokes(strokes)?;
        let pen_count = rasterizer::filter_pen_strokes(strokes).len();
        let latex = match pen_count {
            1 => "x^2 + y^2 = r^2",
            2 => r"\frac{a}{b}",
            _ => r"\int_0^1 x^2 \, dx",
        };
        Ok(latex.to_string())
    }
}

/// Routes plain text to native offline Windows Ink (Portuguese pt-BR) on Windows,
/// and math (`MathInline` / `MathBlock`) to `OnnxOfflineEngine` (`TexTeller INT8`).
pub struct HybridWindowsEngine {
    text_engine: windows_ink::WindowsInkTextEngine,
    math_engine: OnnxOfflineEngine,
}

impl HybridWindowsEngine {
    pub fn new(models_dir: PathBuf) -> Self {
        Self {
            text_engine: windows_ink::WindowsInkTextEngine::new(Some("pt-BR".to_string())),
            math_engine: OnnxOfflineEngine::new(models_dir),
        }
    }
}

impl TranscriptionEngine for HybridWindowsEngine {
    fn provider_name(&self) -> &'static str {
        self.math_engine.provider_name()
    }

    fn execution_provider(&self) -> ExecutionProviderKind {
        self.math_engine.execution_provider()
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        self.text_engine.transcribe_text(strokes)
    }

    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        self.math_engine.transcribe_math(strokes)
    }

    fn invalidate_sessions(&self) {
        self.math_engine.invalidate_sessions();
    }

    fn cancel_active(&self) {
        self.math_engine.cancel_active();
    }

    fn spawn_idle_reaper(&self) {
        self.math_engine.spawn_idle_reaper();
    }
}

pub fn build_engine(models_dir: PathBuf) -> (Arc<dyn TranscriptionEngine>, bool) {
    if MockDeterministicEngine::is_enabled_from_env() {
        (Arc::new(MockDeterministicEngine), true)
    } else if cfg!(windows) {
        (Arc::new(HybridWindowsEngine::new(models_dir)), false)
    } else {
        (Arc::new(OnnxOfflineEngine::new(models_dir)), false)
    }
}

#[derive(Clone)]
pub struct InferenceManager {
    engine: Arc<dyn TranscriptionEngine>,
    is_mock: bool,
}

impl InferenceManager {
    pub fn new(models_dir: PathBuf) -> Self {
        let (engine, is_mock) = build_engine(models_dir);
        Self { engine, is_mock }
    }

    pub fn with_engine(engine: Arc<dyn TranscriptionEngine>) -> Self {
        Self {
            engine,
            is_mock: false,
        }
    }

    pub fn is_mock(&self) -> bool {
        self.is_mock
    }

    pub fn execution_provider(&self) -> ExecutionProviderKind {
        self.engine.execution_provider()
    }

    pub fn invalidate_sessions(&self) {
        self.engine.invalidate_sessions();
    }

    pub fn cancel_active_conversion(&self) {
        self.engine.cancel_active();
    }

    pub fn spawn_idle_reaper(&self) {
        self.engine.spawn_idle_reaper();
    }

    pub fn transcribe(&self, request: &ConversionRequest) -> Result<ConversionResponse, InferenceError> {
        let started = Instant::now();

        let raw_model_output = match request.kind {
            ConversionKind::Svg => return Err(InferenceError::UnsupportedConversionKind),
            ConversionKind::Text => self.engine.transcribe_text(&request.strokes)?,
            ConversionKind::MathInline | ConversionKind::MathBlock => {
                self.engine.transcribe_math(&request.strokes)?
            }
        };

        let formatted = postprocess::format_conversion_output(request.kind, &raw_model_output)?;

        Ok(ConversionResponse {
            kind: request.kind,
            raw_output: formatted.raw_output,
            formatted_markdown: formatted.formatted_markdown,
            warnings: formatted.warnings,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    }

    pub async fn transcribe_async(
        &self,
        request: ConversionRequest,
    ) -> Result<ConversionResponse, InferenceError> {
        let manager = self.clone();
        tokio::task::spawn_blocking(move || manager.transcribe(&request))
            .await
            .map_err(|e| InferenceError::Ort(format!("Task de inferência cancelada: {e}")))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{PenColorRole, StrokePoint, StrokeTool};
    use std::sync::Mutex;
    use tempfile::TempDir;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn pen_stroke(id: &str, x0: f64, y0: f64, x1: f64, y1: f64) -> Stroke {
        Stroke {
            id: id.to_string(),
            tool: StrokeTool::Pen,
            color_role: PenColorRole::Neutral,
            base_width: 2.5,
            points: vec![
                StrokePoint {
                    x: x0,
                    y: y0,
                    pressure: 0.5,
                    t: 0.0,
                },
                StrokePoint {
                    x: x1,
                    y: y1,
                    pressure: 0.7,
                    t: 10.0,
                },
            ],
            bbox: [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)],
            converted: false,
        }
    }

    #[test]
    fn build_engine_respects_inkmd_mock_ocr_env_var() {
        let _guard = ENV_LOCK.lock().unwrap();
        let dir = TempDir::new().unwrap();
        let prev = std::env::var_os("INKMD_MOCK_OCR");

        std::env::set_var("INKMD_MOCK_OCR", "1");
        let mgr = InferenceManager::new(dir.path().to_path_buf());
        assert!(mgr.is_mock());
        assert_eq!(mgr.execution_provider(), ExecutionProviderKind::Cpu);

        std::env::remove_var("INKMD_MOCK_OCR");
        let real_mgr = InferenceManager::new(dir.path().to_path_buf());
        assert!(!real_mgr.is_mock());
        assert_eq!(
            real_mgr.execution_provider(),
            ExecutionProviderKind::Uninitialized
        );

        match prev {
            Some(v) => std::env::set_var("INKMD_MOCK_OCR", v),
            None => std::env::remove_var("INKMD_MOCK_OCR"),
        }
    }

    #[test]
    fn mock_engine_transcribes_text_math_and_rejects_svg_and_highlighter() {
        let mgr = InferenceManager::with_engine(Arc::new(MockDeterministicEngine));

        let text_req = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::Text,
            strokes: vec![
                pen_stroke("l1", 10.0, 10.0, 60.0, 40.0),
                pen_stroke("l2", 10.0, 120.0, 60.0, 150.0),
            ],
        };
        let text_resp = mgr.transcribe(&text_req).unwrap();
        assert_eq!(
            text_resp.formatted_markdown,
            "Linha manuscrita 1\nLinha manuscrita 2"
        );

        let math_inline_req = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::MathInline,
            strokes: vec![pen_stroke("m1", 10.0, 10.0, 60.0, 40.0)],
        };
        let inline_resp = mgr.transcribe(&math_inline_req).unwrap();
        assert_eq!(inline_resp.raw_output, "x^2 + y^2 = r^2");
        assert_eq!(inline_resp.formatted_markdown, "$x^2 + y^2 = r^2$");

        let math_block_req = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::MathBlock,
            strokes: vec![
                pen_stroke("m1", 10.0, 10.0, 60.0, 40.0),
                pen_stroke("m2", 70.0, 10.0, 100.0, 40.0),
                pen_stroke("m3", 110.0, 10.0, 140.0, 40.0),
            ],
        };
        let block_resp = mgr.transcribe(&math_block_req).unwrap();
        assert_eq!(
            block_resp.formatted_markdown,
            "$$\n\\int_0^1 x^2 \\, dx\n$$"
        );

        let svg_req = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::Svg,
            strokes: vec![pen_stroke("s1", 10.0, 10.0, 60.0, 40.0)],
        };
        assert!(matches!(
            mgr.transcribe(&svg_req).unwrap_err(),
            InferenceError::UnsupportedConversionKind
        ));

        let hl_only = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::Text,
            strokes: vec![Stroke {
                tool: StrokeTool::Highlighter,
                ..pen_stroke("hl", 10.0, 10.0, 60.0, 20.0)
            }],
        };
        assert!(matches!(
            mgr.transcribe(&hl_only).unwrap_err(),
            InferenceError::EmptySelection
        ));
    }

    #[tokio::test]
    async fn transcribe_async_runs_on_blocking_pool() {
        let mgr = InferenceManager::with_engine(Arc::new(MockDeterministicEngine));
        let req = ConversionRequest {
            note_rel_path: "Nota.md".to_string(),
            kind: ConversionKind::MathInline,
            strokes: vec![
                pen_stroke("s1", 10.0, 10.0, 50.0, 30.0),
                pen_stroke("s2", 60.0, 10.0, 90.0, 30.0),
            ],
        };
        let resp = mgr.transcribe_async(req).await.unwrap();
        assert_eq!(resp.formatted_markdown, r"$\frac{a}{b}$");
    }
}
