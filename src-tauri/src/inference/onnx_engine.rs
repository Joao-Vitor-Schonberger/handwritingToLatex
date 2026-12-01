use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ndarray::{Array1, Array2, Array4, ArrayD, IxDyn};
use ort::environment::Environment;
use ort::ep;
use ort::session::builder::GraphOptimizationLevel;
use ort::session::{Session, SessionInputValue};
use ort::value::{Tensor, TensorElementType, TensorRef, ValueType};
use serde_json::Value as JsonValue;

use crate::types::{ExecutionProviderKind, Stroke};

use super::rasterizer::{self, RasterizedImage};
use super::{InferenceError, TranscriptionEngine};

const IDLE_REAPER_TICK_SECS: u64 = 60;
const IDLE_SESSION_TTL_SECS: u64 = 300;

const PROVIDER_UNINITIALIZED: u8 = 0;
const PROVIDER_DIRECTML: u8 = 1;
const PROVIDER_CPU: u8 = 2;

static ORT_ENV: OnceLock<Environment> = OnceLock::new();
static ORT_INIT_MU: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecoderKind {
    ByteLevel,
    Metaspace,
    WordPiece,
    Generic,
}

fn detect_decoder_kind(decoder_val: Option<&JsonValue>) -> DecoderKind {
    let Some(val) = decoder_val else {
        return DecoderKind::Generic;
    };
    let dtype = val.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match dtype {
        "ByteLevel" => DecoderKind::ByteLevel,
        "Metaspace" => DecoderKind::Metaspace,
        "WordPiece" => DecoderKind::WordPiece,
        "Sequence" => {
            if let Some(decoders) = val.get("decoders").and_then(|v| v.as_array()) {
                for item in decoders {
                    let kind = detect_decoder_kind(Some(item));
                    if kind != DecoderKind::Generic {
                        return kind;
                    }
                }
            }
            DecoderKind::Generic
        }
        _ => DecoderKind::Generic,
    }
}

#[derive(Debug, Clone)]
pub struct Tokenizer {
    id_to_token: HashMap<i64, String>,
    special_ids: HashSet<i64>,
    decoder: DecoderKind,
    pub bos_token_id: i64,
    pub eos_token_id: i64,
    pub pad_token_id: i64,
    pub max_length: usize,
    byte_decoder: HashMap<char, u8>,
}

impl Tokenizer {
    pub fn from_dir(model_dir: &Path) -> Result<Self, InferenceError> {
        let tok_path = model_dir.join("tokenizer.json");
        let tok_raw = std::fs::read_to_string(&tok_path).map_err(|e| {
            InferenceError::Tokenizer(format!("Falha ao ler '{}': {e}", tok_path.display()))
        })?;
        let gen_raw = std::fs::read_to_string(model_dir.join("generation_config.json")).ok();
        let cfg_raw = std::fs::read_to_string(model_dir.join("config.json")).ok();

        Self::from_json_strs(&tok_raw, gen_raw.as_deref(), cfg_raw.as_deref())
    }

