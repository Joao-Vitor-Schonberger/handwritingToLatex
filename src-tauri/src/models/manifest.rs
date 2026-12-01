use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::types::ModelId;

use super::ModelManagerError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestFileSpec {
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub sha256: String,
    #[serde(default)]
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestModelEntry {
    pub id: ModelId,
    pub name: String,
    pub files: Vec<ManifestFileSpec>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelsManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub models: Vec<ManifestModelEntry>,
}

fn default_schema_version() -> u32 {
    1
}

pub fn validate_safe_relative_path(raw: &str) -> Result<PathBuf, ModelManagerError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(ModelManagerError::InvalidManifest(
            "Caminho relativo vazio ou inválido no manifesto.".to_string(),
        ));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err(ModelManagerError::InvalidManifest(format!(
            "Caminho absoluto não permitido no manifesto: '{trimmed}'"
        )));
    }
    let normalized = trimmed.replace('\\', "/");
    let mut out = PathBuf::new();
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.contains(':') {
                    return Err(ModelManagerError::InvalidManifest(format!(
                        "Prefixo de drive não permitido no manifesto: '{trimmed}'"
                    )));
                }
                out.push(seg);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(ModelManagerError::InvalidManifest(format!(
                    "Travessia de caminho não permitida no manifesto: '{trimmed}'"
                )));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err(ModelManagerError::InvalidManifest(format!(
            "Caminho relativo inválido no manifesto: '{trimmed}'"
        )));
    }
    Ok(out)
}

pub fn is_valid_sha256_hex(hex_str: &str) -> bool {
    let s = hex_str.trim();
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn is_valid_http_url(url: &str) -> bool {
    let trimmed = url.trim();
    (trimmed.starts_with("https://") || trimmed.starts_with("http://")) && trimmed.len() > 8
}

impl ModelsManifest {
    pub fn parse_str(raw: &str) -> Result<Self, ModelManagerError> {
        let mut manifest: Self = serde_json::from_str(raw).map_err(|e| {
            ModelManagerError::InvalidManifest(format!("JSON inválido em models_manifest.json: {e}"))
        })?;
        manifest.validate_and_normalize()?;
        Ok(manifest)
    }

    pub fn from_file(path: &Path) -> Result<Self, ModelManagerError> {
        let content = std::fs::read_to_string(path).map_err(|e| {
            ModelManagerError::InvalidManifest(format!(
                "Falha ao ler manifesto '{}': {e}",
                path.display()
            ))
        })?;
        Self::parse_str(&content)
    }

    pub fn validate_and_normalize(&mut self) -> Result<(), ModelManagerError> {
        if self.schema_version != 1 {
            return Err(ModelManagerError::InvalidManifest(format!(
                "schemaVersion não suportado ({}); esperado 1.",
                self.schema_version
            )));
        }
        if self.models.is_empty() {
            return Err(ModelManagerError::InvalidManifest(
                "Manifesto sem entradas de modelos.".to_string(),
            ));
        }

        let mut seen_ids = HashSet::new();
        for model in &mut self.models {
            let id_key = match model.id {
                ModelId::TextOcr => "text_ocr",
                ModelId::MathOcr => "math_ocr",
            };
            if !seen_ids.insert(id_key) {
                return Err(ModelManagerError::InvalidManifest(format!(
                    "Modelo duplicado no manifesto: '{id_key}'."
                )));
            }
            if model.name.trim().is_empty() {
                model.name = match model.id {
                    ModelId::TextOcr => "Handwritten Text OCR".to_string(),
                    ModelId::MathOcr => "Handwritten Math HMER".to_string(),
                };
            }
            if model.files.is_empty() {
                return Err(ModelManagerError::InvalidManifest(format!(
                    "Modelo '{id_key}' não possui arquivos declarados no manifesto."
                )));
            }
            for file in &mut model.files {
                validate_safe_relative_path(&file.relative_path)?;
                file.relative_path = file.relative_path.trim().replace('\\', "/");
                file.sha256 = file.sha256.trim().to_ascii_lowercase();
                if !is_valid_sha256_hex(&file.sha256) {
                    return Err(ModelManagerError::InvalidManifest(format!(
                        "SHA-256 inválido para '{}': esperado 64 dígitos hexadecimais.",
                        file.relative_path
                    )));
                }
                if let Some(ref url) = file.url {
                    let trimmed = url.trim().to_string();
                    if trimmed.is_empty() {
                        file.url = None;
                    } else if !is_valid_http_url(&trimmed) {
                        return Err(ModelManagerError::InvalidManifest(format!(
                            "URL inválida para '{}': deve iniciar com http:// ou https://.",
                            file.relative_path
                        )));
                    } else {
                        file.url = Some(trimmed);
                    }
                }
            }
        }

        if !seen_ids.contains("text_ocr") || !seen_ids.contains("math_ocr") {
            return Err(ModelManagerError::InvalidManifest(
                "O manifesto deve declarar ambos os modelos obrigatórios: 'text_ocr' e 'math_ocr'."
                    .to_string(),
            ));
        }

        Ok(())
    }

    pub fn validate_download_urls(&self) -> Result<(), ModelManagerError> {
        for model in &self.models {
            for file in &model.files {
                let valid = file
                    .url
                    .as_deref()
                    .is_some_and(is_valid_http_url);
                if !valid {
                    return Err(ModelManagerError::MissingDownloadUrl {
                        relative_path: file.relative_path.clone(),
                    });
                }
            }
        }
        Ok(())
    }

    pub fn entry(&self, id: ModelId) -> Option<&ManifestModelEntry> {
        self.models.iter().find(|m| m.id == id)
    }

    pub fn total_bytes(&self) -> u64 {
        self.models
            .iter()
            .flat_map(|m| m.files.iter())
            .map(|f| f.size_bytes)
            .sum()
    }
}
