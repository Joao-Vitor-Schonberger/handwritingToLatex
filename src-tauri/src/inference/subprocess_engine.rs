//! Ephemeral subprocess adapter for offline ONNX math inference (`inkmd-ocr-worker.exe`).
//!
//! Spawns the worker binary lazily on first math conversion, speaks framed JSON
//! lines (`INKMD_JSON:<json>`) over `stdin`/`stdout` (so stray C++/ORT stdout logs
//! cannot corrupt framing), supports immediate termination via `cancel_active()`,
//! and shuts down after `idle_ttl` so Windows reclaims the worker's private working set.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::types::{ExecutionProviderKind, Stroke};

use super::{InferenceError, TranscriptionEngine};

pub const WORKER_FRAME_PREFIX: &str = "INKMD_JSON:";
pub const WORKER_PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_WORKER_IDLE_TTL_SECS: u64 = 45;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerRequest {
    pub protocol_version: u32,
    pub request_id: u64,
    pub kind: String, // "math" | "text" | "ping"
    pub strokes: Vec<Stroke>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerResponse {
    pub protocol_version: u32,
    pub request_id: u64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
}

struct LiveWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    last_used: Instant,
    last_provider: ExecutionProviderKind,
}

impl LiveWorker {
    fn shutdown(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct SubprocessMathEngine {
    models_dir: PathBuf,
    worker_bin: PathBuf,
    idle_ttl: Duration,
    next_request_id: AtomicU64,
    state: Arc<Mutex<Option<LiveWorker>>>,
    cancelled_request_id: Arc<AtomicU64>,
}

impl SubprocessMathEngine {
    pub fn new(models_dir: PathBuf) -> Self {
        let worker_bin = resolve_worker_binary();
        Self {
            models_dir,
            worker_bin,
            idle_ttl: Duration::from_secs(DEFAULT_WORKER_IDLE_TTL_SECS),
            next_request_id: AtomicU64::new(1),
            state: Arc::new(Mutex::new(None)),
            cancelled_request_id: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn with_worker_binary(models_dir: PathBuf, worker_bin: PathBuf, idle_ttl: Duration) -> Self {
        Self {
            models_dir,
            worker_bin,
            idle_ttl,
            next_request_id: AtomicU64::new(1),
            state: Arc::new(Mutex::new(None)),
            cancelled_request_id: Arc::new(AtomicU64::new(0)),
        }
    }

    fn spawn_worker(&self) -> Result<LiveWorker, InferenceError> {
        if !self.worker_bin.exists() {
            return Err(InferenceError::RuntimeLoad(format!(
                "Worker binário não encontrado em '{}'",
                self.worker_bin.display()
            )));
        }

        let mut cmd = Command::new(&self.worker_bin);
        cmd.arg("--models-dir")
            .arg(&self.models_dir)
            .arg("--idle-ttl-secs")
            .arg(self.idle_ttl.as_secs().max(5).to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            InferenceError::RuntimeLoad(format!("Falha ao iniciar inkmd-ocr-worker: {e}"))
        })?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| InferenceError::RuntimeLoad("Worker sem stdin".to_string()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| InferenceError::RuntimeLoad("Worker sem stdout".to_string()))?;

        Ok(LiveWorker {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            last_used: Instant::now(),
            last_provider: ExecutionProviderKind::Uninitialized,
        })
    }

    fn send_request(&self, kind: &str, strokes: &[Stroke]) -> Result<String, InferenceError> {
        let req_id = self.next_request_id.fetch_add(1, Ordering::SeqCst);
        let req = WorkerRequest {
            protocol_version: WORKER_PROTOCOL_VERSION,
            request_id: req_id,
            kind: kind.to_string(),
            strokes: strokes.to_vec(),
        };
        let encoded = serde_json::to_string(&req)
            .map_err(|e| InferenceError::Ort(format!("Falha ao serializar requisição worker: {e}")))?;

        let mut guard = self
            .state
            .lock()
            .map_err(|_| InferenceError::Ort("Lock do worker OCR envenenado".to_string()))?;

        // Evict idle or dead worker before dispatching.
        let needs_respawn = match guard.as_mut() {
            None => true,
            Some(w) => {
                if w.last_used.elapsed() > self.idle_ttl {
                    true
                } else {
                    matches!(w.child.try_wait(), Ok(Some(_)) | Err(_))
                }
            }
        };
        if needs_respawn {
            if let Some(old) = guard.take() {
                old.shutdown();
            }
            *guard = Some(self.spawn_worker()?);
        }

        let worker = guard.as_mut().expect("worker spawned");
        worker.last_used = Instant::now();

        if writeln!(worker.stdin, "{WORKER_FRAME_PREFIX}{encoded}").is_err()
            || worker.stdin.flush().is_err()
        {
            if let Some(old) = guard.take() {
                old.shutdown();
            }
            if self.cancelled_request_id.load(Ordering::SeqCst) >= req_id {
                return Err(InferenceError::Cancelled);
            }
            return Err(InferenceError::Ort("Falha ao enviar requisição para o worker".to_string()));
        }

        let mut line = String::new();
        loop {
            line.clear();
            let read = worker.stdout.read_line(&mut line).map_err(|e| {
                if self.cancelled_request_id.load(Ordering::SeqCst) >= req_id {
                    InferenceError::Cancelled
                } else {
                    InferenceError::Ort(format!("Falha ao ler resposta do worker: {e}"))
                }
            })?;

            if read == 0 {
                if let Some(old) = guard.take() {
                    old.shutdown();
                }
                if self.cancelled_request_id.load(Ordering::SeqCst) >= req_id {
                    return Err(InferenceError::Cancelled);
                }
                return Err(InferenceError::Ort("Worker OCR encerrou inesperadamente".to_string()));
            }

            let trimmed = line.trim();
            let Some(payload) = trimmed.strip_prefix(WORKER_FRAME_PREFIX) else {
                // Ignore stray C++ / ONNX Runtime logs emitted to stdout.
                if !trimmed.is_empty() {
                    eprintln!("[inkmd:worker:stdout] {trimmed}");
                }
                continue;
            };

            let resp: WorkerResponse = serde_json::from_str(payload).map_err(|e| {
                InferenceError::Ort(format!("Resposta JSON inválida do worker: {e}"))
            })?;

            if resp.request_id != req_id {
                continue;
            }

            worker.last_used = Instant::now();
            if let Some(p) = resp.provider.as_deref() {
                worker.last_provider = match p {
                    "DirectML" => ExecutionProviderKind::DirectML,
                    "CPU" => ExecutionProviderKind::Cpu,
                    _ => ExecutionProviderKind::Uninitialized,
                };
            }

            if resp.ok {
                return Ok(resp.output.unwrap_or_default());
            } else {
                return Err(InferenceError::Ort(
                    resp.error
                        .unwrap_or_else(|| "Erro desconhecido no worker OCR".to_string()),
                ));
            }
        }
    }

    pub fn evict_if_idle(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(worker) = guard.as_ref() {
                if worker.last_used.elapsed() > self.idle_ttl {
                    if let Some(old) = guard.take() {
                        old.shutdown();
                    }
                }
            }
        }
    }
}

impl TranscriptionEngine for SubprocessMathEngine {
    fn provider_name(&self) -> &'static str {
        match self.execution_provider() {
            ExecutionProviderKind::DirectML => "DirectML",
            ExecutionProviderKind::Cpu => "CPU",
            ExecutionProviderKind::Uninitialized => "Uninitialized",
        }
    }

    fn execution_provider(&self) -> ExecutionProviderKind {
        self.state
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|w| w.last_provider))
            .unwrap_or(ExecutionProviderKind::Uninitialized)
    }

    fn transcribe_text(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        self.send_request("text", strokes)
    }

    fn transcribe_math(&self, strokes: &[Stroke]) -> Result<String, InferenceError> {
        self.send_request("math", strokes)
    }

    fn invalidate_sessions(&self) {
        if let Ok(mut guard) = self.state.lock() {
            if let Some(old) = guard.take() {
                old.shutdown();
            }
        }
    }

    fn cancel_active(&self) {
        let current = self.next_request_id.load(Ordering::SeqCst).saturating_sub(1);
        self.cancelled_request_id.store(current, Ordering::SeqCst);
        if let Ok(mut guard) = self.state.lock() {
            if let Some(old) = guard.take() {
                old.shutdown();
            }
        }
    }

    fn spawn_idle_reaper(&self) {
        if tokio::runtime::Handle::try_current().is_err() {
            return;
        }
        let state = Arc::clone(&self.state);
        let ttl = self.idle_ttl;
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(15));
            loop {
                ticker.tick().await;
                if let Ok(mut guard) = state.lock() {
                    if let Some(w) = guard.as_ref() {
                        if w.last_used.elapsed() > ttl {
                            if let Some(old) = guard.take() {
                                old.shutdown();
                            }
                        }
                    }
                }
            }
        });
    }
}

pub fn resolve_worker_binary() -> PathBuf {
    let exe_name = if cfg!(windows) {
        "inkmd-ocr-worker.exe"
    } else {
        "inkmd-ocr-worker"
    };

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let sibling = dir.join(exe_name);
            if sibling.exists() {
                return sibling;
            }
        }
    }

    Path::new(exe_name).to_path_buf()
}
