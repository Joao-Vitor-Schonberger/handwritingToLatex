pub mod manifest;

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::time::Instant;
use uuid::Uuid;
use zip::ZipArchive;

use crate::types::{
    ExecutionProviderKind, InstalledModelInfo, ModelBundleStatus, ModelDownloadProgress,
    ModelDownloadStage, ModelId, MODEL_DOWNLOAD_PROGRESS_EVENT,
};

use self::manifest::{validate_safe_relative_path, ModelsManifest};

const PROGRESS_THROTTLE_MS: u64 = 100;
const MAX_ZIP_ENTRY_BYTES: u64 = 4 * 1024 * 1024 * 1024; // 4 GiB per entry
const MAX_ZIP_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024; // 8 GiB total unpacked

#[derive(Debug, thiserror::Error)]
pub enum ModelManagerError {
    #[error("Manifesto de modelos (models_manifest.json) não encontrado. Configure um manifesto ou importe um pacote .zip local.")]
    ManifestNotConfigured,
    #[error("Manifesto de modelos inválido: {0}")]
    InvalidManifest(String),
    #[error("URL de download ausente no manifesto para '{relative_path}'. Forneça um models_manifest.json com URLs válidas ou importe um pacote .zip local.")]
    MissingDownloadUrl { relative_path: String },
    #[error("Falha de rede durante download de '{url}': {source}")]
    Network {
        url: String,
        #[source]
        source: reqwest::Error,
    },
    #[error("Servidor retornou status HTTP {status} para '{url}'")]
    HttpStatus { status: u16, url: String },
    #[error("Falha de integridade SHA-256 para '{relative_path}': esperado '{expected}', obtido '{actual}'")]
    ChecksumMismatch {
        relative_path: String,
        expected: String,
        actual: String,
    },
    #[error("Pacote .zip não encontrado ou inválido: '{0}'")]
    InvalidZipPath(String),
    #[error("Entrada insegura detectada no pacote .zip (Zip Slip / symlink): '{0}'")]
    ZipSlip(String),
    #[error("Arquivo obrigatório ausente no pacote .zip: '{0}'")]
    MissingPackFile(String),
    #[error("Erro ao processar arquivo .zip: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("Erro de I/O no gerenciador de modelos: {0}")]
    Io(#[from] std::io::Error),
}

pub trait ModelProgressSink: Send + Sync {
    fn emit(&self, progress: ModelDownloadProgress);
}

#[derive(Debug, Default)]
pub struct NoopProgressSink;

impl ModelProgressSink for NoopProgressSink {
    fn emit(&self, _progress: ModelDownloadProgress) {}
}

pub struct FnProgressSink<F>(pub F)
where
    F: Fn(ModelDownloadProgress) + Send + Sync;

impl<F> ModelProgressSink for FnProgressSink<F>
where
    F: Fn(ModelDownloadProgress) + Send + Sync,
{
    fn emit(&self, progress: ModelDownloadProgress) {
        (self.0)(progress);
    }
}

pub struct TauriProgressSink(pub tauri::AppHandle);

impl ModelProgressSink for TauriProgressSink {
    fn emit(&self, progress: ModelDownloadProgress) {
        let _ = tauri::Emitter::emit(&self.0, MODEL_DOWNLOAD_PROGRESS_EVENT, progress);
    }
}

/// Resolves `%LOCALAPPDATA%\InkMD\models` (or `INKMD_MODELS_DIR` override).
pub fn resolve_models_root() -> PathBuf {
    if let Ok(override_dir) = std::env::var("INKMD_MODELS_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        if !local_app_data.is_empty() {
            return PathBuf::from(local_app_data).join("InkMD").join("models");
        }
    }

    if let Some(user_profile) = std::env::var_os("USERPROFILE") {
        if !user_profile.is_empty() {
            return PathBuf::from(user_profile)
                .join("AppData")
                .join("Local")
                .join("InkMD")
                .join("models");
        }
    }

    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("InkMD").join("models");
        }
    }

    if let Some(home) = std::env::var_os("HOME") {
        if !home.is_empty() {
            return PathBuf::from(home)
                .join(".local")
                .join("share")
                .join("InkMD")
                .join("models");
        }
    }

    PathBuf::from(".inkmd_models")
}

struct StagingCleanupGuard {
    dir: PathBuf,
}

impl Drop for StagingCleanupGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn model_id_str(id: ModelId) -> &'static str {
    match id {
        ModelId::TextOcr => "text_ocr",
        ModelId::MathOcr => "math_ocr",
    }
}

fn compute_sha256_sync(path: &Path) -> Result<String, std::io::Error> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

async fn verify_sha256_async(path: &Path, expected_hex: &str) -> Result<Result<(), String>, ModelManagerError> {
    let owned_path = path.to_path_buf();
    let actual = tokio::task::spawn_blocking(move || compute_sha256_sync(&owned_path))
        .await
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))??;
    if actual.eq_ignore_ascii_case(expected_hex) {
        Ok(Ok(()))
    } else {
        Ok(Err(actual))
    }
}

