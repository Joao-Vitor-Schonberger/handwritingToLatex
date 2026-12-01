use std::io;

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("Caminho do Vault não pode ser vazio")]
    EmptyVaultPath,

    #[error("Diretório do Vault inválido ou inexistente: {0}")]
    InvalidVaultDirectory(String),

    #[error("Nenhum Vault aberto no momento")]
    VaultNotOpened,

    #[error("Caminho relativo inválido: {0}")]
    InvalidRelPath(String),

    #[error("Acesso negado fora da raiz do Vault: {0}")]
    PathEscapesVault(String),

    #[error("Entrada não encontrada: {0}")]
    EntryNotFound(String),

    #[error("Entrada já existe: {0}")]
    EntryAlreadyExists(String),

    #[error("Conteúdo SVG inválido: {0}")]
    InvalidSvgContent(String),

    #[error("Erro ao ler sidecar '{path}': {source}")]
    InvalidSidecarJson {
        path: String,
        #[source]
        source: serde_json::Error,
    },

    #[error("Erro de serialização JSON: {0}")]
    Json(#[from] serde_json::Error),

    #[error("Erro de E/S ao {operation} '{path}': {source}")]
    Io {
        operation: &'static str,
        path: String,
        #[source]
        source: io::Error,
    },
}

pub type VaultResult<T> = Result<T, VaultError>;

impl From<VaultError> for String {
    fn from(err: VaultError) -> Self {
        err.to_string()
    }
}
