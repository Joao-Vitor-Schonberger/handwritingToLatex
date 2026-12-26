//! Ephemeral ONNX OCR worker binary for InkMD.
//!
//! Reads framed JSON requests (`INKMD_JSON:<json>`) from `stdin`, executes local
//! offline inference using `OnnxOfflineEngine`, writes framed JSON responses to
//! `stdout`, and exits cleanly on EOF or idle timeout so the OS reclaims its
//! private working set.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use inkmd_lib::inference::onnx_engine::OnnxOfflineEngine;
use inkmd_lib::inference::subprocess_engine::{
    WorkerRequest, WorkerResponse, DEFAULT_WORKER_IDLE_TTL_SECS, WORKER_FRAME_PREFIX,
    WORKER_PROTOCOL_VERSION,
};
use inkmd_lib::inference::TranscriptionEngine;

fn parse_args() -> (PathBuf, Duration) {
    let mut args = std::env::args().skip(1);
    let mut models_dir: Option<PathBuf> = None;
    let mut idle_ttl_secs: u64 = DEFAULT_WORKER_IDLE_TTL_SECS;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--models-dir" => {
                if let Some(val) = args.next() {
                    models_dir = Some(PathBuf::from(val));
                }
            }
            "--idle-ttl-secs" => {
                if let Some(val) = args.next() {
                    if let Ok(parsed) = val.parse::<u64>() {
                        idle_ttl_secs = parsed.max(5);
                    }
                }
            }
            _ => {}
        }
    }

    let resolved_dir = models_dir.unwrap_or_else(|| {
        inkmd_lib::models::ModelManager::new().models_v1_dir()
    });
    (resolved_dir, Duration::from_secs(idle_ttl_secs))
}

fn emit_response(resp: &WorkerResponse) {
    if let Ok(json) = serde_json::to_string(resp) {
        let stdout = io::stdout();
        let mut handle = stdout.lock();
        let _ = writeln!(handle, "{WORKER_FRAME_PREFIX}{json}");
        let _ = handle.flush();
    }
}

fn main() {
    let (models_dir, idle_ttl) = parse_args();
    let engine = OnnxOfflineEngine::new(models_dir);
    let stdin = io::stdin();
    let mut last_activity = Instant::now();

    for line_res in stdin.lock().lines() {
        if last_activity.elapsed() > idle_ttl {
            break;
        }
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        let Some(payload) = trimmed.strip_prefix(WORKER_FRAME_PREFIX) else {
            continue;
        };
        last_activity = Instant::now();

        let req: WorkerRequest = match serde_json::from_str(payload) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[inkmd-ocr-worker] invalid request JSON: {e}");
                continue;
            }
        };

        let result = match req.kind.as_str() {
            "ping" => Ok("pong".to_string()),
            "text" => engine.transcribe_text(&req.strokes),
            "math" => engine.transcribe_math(&req.strokes),
            other => Err(inkmd_lib::inference::InferenceError::Ort(format!(
                "Operação desconhecida no worker: '{other}'"
            ))),
        };

        let resp = match result {
            Ok(output) => WorkerResponse {
                protocol_version: WORKER_PROTOCOL_VERSION,
                request_id: req.request_id,
                ok: true,
                output: Some(output),
                error: None,
                provider: Some(engine.provider_name().to_string()),
            },
            Err(err) => WorkerResponse {
                protocol_version: WORKER_PROTOCOL_VERSION,
                request_id: req.request_id,
                ok: false,
                output: None,
                error: Some(err.to_string()),
                provider: Some(engine.provider_name().to_string()),
            },
        };

        emit_response(&resp);
    }
}