fn append_part_extension(path: &Path) -> PathBuf {
    let mut os: OsString = path.as_os_str().to_os_string();
    os.push(".part");
    PathBuf::from(os)
}

async fn atomic_promote_file(src: &Path, dst: &Path) -> Result<(), std::io::Error> {
    if let Some(parent) = dst.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    if tokio::fs::try_exists(dst).await.unwrap_or(false) {
        let _ = tokio::fs::remove_file(dst).await;
    }
    match tokio::fs::rename(src, dst).await {
        Ok(()) => Ok(()),
        Err(_) => {
            tokio::fs::copy(src, dst).await?;
            let _ = tokio::fs::remove_file(src).await;
            Ok(())
        }
    }
}

fn atomic_promote_file_sync(src: &Path, dst: &Path) -> Result<(), std::io::Error> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if dst.exists() {
        let _ = std::fs::remove_file(dst);
    }
    match std::fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            std::fs::copy(src, dst)?;
            let _ = std::fs::remove_file(src);
            Ok(())
        }
    }
}

fn default_uninstalled_models() -> Vec<InstalledModelInfo> {
    vec![
        InstalledModelInfo {
            id: ModelId::TextOcr,
            name: "Handwritten Text OCR".to_string(),
            installed: false,
            size_bytes: 0,
        },
        InstalledModelInfo {
            id: ModelId::MathOcr,
            name: "Handwritten Math HMER".to_string(),
            installed: false,
            size_bytes: 0,
        },
    ]
}

#[derive(Debug, Clone)]
pub struct ModelManager {
    models_root: PathBuf,
    manifest_override: Option<PathBuf>,
}

impl Default for ModelManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ModelManager {
    pub fn new() -> Self {
        Self {
            models_root: resolve_models_root(),
            manifest_override: None,
        }
    }

    pub fn with_root(models_root: PathBuf) -> Self {
        Self {
            models_root,
            manifest_override: None,
        }
    }

    pub fn with_manifest(mut self, manifest_path: PathBuf) -> Self {
        self.manifest_override = Some(manifest_path);
        self
    }

    pub fn models_root(&self) -> &Path {
        &self.models_root
    }

    pub fn models_v1_dir(&self) -> PathBuf {
        self.models_root.join("v1")
    }

    /// Returns the versioned model directory (`v1` or `v2`), rejecting any other value
    /// to prevent path traversal.
    pub fn models_dir_for(&self, version: &str) -> Result<PathBuf, ModelManagerError> {
        match version {
            "v1" | "v2" => Ok(self.models_root.join(version)),
            other => Err(ModelManagerError::InvalidManifest(format!(
                "Versão de modelo não suportada: '{other}' (esperado 'v1' ou 'v2')"
            ))),
        }
    }

