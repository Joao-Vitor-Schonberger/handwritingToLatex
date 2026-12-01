pub mod error;
pub mod manager;
pub mod paths;

pub use error::{VaultError, VaultResult};
pub use manager::{VaultManager, VaultState};
pub use paths::{
    normalize_note_rel_path, normalize_rel_path, note_rel_to_sidecar_filename, sanitize_note_slug,
    sidecar_filename_to_note_rel,
};