    pub fn from_json_strs(
        tokenizer_json: &str,
        generation_config_json: Option<&str>,
        config_json: Option<&str>,
    ) -> Result<Self, InferenceError> {
        let root: JsonValue = serde_json::from_str(tokenizer_json)
            .map_err(|e| InferenceError::Tokenizer(format!("tokenizer.json inválido: {e}")))?;

        let mut id_to_token: HashMap<i64, String> = HashMap::new();
        let mut token_to_id: HashMap<String, i64> = HashMap::new();
        let mut special_ids: HashSet<i64> = HashSet::new();

        if let Some(vocab) = root.pointer("/model/vocab") {
            match vocab {
                JsonValue::Object(map) => {
                    for (tok, val) in map {
                        if let Some(id) = val.as_i64() {
                            id_to_token.insert(id, tok.clone());
                            token_to_id.insert(tok.clone(), id);
                        }
                    }
                }
                JsonValue::Array(arr) => {
                    for (idx, item) in arr.iter().enumerate() {
                        let id = idx as i64;
                        if let Some(tok) = item.as_str() {
                            id_to_token.insert(id, tok.to_string());
                            token_to_id.insert(tok.to_string(), id);
                        } else if let Some(pair) = item.as_array() {
                            if let Some(tok) = pair.first().and_then(|v| v.as_str()) {
                                id_to_token.insert(id, tok.to_string());
                                token_to_id.insert(tok.to_string(), id);
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if let Some(added) = root.get("added_tokens").and_then(|v| v.as_array()) {
            for entry in added {
                if let (Some(id), Some(content)) = (
                    entry.get("id").and_then(|v| v.as_i64()),
                    entry.get("content").and_then(|v| v.as_str()),
                ) {
                    id_to_token.insert(id, content.to_string());
                    token_to_id.insert(content.to_string(), id);
                    if entry
                        .get("special")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                    {
                        special_ids.insert(id);
                    }
                }
            }
        }

        if id_to_token.is_empty() {
            return Err(InferenceError::Tokenizer(
                "Vocabulário vazio em tokenizer.json".to_string(),
            ));
        }

        let decoder = detect_decoder_kind(root.get("decoder"));

        let gen_val: Option<JsonValue> = generation_config_json
            .and_then(|s| serde_json::from_str(s).ok());
        let cfg_val: Option<JsonValue> = config_json.and_then(|s| serde_json::from_str(s).ok());

        let lookup_cfg_i64 = |keys: &[&str]| -> Option<i64> {
            for k in keys {
                if let Some(v) = gen_val.as_ref().and_then(|g| g.get(*k)).and_then(|v| v.as_i64()) {
                    return Some(v);
                }
                if let Some(v) = cfg_val.as_ref().and_then(|c| c.get(*k)).and_then(|v| v.as_i64()) {
                    return Some(v);
                }
                if let Some(v) = cfg_val
                    .as_ref()
                    .and_then(|c| c.get("decoder"))
                    .and_then(|d| d.get(*k))
                    .and_then(|v| v.as_i64())
                {
                    return Some(v);
                }
            }
            None
        };

        let lookup_tok_id = |names: &[&str]| -> Option<i64> {
            for name in names {
                if let Some(&id) = token_to_id.get(*name) {
                    return Some(id);
                }
            }
            None
        };

        let bos_token_id = lookup_cfg_i64(&["decoder_start_token_id", "bos_token_id"])
            .or_else(|| lookup_tok_id(&["<s>", "<bos>", "[CLS]", "<|startoftext|>"]))
            .unwrap_or(0);
        let eos_token_id = lookup_cfg_i64(&["eos_token_id"])
            .or_else(|| lookup_tok_id(&["</s>", "<eos>", "[SEP]", "<|endoftext|>"]))
            .unwrap_or(2);
        let pad_token_id = lookup_cfg_i64(&["pad_token_id"])
            .or_else(|| lookup_tok_id(&["<pad>", "[PAD]"]))
            .unwrap_or(1);
        let max_length = lookup_cfg_i64(&["max_length", "max_new_tokens"])
            .unwrap_or(256)
            .clamp(16, 1024) as usize;

        special_ids.insert(bos_token_id);
        special_ids.insert(eos_token_id);
        special_ids.insert(pad_token_id);

        Ok(Self {
            id_to_token,
            special_ids,
            decoder,
            bos_token_id,
            eos_token_id,
            pad_token_id,
            max_length,
            byte_decoder: build_gpt2_byte_decoder(),
        })
    }

    pub fn decode(&self, ids: &[i64], skip_special_tokens: bool) -> String {
        let mut pieces: Vec<&str> = Vec::new();
        for &id in ids {
            if skip_special_tokens && self.special_ids.contains(&id) {
                continue;
            }
            if let Some(tok) = self.id_to_token.get(&id) {
                pieces.push(tok.as_str());
            }
        }

        match self.decoder {
            DecoderKind::ByteLevel => {
                let joined: String = pieces.concat();
                let mut bytes: Vec<u8> = Vec::with_capacity(joined.len());
                for ch in joined.chars() {
                    if let Some(&b) = self.byte_decoder.get(&ch) {
                        bytes.push(b);
                    } else {
                        let mut buf = [0u8; 4];
                        bytes.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    }
                }
                String::from_utf8_lossy(&bytes).trim().to_string()
            }
            DecoderKind::Metaspace => pieces
                .concat()
                .replace('\u{2581}', " ")
                .trim()
                .to_string(),
            DecoderKind::WordPiece => {
                let mut out = String::new();
                for tok in pieces {
                    if let Some(sub) = tok.strip_prefix("##") {
                        out.push_str(sub);
                    } else {
                        if !out.is_empty() {
                            out.push(' ');
                        }
                        out.push_str(tok);
                    }
                }
                out.trim().to_string()
            }
            DecoderKind::Generic => {
                let joined: String = pieces.concat();
                joined
                    .replace('\u{0120}', " ")
                    .replace('\u{2581}', " ")
                    .trim()
                    .to_string()
            }
        }
    }
}

fn build_gpt2_byte_decoder() -> HashMap<char, u8> {
    let mut bs: Vec<u8> = (b'!'..=b'~')
        .chain(0xA1u8..=0xACu8)
        .chain(0xAEu8..=0xFFu8)
        .collect();
    let mut cs: Vec<u32> = bs.iter().map(|&b| b as u32).collect();
    let mut n = 0u32;
    for b in 0u8..=255u8 {
        if !bs.contains(&b) {
            bs.push(b);
            cs.push(256 + n);
            n += 1;
        }
    }
    let mut map = HashMap::with_capacity(256);
    for (b, c) in bs.into_iter().zip(cs.into_iter()) {
        if let Some(ch) = char::from_u32(c) {
            map.insert(ch, b);
        }
    }
    map
}

#[derive(Debug, Clone)]
pub struct CtcDictionary {
    tokens: Vec<String>, // index 0 = CTC blank
}

impl CtcDictionary {
    pub fn from_file(path: &Path) -> Result<Self, InferenceError> {
        let content = std::fs::read_to_string(path).map_err(|e| {
            InferenceError::Tokenizer(format!("Falha ao ler dicionário '{}': {e}", path.display()))
        })?;
        Ok(Self::from_str(&content))
    }

    pub fn from_str(content: &str) -> Self {
        let mut tokens = vec![String::new()]; // 0 => blank
        for line in content.lines() {
            let clean = line.trim_end_matches('\r');
            tokens.push(clean.to_string());
        }
        if !tokens.iter().any(|t| t == " ") {
            tokens.push(" ".to_string());
        }
        Self { tokens }
    }

    /// Greedy CTC decode over `[1, T, C]` or `[T, C]` logits.
    pub fn decode_logits(&self, logits: ndarray::ArrayViewD<'_, f32>) -> Result<String, InferenceError> {
        let shape = logits.shape();
        let (steps, classes, batch_first) = match shape.len() {
            2 => (shape[0], shape[1], false),
            3 => (shape[1], shape[2], true),
            _ => {
                return Err(InferenceError::Ort(format!(
                    "Formato de logits CTC inesperado: {:?}",
                    shape
                )))
            }
        };

        let mut out = String::new();
        let mut prev_idx: usize = 0;

        for t in 0..steps {
            let mut best_idx = 0usize;
            let mut best_val = f32::NEG_INFINITY;
            for c in 0..classes {
                let v = if batch_first {
                    logits[[0, t, c]]
                } else {
                    logits[[t, c]]
                };
                if v > best_val {
                    best_val = v;
                    best_idx = c;
                }
            }

            if best_idx != 0 && best_idx != prev_idx {
                if let Some(tok) = self.tokens.get(best_idx) {
                    out.push_str(tok);
                }
            }
            prev_idx = best_idx;
        }

        Ok(out.trim().to_string())
    }
}

struct EncDecArtifacts {
    encoder_path: PathBuf,
    decoder_path: PathBuf,
}

enum TextArtifacts {
    EncDec(EncDecArtifacts),
    Ctc {
        model_path: PathBuf,
        dict_path: PathBuf,
    },
}

struct LoadedEncDecPipeline {
    encoder: Session,
    decoder: Session,
    tokenizer: Tokenizer,
}

enum LoadedTextPipeline {
    EncDec(LoadedEncDecPipeline),
    Ctc {
        session: Session,
        dict: CtcDictionary,
    },
}

struct SessionPool<M, T> {
    last_used: Option<Instant>,
    math: Option<M>,
    text: Option<T>,
}

type LazySessionPool = SessionPool<LoadedEncDecPipeline, LoadedTextPipeline>;

impl<M, T> SessionPool<M, T> {
    fn new() -> Self {
        Self {
            last_used: None,
            math: None,
            text: None,
        }
    }

    fn touch(&mut self) {
        self.last_used = Some(Instant::now());
    }

    fn invalidate(&mut self) {
        self.math = None;
        self.text = None;
        self.last_used = None;
    }

    fn evict_if_idle(&mut self, max_idle: Duration) -> bool {
        if (self.math.is_some() || self.text.is_some())
            && self
                .last_used
                .is_some_and(|ts| ts.elapsed() > max_idle)
        {
            self.math = None;
            self.text = None;
            return true;
        }
        false
    }
}

pub struct OnnxOfflineEngine {
    models_dir: PathBuf,
    pool: Arc<Mutex<LazySessionPool>>,
    provider_state: Arc<AtomicU8>,
    reaper_started: AtomicBool,
}

impl OnnxOfflineEngine {
    pub fn new(models_dir: PathBuf) -> Self {
        Self {
            models_dir,
            pool: Arc::new(Mutex::new(LazySessionPool::new())),
            provider_state: Arc::new(AtomicU8::new(PROVIDER_UNINITIALIZED)),
            reaper_started: AtomicBool::new(false),
        }
    }

    pub fn models_dir(&self) -> &Path {
        &self.models_dir
    }

    fn resolve_ort_dylib(&self) -> PathBuf {
        if let Ok(explicit) = std::env::var("ORT_DYLIB_PATH") {
            let trimmed = explicit.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }

        let lib_name = if cfg!(target_os = "windows") {
            "onnxruntime.dll"
        } else if cfg!(target_os = "macos") {
            "libonnxruntime.dylib"
        } else {
            "libonnxruntime.so"
        };

        let in_models = self.models_dir.join(lib_name);
        if in_models.is_file() {
            return in_models;
        }

        if let Some(parent) = self.models_dir.parent() {
            let in_parent = parent.join(lib_name);
            if in_parent.is_file() {
                return in_parent;
            }
        }

        if let Ok(exe) = std::env::current_exe() {
            if let Some(exe_dir) = exe.parent() {
                let beside_exe = exe_dir.join(lib_name);
                if beside_exe.is_file() {
                    return beside_exe;
                }
            }
        }

        PathBuf::from(lib_name)
    }

    fn ensure_environment(&self) -> Result<&'static Environment, InferenceError> {
        if let Some(env) = ORT_ENV.get() {
            return Ok(env);
        }

        let _guard = ORT_INIT_MU
            .lock()
            .map_err(|_| InferenceError::RuntimeLoad("Lock de inicialização ORT envenenado".to_string()))?;

        if let Some(env) = ORT_ENV.get() {
            return Ok(env);
        }

        let dll_path = self.resolve_ort_dylib();
        let builder = ort::init_from(&dll_path).map_err(|e| {
            InferenceError::RuntimeLoad(format!(
                "Não foi possível carregar ONNX Runtime ('{}'): {e}",
                dll_path.display()
            ))
        })?;

        let env = builder
            .with_name("inkmd")
            .with_telemetry(false)
            .build()
            .map_err(|e| InferenceError::RuntimeLoad(format!("Falha ao construir Environment ORT: {e}")))?;

        let _ = ORT_ENV.set(env);
        Ok(ORT_ENV.get().expect("ORT_ENV initialized"))
    }

    fn create_session(&self, env: &Environment, model_path: &Path) -> Result<Session, InferenceError> {
        #[cfg(target_os = "windows")]
        {
            let dml_attempt = (|| -> Result<Session, String> {
                let mut builder = Session::builder(env)
                    .map_err(|e| e.to_string())?
                    .with_optimization_level(GraphOptimizationLevel::Level3)
                    .map_err(|e| e.to_string())?
                    .with_execution_providers([ep::DirectML::default().build().error_on_failure()])
                    .map_err(|e| e.to_string())?;
                builder.commit_from_file(model_path).map_err(|e| e.to_string())
            })();

            if let Ok(session) = dml_attempt {
                let _ = self.provider_state.compare_exchange(
                    PROVIDER_UNINITIALIZED,
                    PROVIDER_DIRECTML,
                    Ordering::SeqCst,
                    Ordering::Relaxed,
                );
                return Ok(session);
            }
        }

        let threads = num_cpus::get().clamp(1, 4);
        let mut cpu_builder = Session::builder(env)
            .map_err(|e| InferenceError::Ort(e.to_string()))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| InferenceError::Ort(e.to_string()))?
            .with_intra_threads(threads)
            .map_err(|e| InferenceError::Ort(e.to_string()))?
            .with_execution_providers([ep::CPU::default().with_arena_allocator(true).build()])
            .map_err(|e| InferenceError::Ort(e.to_string()))?;

        let cpu_session = cpu_builder.commit_from_file(model_path).map_err(|e| {
            InferenceError::Ort(format!(
                "Falha ao criar sessão CPU para '{}': {e}",
                model_path.display()
            ))
        })?;

        self.provider_state.store(PROVIDER_CPU, Ordering::SeqCst);
        Ok(cpu_session)
    }

    fn detect_math_artifacts(&self) -> Result<(PathBuf, EncDecArtifacts), InferenceError> {
        let dir = self.models_dir.join("math_ocr");
        let encoder_path = ["encoder_model.onnx", "encoder.onnx"]
            .iter()
            .map(|f| dir.join(f))
            .find(|p| p.is_file());
        let decoder_path = [
            "decoder_model_merged.onnx",
            "decoder_model.onnx",
            "decoder.onnx",
        ]
        .iter()
        .map(|f| dir.join(f))
        .find(|p| p.is_file());
        let tokenizer_path = dir.join("tokenizer.json");

        match (encoder_path, decoder_path, tokenizer_path.is_file()) {
            (Some(enc), Some(dec), true) => Ok((
                dir,
                EncDecArtifacts {
                    encoder_path: enc,
                    decoder_path: dec,
                },
            )),
            _ => Err(InferenceError::ModelsNotInstalled {
                models_dir: self.models_dir.display().to_string(),
            }),
        }
    }

    fn detect_text_artifacts(&self) -> Result<(PathBuf, TextArtifacts), InferenceError> {
        let dir = self.models_dir.join("text_ocr");
        let encoder_path = ["encoder_model.onnx", "encoder.onnx"]
            .iter()
            .map(|f| dir.join(f))
            .find(|p| p.is_file());
        let decoder_path = [
            "decoder_model_merged.onnx",
            "decoder_model.onnx",
            "decoder.onnx",
        ]
        .iter()
        .map(|f| dir.join(f))
        .find(|p| p.is_file());
        let tokenizer_path = dir.join("tokenizer.json");

        if let (Some(enc), Some(dec), true) = (encoder_path, decoder_path, tokenizer_path.is_file()) {
            return Ok((
                dir,
                TextArtifacts::EncDec(EncDecArtifacts {
                    encoder_path: enc,
                    decoder_path: dec,
                }),
            ));
        }

        let ctc_model = ["model.onnx", "rec.onnx", "text_rec.onnx"]
            .iter()
            .map(|f| dir.join(f))
            .find(|p| p.is_file());
        let ctc_dict = ["ppocr_keys_v1.txt", "dict.txt", "vocab.txt"]
            .iter()
            .map(|f| dir.join(f))
            .find(|p| p.is_file());

        if let (Some(model_path), Some(dict_path)) = (ctc_model, ctc_dict) {
            return Ok((dir, TextArtifacts::Ctc { model_path, dict_path }));
        }

        Err(InferenceError::ModelsNotInstalled {
            models_dir: self.models_dir.display().to_string(),
        })
    }

    fn load_enc_dec_pipeline(
        &self,
        env: &Environment,
        dir: &Path,
        artifacts: &EncDecArtifacts,
    ) -> Result<LoadedEncDecPipeline, InferenceError> {
        let tokenizer = Tokenizer::from_dir(dir)?;
        let encoder = self.create_session(env, &artifacts.encoder_path)?;
        let decoder = self.create_session(env, &artifacts.decoder_path)?;
        Ok(LoadedEncDecPipeline {
            encoder,
            decoder,
            tokenizer,
        })
    }

    fn run_enc_dec(
        pipeline: &mut LoadedEncDecPipeline,
        img: &RasterizedImage,
    ) -> Result<String, InferenceError> {
        let input_meta = pipeline
            .encoder
            .inputs()
            .first()
            .ok_or_else(|| InferenceError::Ort("Encoder ONNX sem entradas".to_string()))?;
        let enc_input_name = input_meta.name().to_string();

        let (channels, target_h, target_w) = match input_meta.dtype() {
            ValueType::Tensor { shape, .. } if shape.len() == 4 => {
                let c = if shape[1] == 1 { 1usize } else { 3usize };
                let h = if shape[2] > 0 { Some(shape[2] as u32) } else { None };
                let w = if shape[3] > 0 { Some(shape[3] as u32) } else { None };
                (c, h, w)
            }
            _ => (3usize, None, None),
        };

        let prepared = match (target_w, target_h) {
            (Some(w), Some(h)) => img.resize_with_white_pad(w, h),
            _ => img.clone(),
        };

        let pixel_tensor: Array4<f32> = if channels == 1 {
            prepared.to_luma_nchw_tensor()
        } else {
            prepared.to_rgb_nchw_tensor([0.5, 0.5, 0.5], [0.5, 0.5, 0.5])
        };

        let enc_val = TensorRef::from_array_view(pixel_tensor.view())
            .map_err(|e| InferenceError::Ort(e.to_string()))?;
        let enc_inputs: Vec<(Cow<'static, str>, SessionInputValue<'_>)> =
            vec![(Cow::Owned(enc_input_name), enc_val.into())];
        let enc_outputs = pipeline
            .encoder
            .run(enc_inputs)
            .map_err(|e| InferenceError::Ort(format!("Erro no encoder ONNX: {e}")))?;

        let hidden_val = enc_outputs
            .get("last_hidden_state")
            .or_else(|| enc_outputs.get("encoder_hidden_states"))
            .or_else(|| (enc_outputs.len() > 0).then(|| &enc_outputs[0]))
            .ok_or_else(|| InferenceError::Ort("Encoder ONNX sem saídas".to_string()))?;
        let hidden_arr: ArrayD<f32> = hidden_val
            .try_extract_array::<f32>()
            .map_err(|e| InferenceError::Ort(e.to_string()))?
            .to_owned();
        drop(enc_outputs);

        let enc_seq_len = hidden_arr.shape().get(1).copied().unwrap_or(1);
        let enc_mask = Array2::<i64>::ones((1, enc_seq_len));

        let mut token_ids: Vec<i64> = vec![pipeline.tokenizer.bos_token_id];
        let max_len = pipeline.tokenizer.max_length;

        let decoder_input_specs: Vec<(String, Option<TensorElementType>, Vec<i64>)> = pipeline
            .decoder
            .inputs()
            .iter()
            .map(|outlet| {
                let (ty, dims) = match outlet.dtype() {
                    ValueType::Tensor { ty, shape, .. } => (Some(*ty), shape.to_vec()),
                    _ => (None, Vec::new()),
                };
                (outlet.name().to_string(), ty, dims)
            })
            .collect();

        for _step in 0..max_len {
            let seq_len = token_ids.len();
            let input_ids_arr = Array2::from_shape_vec((1, seq_len), token_ids.clone())
                .map_err(|e| InferenceError::Ort(e.to_string()))?;
            let dec_mask = Array2::<i64>::ones((1, seq_len));
            let use_cache_arr = Array1::from_vec(vec![false]);

            let mut inputs: Vec<(Cow<'static, str>, SessionInputValue<'_>)> =
                Vec::with_capacity(decoder_input_specs.len());

            for (name, ty, dims) in &decoder_input_specs {
                let lower = name.to_ascii_lowercase();
                if lower.contains("encoder_hidden") {
                    let t = TensorRef::from_array_view(hidden_arr.view())
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                } else if lower.contains("encoder_attention_mask") {
                    let t = TensorRef::from_array_view(enc_mask.view())
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                } else if lower.contains("attention_mask") {
                    let t = TensorRef::from_array_view(dec_mask.view())
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                } else if lower == "use_cache_branch" {
                    let t = TensorRef::from_array_view(use_cache_arr.view())
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                } else if lower.contains("past_key_values") {
                    let shape_usize: Vec<usize> = dims
                        .iter()
                        .enumerate()
                        .map(|(i, &d)| {
                            if d > 0 {
                                d as usize
                            } else if i == 0 {
                                1
                            } else if i == 2 {
                                0
                            } else {
                                1
                            }
                        })
                        .collect();
                    let zeros = ArrayD::<f32>::zeros(IxDyn(&shape_usize));
                    let t = Tensor::from_array(zeros)
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                } else if lower.contains("input_ids") || *ty == Some(TensorElementType::Int64) {
                    let t = TensorRef::from_array_view(input_ids_arr.view())
                        .map_err(|e| InferenceError::Ort(e.to_string()))?;
                    inputs.push((Cow::Owned(name.clone()), t.into()));
                }
            }

            let dec_outputs = pipeline
                .decoder
                .run(inputs)
                .map_err(|e| InferenceError::Ort(format!("Erro no decoder ONNX: {e}")))?;

            let logits_val = dec_outputs
                .get("logits")
                .or_else(|| (dec_outputs.len() > 0).then(|| &dec_outputs[0]))
                .ok_or_else(|| InferenceError::Ort("Decoder ONNX sem logits".to_string()))?;
            let logits = logits_val
                .try_extract_array::<f32>()
                .map_err(|e| InferenceError::Ort(e.to_string()))?;

            let shape = logits.shape();
            let next_id: i64 = match shape.len() {
                3 => {
                    let last_t = shape[1].saturating_sub(1);
                    let vocab_sz = shape[2];
                    let mut best = 0usize;
                    let mut best_v = f32::NEG_INFINITY;
                    for v in 0..vocab_sz {
                        let score = logits[[0, last_t, v]];
                        if score > best_v {
                            best_v = score;
                            best = v;
                        }
                    }
                    best as i64
                }
                2 => {
                    let vocab_sz = shape[1];
                    let mut best = 0usize;
                    let mut best_v = f32::NEG_INFINITY;
                    for v in 0..vocab_sz {
                        let score = logits[[0, v]];
                        if score > best_v {
                            best_v = score;
                            best = v;
                        }
                    }
                    best as i64
                }
                _ => {
                    return Err(InferenceError::Ort(format!(
                        "Formato de logits inesperado no decoder: {:?}",
                        shape
                    )))
                }
            };

            if next_id == pipeline.tokenizer.eos_token_id {
                break;
            }
            token_ids.push(next_id);
        }

        Ok(pipeline.tokenizer.decode(&token_ids, true))
    }

    fn run_ctc(
        session: &mut Session,
        dict: &CtcDictionary,
        img: &RasterizedImage,
    ) -> Result<String, InferenceError> {
        let input_meta = session
            .inputs()
            .first()
            .ok_or_else(|| InferenceError::Ort("Sessão CTC sem entradas".to_string()))?;
        let input_name = input_meta.name().to_string();

        let (channels, target_h, target_w) = match input_meta.dtype() {
            ValueType::Tensor { shape, .. } if shape.len() == 4 => {
                let c = if shape[1] == 1 { 1usize } else { 3usize };
                let h = if shape[2] > 0 { Some(shape[2] as u32) } else { Some(48) };
                let w = if shape[3] > 0 { Some(shape[3] as u32) } else { None };
                (c, h, w)
            }
            _ => (3usize, Some(48), None),
        };

        let prepared = match (target_w, target_h) {
            (Some(w), Some(h)) => img.resize_with_white_pad(w, h),
            (None, Some(h)) => {
                let ratio = h as f32 / img.height.max(1) as f32;
                let w = ((img.width as f32 * ratio).ceil() as u32).clamp(32, 1024);
                img.resize_with_white_pad(w, h)
            }
            _ => img.clone(),
        };

        let tensor = if channels == 1 {
            prepared.to_luma_nchw_tensor()
        } else {
            prepared.to_rgb_nchw_tensor([0.5, 0.5, 0.5], [0.5, 0.5, 0.5])
        };

        let input_val = TensorRef::from_array_view(tensor.view())
            .map_err(|e| InferenceError::Ort(e.to_string()))?;
        let inputs: Vec<(Cow<'static, str>, SessionInputValue<'_>)> =
            vec![(Cow::Owned(input_name), input_val.into())];
        let outputs = session
            .run(inputs)
            .map_err(|e| InferenceError::Ort(format!("Erro na inferência CTC: {e}")))?;
        let logits_val = (outputs.len() > 0)
            .then(|| &outputs[0])
            .ok_or_else(|| InferenceError::Ort("Sessão CTC sem saídas".to_string()))?;
        let logits = logits_val
            .try_extract_array::<f32>()
            .map_err(|e| InferenceError::Ort(e.to_string()))?;

        dict.decode_logits(logits)
    }
}

impl TranscriptionEngine for OnnxOfflineEngine {
    fn provider_name(&self) -> &'static str {
        match self.provider_state.load(Ordering::Relaxed) {
            PROVIDER_DIRECTML => "DirectML",
            PROVIDER_CPU => "CPU",
            _ => "Uninitialized",
        }
    }

    fn execution_provider(&self) -> ExecutionProviderKind {
        match self.provider_state.load(Ordering::Relaxed) {
            PROVIDER_DIRECTML => ExecutionProviderKind::DirectML,
            PROVIDER_CPU => ExecutionProviderKind::Cpu,
            _ => ExecutionProviderKind::Uninitialized,
        }
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let line_images = rasterizer::rasterize_text_lines(strokes)?;
        let (dir, artifacts) = self.detect_text_artifacts()?;
        let env = self.ensure_environment()?;

        let mut pool = self
            .pool
            .lock()
            .map_err(|_| InferenceError::Ort("Lock do pool ONNX envenenado".to_string()))?;

        if pool.text.is_none() {
            let loaded = match &artifacts {
                TextArtifacts::EncDec(ed) => {
                    LoadedTextPipeline::EncDec(self.load_enc_dec_pipeline(env, &dir, ed)?)
                }
                TextArtifacts::Ctc {
                    model_path,
                    dict_path,
                } => {
                    let dict = CtcDictionary::from_file(dict_path)?;
                    let session = self.create_session(env, model_path)?;
                    LoadedTextPipeline::Ctc { session, dict }
                }
            };
            pool.text = Some(loaded);
        }

        pool.touch();
        let pipeline = pool.text.as_mut().expect("text pipeline initialized");

        let mut lines = Vec::with_capacity(line_images.len());
        for img in &line_images {
            let text = match pipeline {
                LoadedTextPipeline::EncDec(ed) => Self::run_enc_dec(ed, img)?,
                LoadedTextPipeline::Ctc { session, dict } => Self::run_ctc(session, dict, img)?,
            };
            if !text.is_empty() {
                lines.push(text);
            }
        }
        pool.touch();

        Ok(lines.join("\n"))
    }

    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let img = rasterizer::rasterize_strokes(strokes)?;
        let (dir, artifacts) = self.detect_math_artifacts()?;
        let env = self.ensure_environment()?;

        let mut pool = self
            .pool
            .lock()
            .map_err(|_| InferenceError::Ort("Lock do pool ONNX envenenado".to_string()))?;

        if pool.math.is_none() {
            let loaded = self.load_enc_dec_pipeline(env, &dir, &artifacts)?;
            pool.math = Some(loaded);
        }

        pool.touch();
        let pipeline = pool.math.as_mut().expect("math pipeline initialized");
        let out = Self::run_enc_dec(pipeline, &img)?;
        pool.touch();

        Ok(out)
    }

    fn invalidate_sessions(&self) {
        if let Ok(mut pool) = self.pool.lock() {
            pool.invalidate();
        }
    }

    fn spawn_idle_reaper(&self) {
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        if self.reaper_started.swap(true, Ordering::SeqCst) {
            return;
        }

        let pool = Arc::clone(&self.pool);
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(IDLE_REAPER_TICK_SECS));
            ticker.tick().await;
            loop {
                ticker.tick().await;
                if let Ok(mut guard) = pool.lock() {
                    guard.evict_if_idle(Duration::from_secs(IDLE_SESSION_TTL_SECS));
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{PenColorRole, StrokePoint, StrokeTool};
    use ndarray::Array3;
    use tempfile::TempDir;

    fn sample_pen_stroke() -> Stroke {
        Stroke {
            id: "s1".to_string(),
            tool: StrokeTool::Pen,
            color_role: PenColorRole::Neutral,
            base_width: 2.5,
            points: vec![
                StrokePoint {
                    x: 10.0,
                    y: 10.0,
                    pressure: 0.5,
                    t: 0.0,
                },
                StrokePoint {
                    x: 50.0,
                    y: 30.0,
                    pressure: 0.7,
                    t: 15.0,
                },
            ],
            bbox: [10.0, 10.0, 50.0, 30.0],
            converted: false,
        }
    }

    #[test]
    fn missing_models_returns_models_not_installed_without_panic() {
        let dir = TempDir::new().unwrap();
        let engine = OnnxOfflineEngine::new(dir.path().to_path_buf());
        assert_eq!(engine.provider_name(), "Uninitialized");
        assert_eq!(engine.execution_provider(), ExecutionProviderKind::Uninitialized);

        let err_math = engine.transcribe_math(&[sample_pen_stroke()]).unwrap_err();
        assert!(matches!(err_math, InferenceError::ModelsNotInstalled { .. }));

        let err_text = engine.transcribe_text(&[sample_pen_stroke()]).unwrap_err();
        assert!(matches!(err_text, InferenceError::ModelsNotInstalled { .. }));
    }

    #[test]
    fn missing_ort_dll_returns_runtime_load_error_without_panic() {
        let dir = TempDir::new().unwrap();
        let math_dir = dir.path().join("math_ocr");
        std::fs::create_dir_all(&math_dir).unwrap();
        std::fs::write(math_dir.join("encoder_model.onnx"), b"fake").unwrap();
        std::fs::write(math_dir.join("decoder_model_merged.onnx"), b"fake").unwrap();
        std::fs::write(
            math_dir.join("tokenizer.json"),
            r#"{"model":{"vocab":{"<s>":0,"</s>":2,"x":3}}}"#,
        )
        .unwrap();

        let engine = OnnxOfflineEngine::new(dir.path().to_path_buf());
        let missing_dll = dir.path().join("definitely_missing_onnxruntime.dll");
        let prev = std::env::var_os("ORT_DYLIB_PATH");
        std::env::set_var("ORT_DYLIB_PATH", &missing_dll);

        let res = engine.ensure_environment();

        match prev {
            Some(v) => std::env::set_var("ORT_DYLIB_PATH", v),
            None => std::env::remove_var("ORT_DYLIB_PATH"),
        }

        // Either RuntimeLoad (if ORT_ENV wasn't set yet) or Ok (if another test initialized it)
        if let Err(e) = res {
            assert!(matches!(e, InferenceError::RuntimeLoad(_)));
        }
    }

    #[test]
    fn lazy_session_pool_evicts_when_idle_past_ttl() {
        let mut pool: SessionPool<&str, &str> = SessionPool::new();
        assert!(!pool.evict_if_idle(Duration::from_secs(300)));

        pool.math = Some("math_session");
        pool.text = Some("text_session");
        pool.touch();
        assert!(!pool.evict_if_idle(Duration::from_secs(300)));
        assert!(pool.math.is_some() && pool.text.is_some());

        pool.last_used = Some(Instant::now() - Duration::from_secs(301));
        assert!(pool.evict_if_idle(Duration::from_secs(300)));
        assert!(pool.math.is_none() && pool.text.is_none());
    }

    #[test]
    fn tokenizer_decodes_byte_level_and_wordpiece_with_special_tokens_skipped() {
        let byte_level_json = r#"{
            "model": {
                "vocab": {
                    "<s>": 0,
                    "<pad>": 1,
                    "</s>": 2,
                    "Ol": 3,
                    "Ã¡": 4,
                    "Ġmundo": 5
                }
            },
            "added_tokens": [
                { "id": 0, "content": "<s>", "special": true },
                { "id": 2, "content": "</s>", "special": true }
            ],
            "decoder": { "type": "ByteLevel" }
        }"#;
        let tok = Tokenizer::from_json_strs(byte_level_json, None, None).unwrap();
        assert_eq!(tok.decode(&[0, 3, 4, 5, 2], true), "Olá mundo");

        let wp_json = r###"{
            "model": {
                "vocab": {
                    "[CLS]": 0,
                    "[PAD]": 1,
                    "[SEP]": 2,
                    "Cal": 3,
                    "##culo": 4,
                    "I": 5
                }
            },
            "decoder": { "type": "WordPiece" }
        }"###;
        let wp = Tokenizer::from_json_strs(wp_json, None, None).unwrap();
        assert_eq!(wp.decode(&[0, 3, 4, 5, 2], true), "Calculo I");
    }

    #[test]
    fn ctc_dictionary_collapses_repeats_and_skips_blank_zero() {
        let dict = CtcDictionary::from_str("a\nb\nc\n");
        // Blank=0, 'a'=1, 'b'=2, 'c'=3, ' '=4
        // Sequence: [0, 1, 1, 0, 2, 4, 3, 3] => "ab c"
        let mut logits = Array3::<f32>::from_elem((1, 8, 5), -10.0);
        let seq = [0usize, 1, 1, 0, 2, 4, 3, 3];
        for (t, &idx) in seq.iter().enumerate() {
            logits[[0, t, idx]] = 10.0;
        }
        let decoded = dict.decode_logits(logits.into_dyn().view()).unwrap();
        assert_eq!(decoded, "ab c");
    }

    #[test]
    fn tokenizer_detects_byte_level_inside_sequence_decoder() {
        let seq_json = r#"{
            "model": {
                "vocab": {
                    "<s>": 0,
                    "<pad>": 1,
                    "</s>": 2,
                    "Ol": 3,
                    "Ã¡": 4,
                    "Ġmundo": 5
                }
            },
            "added_tokens": [
                { "id": 0, "content": "<s>", "special": true },
                { "id": 2, "content": "</s>", "special": true }
            ],
            "decoder": {
                "type": "Sequence",
                "decoders": [
                    { "type": "ByteLevel", "add_prefix_space": true, "trim_offsets": true, "use_regex": true }
                ]
            }
        }"#;
        let tok = Tokenizer::from_json_strs(seq_json, None, None).unwrap();
        assert_eq!(tok.decode(&[0, 3, 4, 5, 2], true), "Olá mundo");
    }
}