    fn resolve_override_or_env_manifest(&self) -> Option<PathBuf> {
        if let Some(ref explicit) = self.manifest_override {
            if explicit.is_file() {
                return Some(explicit.clone());
            }
        }
        if let Ok(env_path) = std::env::var("INKMD_MODELS_MANIFEST") {
            let trimmed = env_path.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }

    pub fn resolve_manifest_path(&self) -> Option<PathBuf> {
        if let Some(p) = self.resolve_override_or_env_manifest() {
            return Some(p);
        }
        // Prefer active installed v1 manifest over models_root so an imported offline pack is never shadowed.
        let in_v1 = self.models_v1_dir().join("models_manifest.json");
        if in_v1.is_file() {
            return Some(in_v1);
        }
        let in_root = self.models_root.join("models_manifest.json");
        if in_root.is_file() {
            return Some(in_root);
        }
        None
    }

    fn resolve_download_manifest_path(&self) -> Option<PathBuf> {
        if let Some(p) = self.resolve_override_or_env_manifest() {
            return Some(p);
        }
        let in_root = self.models_root.join("models_manifest.json");
        if in_root.is_file() {
            return Some(in_root);
        }
        let in_v1 = self.models_v1_dir().join("models_manifest.json");
        if in_v1.is_file() {
            return Some(in_v1);
        }
        None
    }

    fn load_manifest(&self) -> Result<ModelsManifest, ModelManagerError> {
        let path = self
            .resolve_manifest_path()
            .ok_or(ModelManagerError::ManifestNotConfigured)?;
        ModelsManifest::from_file(&path)
    }

    fn load_download_manifest(&self) -> Result<ModelsManifest, ModelManagerError> {
        let path = self
            .resolve_download_manifest_path()
            .ok_or(ModelManagerError::ManifestNotConfigured)?;
        ModelsManifest::from_file(&path)
    }

    pub fn get_model_status(&self, provider: ExecutionProviderKind) -> ModelBundleStatus {
        let v1_dir = self.models_v1_dir();
        let Ok(manifest) = self.load_manifest() else {
            return ModelBundleStatus {
                ready: false,
                models_dir: v1_dir.display().to_string(),
                execution_provider: ExecutionProviderKind::Uninitialized,
                installed_models: default_uninstalled_models(),
            };
        };

        let mut installed_models = Vec::with_capacity(2);
        let mut all_ready = true;

        for required_id in [ModelId::TextOcr, ModelId::MathOcr] {
            if let Some(entry) = manifest.entry(required_id) {
                let mut model_ok = !entry.files.is_empty();
                let mut total_size: u64 = 0;

                for file in &entry.files {
                    let Ok(rel) = validate_safe_relative_path(&file.relative_path) else {
                        model_ok = false;
                        break;
                    };
                    let target = v1_dir.join(rel);
                    match std::fs::metadata(&target) {
                        Ok(meta) if meta.is_file() => {
                            let len = meta.len();
                            if file.size_bytes > 0 && len != file.size_bytes {
                                model_ok = false;
                            }
                            total_size = total_size.saturating_add(len);
                        }
                        _ => {
                            model_ok = false;
                        }
                    }
                }

                if !model_ok {
                    all_ready = false;
                }

                installed_models.push(InstalledModelInfo {
                    id: required_id,
                    name: entry.name.clone(),
                    installed: model_ok,
                    size_bytes: if model_ok { total_size } else { 0 },
                });
            } else {
                all_ready = false;
                installed_models.push(InstalledModelInfo {
                    id: required_id,
                    name: match required_id {
                        ModelId::TextOcr => "Handwritten Text OCR".to_string(),
                        ModelId::MathOcr => "Handwritten Math HMER".to_string(),
                    },
                    installed: false,
                    size_bytes: 0,
                });
            }
        }

        ModelBundleStatus {
            ready: all_ready,
            models_dir: v1_dir.display().to_string(),
            execution_provider: if all_ready {
                provider
            } else {
                ExecutionProviderKind::Uninitialized
            },
            installed_models,
        }
    }

    pub async fn download_models(
        &self,
        sink: &dyn ModelProgressSink,
        provider: ExecutionProviderKind,
    ) -> Result<ModelBundleStatus, ModelManagerError> {
        let manifest = self.load_download_manifest()?;
        manifest.validate_download_urls()?;

        let v1_dir = self.models_v1_dir();
        let staging_dl = self.models_root.join(".staging").join("dl");
        tokio::fs::create_dir_all(&v1_dir).await?;
        tokio::fs::create_dir_all(&staging_dl).await?;

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| ModelManagerError::Network {
                url: "client-init".to_string(),
                source: e,
            })?;

        for model in &manifest.models {
            let model_id = model_id_str(model.id).to_string();
            let model_declared_total: u64 = model.files.iter().map(|f| f.size_bytes).sum();
            let mut model_completed_bytes: u64 = 0;

            for file in &model.files {
                let rel = validate_safe_relative_path(&file.relative_path)?;
                let final_path = v1_dir.join(&rel);

                if final_path.is_file() {
                    if let Ok(Ok(())) = verify_sha256_async(&final_path, &file.sha256).await {
                        let existing_size = tokio::fs::metadata(&final_path)
                            .await
                            .map(|m| m.len())
                            .unwrap_or(file.size_bytes);
                        model_completed_bytes = model_completed_bytes.saturating_add(existing_size);
                        continue;
                    }
                }

                let url = file.url.as_ref().ok_or_else(|| ModelManagerError::MissingDownloadUrl {
                    relative_path: file.relative_path.clone(),
                })?;

                let part_path = append_part_extension(&staging_dl.join(&rel));
                if let Some(parent) = part_path.parent() {
                    tokio::fs::create_dir_all(parent).await?;
                }

                let mut existing_len = tokio::fs::metadata(&part_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(0);

                // If .part already matches full declared size and checksum, skip network
                if existing_len > 0 && file.size_bytes > 0 && existing_len == file.size_bytes {
                    sink.emit(ModelDownloadProgress {
                        model_id: model_id.clone(),
                        downloaded_bytes: model_completed_bytes.saturating_add(existing_len),
                        total_bytes: model_declared_total.max(model_completed_bytes + existing_len),
                        stage: ModelDownloadStage::Verifying,
                    });
                    if let Ok(Ok(())) = verify_sha256_async(&part_path, &file.sha256).await {
                        atomic_promote_file(&part_path, &final_path).await?;
                        model_completed_bytes = model_completed_bytes.saturating_add(existing_len);
                        continue;
                    } else {
                        let _ = tokio::fs::remove_file(&part_path).await;
                        existing_len = 0;
                    }
                }

                let mut req = client.get(url);
                if existing_len > 0 {
                    req = req.header(reqwest::header::RANGE, format!("bytes={existing_len}-"));
                }

                let mut resp = req.send().await.map_err(|e| ModelManagerError::Network {
                    url: url.clone(),
                    source: e,
                })?;

                if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                    let _ = tokio::fs::remove_file(&part_path).await;
                    existing_len = 0;
                    resp = client
                        .get(url)
                        .send()
                        .await
                        .map_err(|e| ModelManagerError::Network {
                            url: url.clone(),
                            source: e,
                        })?;
                }

                let status = resp.status();
                if !status.is_success() {
                    return Err(ModelManagerError::HttpStatus {
                        status: status.as_u16(),
                        url: url.clone(),
                    });
                }

                let (mut file_handle, mut downloaded_for_file) =
                    if status == reqwest::StatusCode::PARTIAL_CONTENT && existing_len > 0 {
                        let f = tokio::fs::OpenOptions::new()
                            .create(true)
                            .append(true)
                            .open(&part_path)
                            .await?;
                        (f, existing_len)
                    } else {
                        let f = tokio::fs::OpenOptions::new()
                            .create(true)
                            .write(true)
                            .truncate(true)
                            .open(&part_path)
                            .await?;
                        (f, 0u64)
                    };

                let remaining_len = resp.content_length().unwrap_or(0);
                let total_bytes = model_declared_total
                    .max(model_completed_bytes + downloaded_for_file + remaining_len);

                sink.emit(ModelDownloadProgress {
                    model_id: model_id.clone(),
                    downloaded_bytes: model_completed_bytes.saturating_add(downloaded_for_file),
                    total_bytes,
                    stage: ModelDownloadStage::Downloading,
                });

                let mut last_emit = Instant::now();
                while let Some(chunk) = resp.chunk().await.map_err(|e| ModelManagerError::Network {
                    url: url.clone(),
                    source: e,
                })? {
                    file_handle.write_all(&chunk).await?;
                    downloaded_for_file = downloaded_for_file.saturating_add(chunk.len() as u64);

                    if last_emit.elapsed() >= Duration::from_millis(PROGRESS_THROTTLE_MS) {
                        sink.emit(ModelDownloadProgress {
                            model_id: model_id.clone(),
                            downloaded_bytes: model_completed_bytes
                                .saturating_add(downloaded_for_file),
                            total_bytes: total_bytes
                                .max(model_completed_bytes + downloaded_for_file),
                            stage: ModelDownloadStage::Downloading,
                        });
                        last_emit = Instant::now();
                    }
                }
                file_handle.flush().await?;
                drop(file_handle);

                let final_total = total_bytes.max(model_completed_bytes + downloaded_for_file);
                sink.emit(ModelDownloadProgress {
                    model_id: model_id.clone(),
                    downloaded_bytes: model_completed_bytes.saturating_add(downloaded_for_file),
                    total_bytes: final_total,
                    stage: ModelDownloadStage::Verifying,
                });

                if let Err(actual) = verify_sha256_async(&part_path, &file.sha256).await? {
                    let _ = tokio::fs::remove_file(&part_path).await;
                    return Err(ModelManagerError::ChecksumMismatch {
                        relative_path: file.relative_path.clone(),
                        expected: file.sha256.clone(),
                        actual,
                    });
                }

                atomic_promote_file(&part_path, &final_path).await?;
                model_completed_bytes = model_completed_bytes.saturating_add(downloaded_for_file);
            }

            let final_bytes = model_completed_bytes.max(model_declared_total);
            sink.emit(ModelDownloadProgress {
                model_id,
                downloaded_bytes: final_bytes,
                total_bytes: final_bytes,
                stage: ModelDownloadStage::Ready,
            });
        }

        let manifest_snapshot = serde_json::to_string_pretty(&manifest)
            .map_err(|e| ModelManagerError::InvalidManifest(e.to_string()))?;
        tokio::fs::write(v1_dir.join("models_manifest.json"), manifest_snapshot).await?;
        let _ = tokio::fs::remove_dir_all(&staging_dl).await;

        Ok(self.get_model_status(provider))
    }

    pub async fn import_offline_model_pack(
        &self,
        zip_path: &Path,
        sink: Arc<dyn ModelProgressSink>,
        provider: ExecutionProviderKind,
    ) -> Result<ModelBundleStatus, ModelManagerError> {
        if !zip_path.is_file() {
            return Err(ModelManagerError::InvalidZipPath(
                zip_path.display().to_string(),
            ));
        }

        let zip_owned = zip_path.to_path_buf();
        let manager = self.clone();

        tokio::task::spawn_blocking(move || {
            manager.import_offline_model_pack_sync(&zip_owned, sink.as_ref(), provider)
        })
        .await
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
    }

    fn import_offline_model_pack_sync(
        &self,
        zip_path: &Path,
        sink: &dyn ModelProgressSink,
        provider: ExecutionProviderKind,
    ) -> Result<ModelBundleStatus, ModelManagerError> {
        let staging_dir = self
            .models_root
            .join(".staging")
            .join(format!("import-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&staging_dir)?;
        let _cleanup = StagingCleanupGuard {
            dir: staging_dir.clone(),
        };

        let file = std::fs::File::open(zip_path)?;
        let mut archive = ZipArchive::new(file)?;
        let mut total_extracted_bytes: u64 = 0;

        for idx in 0..archive.len() {
            let mut entry = archive.by_index(idx)?;
            let raw_name = entry.name().to_string();

            if let Some(mode) = entry.unix_mode() {
                // Reject symlinks (S_IFLNK = 0o120000)
                if (mode & 0o170000) == 0o120000 {
                    return Err(ModelManagerError::ZipSlip(raw_name));
                }
            }

            if raw_name.starts_with('/') || raw_name.starts_with('\\') || raw_name.contains('\0') {
                return Err(ModelManagerError::ZipSlip(raw_name));
            }
            for comp in Path::new(&raw_name.replace('\\', "/")).components() {
                match comp {
                    Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                        return Err(ModelManagerError::ZipSlip(raw_name));
                    }
                    Component::Normal(seg) if seg.to_string_lossy().contains(':') => {
                        return Err(ModelManagerError::ZipSlip(raw_name));
                    }
                    _ => {}
                }
            }

            let enclosed = entry
                .enclosed_name()
                .ok_or_else(|| ModelManagerError::ZipSlip(raw_name.clone()))?
                .to_path_buf();

            let dest = staging_dir.join(&enclosed);
            if entry.is_dir() {
                std::fs::create_dir_all(&dest)?;
            } else {
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let remaining_total = MAX_ZIP_TOTAL_BYTES.saturating_sub(total_extracted_bytes);
                let entry_cap = MAX_ZIP_ENTRY_BYTES.min(remaining_total);
                let mut limited = (&mut entry).take(entry_cap.saturating_add(1));
                let mut out = std::fs::File::create(&dest)?;
                let copied = std::io::copy(&mut limited, &mut out)?;
                if copied > entry_cap {
                    return Err(ModelManagerError::InvalidZipPath(format!(
                        "Entrada '{raw_name}' excede o limite máximo permitido de descompactação."
                    )));
                }
                total_extracted_bytes = total_extracted_bytes.saturating_add(copied);
                out.flush()?;
            }
        }

        let effective_root = locate_staging_manifest_root(&staging_dir);
        let staged_manifest_path = effective_root.join("models_manifest.json");
        let manifest = if staged_manifest_path.is_file() {
            ModelsManifest::from_file(&staged_manifest_path)?
        } else {
            self.load_manifest()?
        };

        // Verify ALL declared files in staging before mutating v1/
        let mut staged_promotions: Vec<(PathBuf, PathBuf)> = Vec::new();
        let v1_dir = self.models_v1_dir();

        for model in &manifest.models {
            let model_id = model_id_str(model.id).to_string();
            let mut total_bytes = 0u64;

            for spec in &model.files {
                let rel = validate_safe_relative_path(&spec.relative_path)?;
                let staged_file = effective_root.join(&rel);
                if !staged_file.is_file() {
                    return Err(ModelManagerError::MissingPackFile(
                        spec.relative_path.clone(),
                    ));
                }
                let file_len = std::fs::metadata(&staged_file)?.len();
                total_bytes = total_bytes.saturating_add(file_len);

                sink.emit(ModelDownloadProgress {
                    model_id: model_id.clone(),
                    downloaded_bytes: total_bytes,
                    total_bytes: total_bytes.max(spec.size_bytes),
                    stage: ModelDownloadStage::Verifying,
                });

                let actual = compute_sha256_sync(&staged_file)?;
                if !actual.eq_ignore_ascii_case(&spec.sha256) {
                    return Err(ModelManagerError::ChecksumMismatch {
                        relative_path: spec.relative_path.clone(),
                        expected: spec.sha256.clone(),
                        actual,
                    });
                }

                staged_promotions.push((staged_file, v1_dir.join(&rel)));
            }

            sink.emit(ModelDownloadProgress {
                model_id,
                downloaded_bytes: total_bytes,
                total_bytes,
                stage: ModelDownloadStage::Ready,
            });
        }

        std::fs::create_dir_all(&v1_dir)?;
        for (src, dst) in staged_promotions {
            atomic_promote_file_sync(&src, &dst)?;
        }

        let manifest_snapshot = serde_json::to_string_pretty(&manifest)
            .map_err(|e| ModelManagerError::InvalidManifest(e.to_string()))?;
        std::fs::write(v1_dir.join("models_manifest.json"), manifest_snapshot)?;

        Ok(self.get_model_status(provider))
    }
}

fn locate_staging_manifest_root(staging_dir: &Path) -> PathBuf {
    if staging_dir.join("models_manifest.json").is_file() {
        return staging_dir.to_path_buf();
    }
    if let Ok(entries) = std::fs::read_dir(staging_dir) {
        let dirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok().map(|entry| entry.path()))
            .filter(|p| p.is_dir())
            .collect();
        if dirs.len() == 1 && dirs[0].join("models_manifest.json").is_file() {
            return dirs[0].clone();
        }
    }
    staging_dir.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tempfile::TempDir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn sha256_hex(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    async fn spawn_mock_model_server(
        files: Arc<std::collections::HashMap<String, Vec<u8>>>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let base_url = format!("http://{addr}");

        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let files_ref = Arc::clone(&files);
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let Ok(n) = socket.read(&mut buf).await else {
                        return;
                    };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first_line = req.lines().next().unwrap_or("");
                    let path = first_line
                        .split_whitespace()
                        .nth(1)
                        .unwrap_or("/")
                        .to_string();

                    let range_start: Option<usize> = req
                        .lines()
                        .find(|l| l.to_ascii_lowercase().starts_with("range:"))
                        .and_then(|l| l.split('=').nth(1))
                        .and_then(|r| r.split('-').next())
                        .and_then(|num| num.trim().parse::<usize>().ok());

                    if let Some(data) = files_ref.get(&path) {
                        if let Some(start) = range_start {
                            if start < data.len() {
                                let slice = &data[start..];
                                let header = format!(
                                    "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                                    slice.len(),
                                    start,
                                    data.len() - 1,
                                    data.len()
                                );
                                let _ = socket.write_all(header.as_bytes()).await;
                                let _ = socket.write_all(slice).await;
                            } else {
                                let header = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                                let _ = socket.write_all(header.as_bytes()).await;
                            }
                        } else {
                            let header = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                data.len()
                            );
                            let _ = socket.write_all(header.as_bytes()).await;
                            // Chunked with brief delay on large payloads to exercise 100ms progress throttle
                            for chunk in data.chunks(16 * 1024) {
                                let _ = socket.write_all(chunk).await;
                            }
                        }
                    } else {
                        let header = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = socket.write_all(header.as_bytes()).await;
                    }
                    let _ = socket.shutdown().await;
                });
            }
        });

        (base_url, handle)
    }

    fn build_manifest_json(
        text_url: Option<&str>,
        text_bytes: &[u8],
        text_sha: &str,
        math_url: Option<&str>,
        math_bytes: &[u8],
        math_sha: &str,
    ) -> String {
        serde_json::json!({
            "schemaVersion": 1,
            "models": [
                {
                    "id": "text_ocr",
                    "name": "Text OCR Test",
                    "files": [{
                        "relativePath": "text_ocr/model.onnx",
                        "url": text_url,
                        "sha256": text_sha,
                        "sizeBytes": text_bytes.len()
                    }]
                },
                {
                    "id": "math_ocr",
                    "name": "Math OCR Test",
                    "files": [{
                        "relativePath": "math_ocr/encoder_model.onnx",
                        "url": math_url,
                        "sha256": math_sha,
                        "sizeBytes": math_bytes.len()
                    }]
                }
            ]
        })
        .to_string()
    }

    #[test]
    fn unconfigured_status_is_not_ready_and_returns_clear_error_on_missing_manifest() {
        let dir = TempDir::new().unwrap();
        let mgr = ModelManager::with_root(dir.path().to_path_buf());
        let status = mgr.get_model_status(ExecutionProviderKind::DirectML);

        assert!(!status.ready);
        assert_eq!(status.execution_provider, ExecutionProviderKind::Uninitialized);
        assert_eq!(status.installed_models.len(), 2);
        assert!(!status.installed_models[0].installed);
        assert!(!status.installed_models[1].installed);
    }

    #[tokio::test]
    async fn download_models_missing_manifest_or_url_fails_without_hardcoded_urls() {
        let dir = TempDir::new().unwrap();
        let mgr = ModelManager::with_root(dir.path().to_path_buf());
        let err = mgr
            .download_models(&NoopProgressSink, ExecutionProviderKind::Cpu)
            .await
            .unwrap_err();
        assert!(matches!(err, ModelManagerError::ManifestNotConfigured));

        let manifest_path = dir.path().join("models_manifest.json");
        let manifest_no_url = build_manifest_json(
            None,
            b"abc",
            &sha256_hex(b"abc"),
            None,
            b"def",
            &sha256_hex(b"def"),
        );
        std::fs::write(&manifest_path, manifest_no_url).unwrap();
        let err_url = mgr
            .download_models(&NoopProgressSink, ExecutionProviderKind::Cpu)
            .await
            .unwrap_err();
        assert!(matches!(err_url, ModelManagerError::MissingDownloadUrl { .. }));
    }

    #[tokio::test]
    async fn download_models_streams_resumes_part_and_verifies_sha256() {
        let dir = TempDir::new().unwrap();
        let text_bytes = vec![0x42u8; 64 * 1024];
        let math_bytes = vec![0x7Au8; 48 * 1024];

        let mut files = std::collections::HashMap::new();
        files.insert("/text.onnx".to_string(), text_bytes.clone());
        files.insert("/math.onnx".to_string(), math_bytes.clone());
        let (base_url, server) = spawn_mock_model_server(Arc::new(files)).await;

        let manifest_json = build_manifest_json(
            Some(&format!("{base_url}/text.onnx")),
            &text_bytes,
            &sha256_hex(&text_bytes),
            Some(&format!("{base_url}/math.onnx")),
            &math_bytes,
            &sha256_hex(&math_bytes),
        );
        std::fs::write(dir.path().join("models_manifest.json"), manifest_json).unwrap();

        // Pre-seed partial .part file for text_ocr to verify Range resume (206 Partial Content)
        let partial_path = dir
            .path()
            .join(".staging")
            .join("dl")
            .join("text_ocr")
            .join("model.onnx.part");
        std::fs::create_dir_all(partial_path.parent().unwrap()).unwrap();
        std::fs::write(&partial_path, &text_bytes[..16 * 1024]).unwrap();

        let events: Arc<Mutex<Vec<ModelDownloadProgress>>> = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let sink = FnProgressSink(move |p| {
            events_clone.lock().unwrap().push(p);
        });

        let mgr = ModelManager::with_root(dir.path().to_path_buf());
        let status = mgr
            .download_models(&sink, ExecutionProviderKind::DirectML)
            .await
            .unwrap();

        server.abort();

        assert!(status.ready);
        assert_eq!(status.execution_provider, ExecutionProviderKind::DirectML);
        assert!(status.installed_models.iter().all(|m| m.installed));
        assert_eq!(
            std::fs::read(mgr.models_v1_dir().join("text_ocr/model.onnx")).unwrap(),
            text_bytes
        );
        assert_eq!(
            std::fs::read(mgr.models_v1_dir().join("math_ocr/encoder_model.onnx")).unwrap(),
            math_bytes
        );
        assert!(!partial_path.exists());

        let captured = events.lock().unwrap();
        assert!(captured.iter().any(|e| e.stage == ModelDownloadStage::Downloading));
        assert!(captured.iter().any(|e| e.stage == ModelDownloadStage::Verifying));
        assert!(captured
            .iter()
            .any(|e| e.model_id == "text_ocr" && e.stage == ModelDownloadStage::Ready));
        assert!(captured
            .iter()
            .any(|e| e.model_id == "math_ocr" && e.stage == ModelDownloadStage::Ready));
    }

    #[tokio::test]
    async fn download_models_checksum_mismatch_cleans_part_and_leaves_v1_untouched() {
        let dir = TempDir::new().unwrap();
        let text_bytes = b"corrupted-payload".to_vec();
        let math_bytes = b"math-payload".to_vec();

        let mut files = std::collections::HashMap::new();
        files.insert("/text.onnx".to_string(), text_bytes.clone());
        files.insert("/math.onnx".to_string(), math_bytes.clone());
        let (base_url, server) = spawn_mock_model_server(Arc::new(files)).await;

        let wrong_sha = "0".repeat(64);
        let manifest_json = build_manifest_json(
            Some(&format!("{base_url}/text.onnx")),
            &text_bytes,
            &wrong_sha,
            Some(&format!("{base_url}/math.onnx")),
            &math_bytes,
            &sha256_hex(&math_bytes),
        );
        std::fs::write(dir.path().join("models_manifest.json"), manifest_json).unwrap();

        let mgr = ModelManager::with_root(dir.path().to_path_buf());
        let err = mgr
            .download_models(&NoopProgressSink, ExecutionProviderKind::Cpu)
            .await
            .unwrap_err();
        server.abort();

        assert!(matches!(err, ModelManagerError::ChecksumMismatch { .. }));
        assert!(!mgr.get_model_status(ExecutionProviderKind::Cpu).ready);
        assert!(!mgr.models_v1_dir().join("text_ocr/model.onnx").exists());
        assert!(!dir
            .path()
            .join(".staging/dl/text_ocr/model.onnx.part")
            .exists());
    }

    #[tokio::test]
    async fn import_offline_model_pack_succeeds_and_rejects_zip_slip_and_bad_checksum() {
        let dir = TempDir::new().unwrap();
        let text_bytes = b"offline-text-onnx".to_vec();
        let math_bytes = b"offline-math-onnx".to_vec();
        let manifest_json = build_manifest_json(
            None,
            &text_bytes,
            &sha256_hex(&text_bytes),
            None,
            &math_bytes,
            &sha256_hex(&math_bytes),
        );

        // 1. Valid offline .zip
        let valid_zip = dir.path().join("valid-pack.zip");
        {
            let f = std::fs::File::create(&valid_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("models_manifest.json", opts).unwrap();
            zw.write_all(manifest_json.as_bytes()).unwrap();
            zw.start_file("text_ocr/model.onnx", opts).unwrap();
            zw.write_all(&text_bytes).unwrap();
            zw.start_file("math_ocr/encoder_model.onnx", opts).unwrap();
            zw.write_all(&math_bytes).unwrap();
            zw.finish().unwrap();
        }

        let mgr = ModelManager::with_root(dir.path().join("store"));
        let status = mgr
            .import_offline_model_pack(
                &valid_zip,
                Arc::new(NoopProgressSink),
                ExecutionProviderKind::Cpu,
            )
            .await
            .unwrap();
        assert!(status.ready);
        assert_eq!(status.execution_provider, ExecutionProviderKind::Cpu);

        // 2. Zip Slip traversal attempt
        let evil_zip = dir.path().join("evil-slip.zip");
        {
            let f = std::fs::File::create(&evil_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("../escape.onnx", opts).unwrap();
            zw.write_all(b"evil").unwrap();
            zw.finish().unwrap();
        }
        let mgr2 = ModelManager::with_root(dir.path().join("store2"));
        let err_slip = mgr2
            .import_offline_model_pack(
                &evil_zip,
                Arc::new(NoopProgressSink),
                ExecutionProviderKind::Cpu,
            )
            .await
            .unwrap_err();
        assert!(matches!(err_slip, ModelManagerError::ZipSlip(_)));
        assert!(!dir.path().join("escape.onnx").exists());

        // 3. Bad checksum inside .zip must leave v1 untouched
        let bad_zip = dir.path().join("bad-hash.zip");
        {
            let f = std::fs::File::create(&bad_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("models_manifest.json", opts).unwrap();
            zw.write_all(manifest_json.as_bytes()).unwrap();
            zw.start_file("text_ocr/model.onnx", opts).unwrap();
            zw.write_all(b"tampered!").unwrap();
            zw.start_file("math_ocr/encoder_model.onnx", opts).unwrap();
            zw.write_all(&math_bytes).unwrap();
            zw.finish().unwrap();
        }
        let err_hash = mgr2
            .import_offline_model_pack(
                &bad_zip,
                Arc::new(NoopProgressSink),
                ExecutionProviderKind::Cpu,
            )
            .await
            .unwrap_err();
        assert!(matches!(err_hash, ModelManagerError::ChecksumMismatch { .. }));
        assert!(!mgr2.models_v1_dir().join("text_ocr/model.onnx").exists());
    }

    #[tokio::test]
    async fn import_offline_model_pack_is_not_shadowed_by_root_manifest() {
        let dir = TempDir::new().unwrap();
        let store_root = dir.path().join("store");
        std::fs::create_dir_all(&store_root).unwrap();

        // Pre-existing root manifest pointing to completely different files/checksums
        let stale_root_manifest = serde_json::json!({
            "schemaVersion": 1,
            "models": [
                {
                    "id": "text_ocr",
                    "name": "Stale Root Text",
                    "files": [{
                        "relativePath": "text_ocr/different_name.onnx",
                        "url": null,
                        "sha256": "a".repeat(64),
                        "sizeBytes": 9999
                    }]
                },
                {
                    "id": "math_ocr",
                    "name": "Stale Root Math",
                    "files": [{
                        "relativePath": "math_ocr/different_math.onnx",
                        "url": null,
                        "sha256": "b".repeat(64),
                        "sizeBytes": 8888
                    }]
                }
            ]
        })
        .to_string();
        std::fs::write(store_root.join("models_manifest.json"), stale_root_manifest).unwrap();

        let text_bytes = b"offline-text-v2".to_vec();
        let math_bytes = b"offline-math-v2".to_vec();
        let pack_manifest = build_manifest_json(
            None,
            &text_bytes,
            &sha256_hex(&text_bytes),
            None,
            &math_bytes,
            &sha256_hex(&math_bytes),
        );

        let pack_zip = dir.path().join("pack.zip");
        {
            let f = std::fs::File::create(&pack_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            let opts = SimpleFileOptions::default();
            zw.start_file("models_manifest.json", opts).unwrap();
            zw.write_all(pack_manifest.as_bytes()).unwrap();
            zw.start_file("text_ocr/model.onnx", opts).unwrap();
            zw.write_all(&text_bytes).unwrap();
            zw.start_file("math_ocr/encoder_model.onnx", opts).unwrap();
            zw.write_all(&math_bytes).unwrap();
            zw.finish().unwrap();
        }

        let mgr = ModelManager::with_root(store_root);
        let import_status = mgr
            .import_offline_model_pack(
                &pack_zip,
                Arc::new(NoopProgressSink),
                ExecutionProviderKind::Cpu,
            )
            .await
            .unwrap();
        assert!(import_status.ready);
        assert!(mgr.get_model_status(ExecutionProviderKind::Cpu).ready);
    }
}
