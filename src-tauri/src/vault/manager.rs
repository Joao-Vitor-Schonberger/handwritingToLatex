use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use chrono::Utc;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::search::SearchIndex;
use crate::types::{NotePayload, NoteSidecar, SearchHit, VaultNode};
use crate::vault::error::{VaultError, VaultResult};
use crate::vault::paths::{
    has_md_extension, normalize_note_rel_path, normalize_rel_path, note_rel_to_sidecar_filename,
    resolve_existing_in_vault, resolve_new_or_existing_in_vault, sanitize_note_slug,
    sidecar_filename_to_note_rel,
};

#[derive(Debug, Clone)]
struct VaultSession {
    root: PathBuf,
    canonical_root: PathBuf,
    strokes_dir: PathBuf,
}

/// Thread-safe Tauri state wrapper for `VaultManager` (used in `EPIC-06` command wiring).
#[derive(Debug, Default, Clone)]
pub struct VaultState(pub Arc<Mutex<VaultManager>>);

/// Local-first Obsidian-compatible Vault manager with atomic `.md` and `.inkmd/strokes/*.ink.json`
/// persistence, SVG asset management, and synchronized in-memory `SearchIndex`.
#[derive(Debug, Default)]
pub struct VaultManager {
    session: Option<VaultSession>,
    search: SearchIndex,
}

impl VaultManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_open(&self) -> bool {
        self.session.is_some()
    }

    pub fn vault_root(&self) -> Option<&Path> {
        self.session.as_ref().map(|s| s.root.as_path())
    }

    pub fn search_index(&self) -> &SearchIndex {
        &self.search
    }

    fn require_session(&self) -> VaultResult<&VaultSession> {
        self.session.as_ref().ok_or(VaultError::VaultNotOpened)
    }

    /// Validates `vault_path`, ensures `<VaultRoot>/.inkmd/strokes/` exists,
    /// scans the Vault recursively (ignoring dot-directories and `assets/`),
    /// rebuilds `SearchIndex`, and returns the sorted `VaultNode` tree.
    pub fn open_vault(&mut self, vault_path: &str) -> VaultResult<Vec<VaultNode>> {
        if vault_path.trim().is_empty() {
            return Err(VaultError::EmptyVaultPath);
        }

        let root_path = PathBuf::from(vault_path);
        if !root_path.exists() || !root_path.is_dir() {
            return Err(VaultError::InvalidVaultDirectory(vault_path.to_string()));
        }

        let canonical_root = fs::canonicalize(&root_path).map_err(|source| VaultError::Io {
            operation: "canonicalizar raiz do Vault",
            path: root_path.display().to_string(),
            source,
        })?;

        let strokes_dir = root_path.join(".inkmd").join("strokes");
        fs::create_dir_all(&strokes_dir).map_err(|source| VaultError::Io {
            operation: "criar .inkmd/strokes",
            path: strokes_dir.display().to_string(),
            source,
        })?;

        let mut search = SearchIndex::new();
        let mut visited_dirs = HashSet::new();
        visited_dirs.insert(canonical_root.clone());

        let tree = build_tree_and_index(
            &root_path,
            &canonical_root,
            "",
            &mut visited_dirs,
            &mut search,
        )?;

        self.session = Some(VaultSession {
            root: root_path,
            canonical_root,
            strokes_dir,
        });
        self.search = search;

        Ok(tree)
    }

    /// Loads a `.md` note and its `.ink.json` sidecar (or returns an in-memory default
    /// `NoteSidecar` without creating a `.ink.json` file on disk).
    pub fn load_note(&self, rel_path: &str) -> VaultResult<NotePayload> {
        let session = self.require_session()?;
        let norm_rel = normalize_note_rel_path(rel_path)?;
        let md_path = resolve_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;

        if !md_path.is_file() {
            return Err(VaultError::EntryNotFound(norm_rel));
        }

        let markdown = fs::read_to_string(&md_path).map_err(|source| VaultError::Io {
            operation: "ler nota Markdown",
            path: md_path.display().to_string(),
            source,
        })?;

        let sidecar_filename = note_rel_to_sidecar_filename(&norm_rel)?;
        let sidecar_path = session.strokes_dir.join(sidecar_filename);

        let sidecar = if sidecar_path.exists() {
            let raw_json = fs::read_to_string(&sidecar_path).map_err(|source| VaultError::Io {
                operation: "ler sidecar",
                path: sidecar_path.display().to_string(),
                source,
            })?;
            let mut parsed: NoteSidecar =
                serde_json::from_str(&raw_json).map_err(|source| VaultError::InvalidSidecarJson {
                    path: sidecar_path.display().to_string(),
                    source,
                })?;
            if parsed.note_rel_path != norm_rel {
                parsed.note_rel_path = norm_rel.clone();
            }
            parsed
        } else {
            NoteSidecar::default_for(&norm_rel)
        };

        Ok(NotePayload {
            rel_path: norm_rel,
            markdown,
            sidecar,
        })
    }

    /// Atomically writes clean UTF-8 Markdown to `<VaultRoot>/<rel_path>` and updates `SearchIndex`.
    pub fn save_markdown(&mut self, rel_path: &str, markdown: &str) -> VaultResult<()> {
        let session = self.require_session()?.clone();
        let norm_rel = normalize_note_rel_path(rel_path)?;
        let md_path =
            resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;

        if md_path.is_dir() {
            return Err(VaultError::InvalidRelPath(norm_rel));
        }

        atomic_write_bytes(&md_path, markdown.as_bytes())?;

        let canonical_target = fs::canonicalize(&md_path).ok();
        remove_search_note_for_disk_target(
            &mut self.search,
            &session.root,
            &norm_rel,
            canonical_target.as_deref(),
        );
        self.search.upsert_note(&norm_rel, markdown);

        Ok(())
    }

    /// Atomically writes pretty-printed JSON sidecar to `.inkmd/strokes/<encoded>.ink.json`.
    pub fn save_sidecar(&self, rel_path: &str, mut sidecar: NoteSidecar) -> VaultResult<()> {
        let session = self.require_session()?;
        let norm_rel = normalize_note_rel_path(rel_path)?;

        // Ensure target note path hierarchy does not escape via symlinked parent folders.
        let _ = resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;

        fs::create_dir_all(&session.strokes_dir).map_err(|source| VaultError::Io {
            operation: "garantir diretório de sidecars",
            path: session.strokes_dir.display().to_string(),
            source,
        })?;

        sidecar.note_rel_path = norm_rel.clone();
        if sidecar.schema_version == 0 {
            sidecar.schema_version = 1;
        }
        if sidecar.updated_at.trim().is_empty() {
            sidecar.updated_at = Utc::now().to_rfc3339();
        }

        let json_bytes = serde_json::to_vec_pretty(&sidecar)?;
        let sidecar_filename = note_rel_to_sidecar_filename(&norm_rel)?;
        let sidecar_path = session.strokes_dir.join(sidecar_filename);
        atomic_write_bytes(&sidecar_path, &json_bytes)?;

        Ok(())
    }

    /// Creates a new empty `.md` note (plus any missing parent directories) and updates `SearchIndex`.
    pub fn create_note(&mut self, rel_path: &str) -> VaultResult<NotePayload> {
        let session = self.require_session()?.clone();
        let norm_rel = normalize_note_rel_path(rel_path)?;
        let md_path =
            resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;

        if md_path.exists() || fs::symlink_metadata(&md_path).is_ok() {
            return Err(VaultError::EntryAlreadyExists(norm_rel));
        }

        atomic_write_bytes(&md_path, b"")?;
        let canonical_target = fs::canonicalize(&md_path).ok();
        remove_search_note_for_disk_target(
            &mut self.search,
            &session.root,
            &norm_rel,
            canonical_target.as_deref(),
        );
        self.search.upsert_note(&norm_rel, "");

        Ok(NotePayload {
            rel_path: norm_rel.clone(),
            markdown: String::new(),
            sidecar: NoteSidecar::default_for(norm_rel),
        })
    }

    /// Creates a new folder (and missing parent folders) inside the Vault.
    pub fn create_folder(&self, rel_path: &str) -> VaultResult<()> {
        let session = self.require_session()?;
        let norm_rel = normalize_rel_path(rel_path)?;
        let dir_path =
            resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;

        if dir_path.exists() || fs::symlink_metadata(&dir_path).is_ok() {
            return Err(VaultError::EntryAlreadyExists(norm_rel));
        }

        fs::create_dir_all(&dir_path).map_err(|source| VaultError::Io {
            operation: "criar pasta",
            path: dir_path.display().to_string(),
            source,
        })?;

        Ok(())
    }

    /// Renames or moves a `.md` note or folder, synchronously migrating all matching
    /// `.ink.json` sidecars in `.inkmd/strokes/` and updating `SearchIndex`.
    pub fn rename_entry(&mut self, old_rel_path: &str, new_rel_path: &str) -> VaultResult<()> {
        let session = self.require_session()?.clone();
        let old_norm = normalize_rel_path(old_rel_path)?;
        let new_norm = normalize_rel_path(new_rel_path)?;

        let old_abs = resolve_existing_in_vault(&session.root, &session.canonical_root, &old_norm)?;
        if old_norm == new_norm {
            return Ok(());
        }

        let new_abs =
            resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &new_norm)?;

        if path_exists_or_symlink(&new_abs) {
            let same_disk_entry = cfg!(windows) && is_same_canonical_path(&old_abs, &new_abs);
            if !same_disk_entry {
                return Err(VaultError::EntryAlreadyExists(new_norm));
            }
        }

        if old_abs.is_file() {
            let old_note_norm = normalize_note_rel_path(&old_norm)?;
            let new_note_norm = normalize_note_rel_path(&new_norm)?;

            let old_sidecar_name = note_rel_to_sidecar_filename(&old_note_norm)?;
            let new_sidecar_name = note_rel_to_sidecar_filename(&new_note_norm)?;
            let old_sidecar_path = session.strokes_dir.join(&old_sidecar_name);
            let new_sidecar_path = session.strokes_dir.join(&new_sidecar_name);

            // Read, validate, and serialize any matching sidecar BEFORE mutating the filesystem.
            let prepared_sidecar = if old_sidecar_path.exists() {
                let raw_json =
                    fs::read_to_string(&old_sidecar_path).map_err(|source| VaultError::Io {
                        operation: "ler sidecar durante renomeação",
                        path: old_sidecar_path.display().to_string(),
                        source,
                    })?;
                let mut sidecar: NoteSidecar =
                    serde_json::from_str(&raw_json).map_err(|source| {
                        VaultError::InvalidSidecarJson {
                            path: old_sidecar_path.display().to_string(),
                            source,
                        }
                    })?;
                sidecar.note_rel_path = new_note_norm.clone();
                sidecar.updated_at = Utc::now().to_rfc3339();
                Some(serde_json::to_vec_pretty(&sidecar)?)
            } else {
                None
            };

            if let Some(parent) = new_abs.parent() {
                fs::create_dir_all(parent).map_err(|source| VaultError::Io {
                    operation: "criar diretório destino",
                    path: parent.display().to_string(),
                    source,
                })?;
            }

            rename_with_windows_retry(&old_abs, &new_abs).map_err(|source| VaultError::Io {
                operation: "renomear nota",
                path: format!("{old_note_norm} -> {new_note_norm}"),
                source,
            })?;

            if let Some(json_bytes) = prepared_sidecar {
                atomic_write_bytes(&new_sidecar_path, &json_bytes)?;

                if is_same_sidecar_file(&old_sidecar_path, &new_sidecar_path) {
                    if old_sidecar_name != new_sidecar_name {
                        rename_with_windows_retry(&old_sidecar_path, &new_sidecar_path).map_err(
                            |source| VaultError::Io {
                                operation: "atualizar casing do sidecar",
                                path: new_sidecar_path.display().to_string(),
                                source,
                            },
                        )?;
                    }
                } else if old_sidecar_path.exists() {
                    fs::remove_file(&old_sidecar_path).map_err(|source| VaultError::Io {
                        operation: "remover sidecar antigo",
                        path: old_sidecar_path.display().to_string(),
                        source,
                    })?;
                }
            }

            let content = read_markdown_lossy(&new_abs)?;
            let canonical_new = fs::canonicalize(&new_abs).ok();
            remove_search_note_for_disk_target(
                &mut self.search,
                &session.root,
                &old_note_norm,
                canonical_new.as_deref(),
            );
            remove_search_note_for_disk_target(
                &mut self.search,
                &session.root,
                &new_note_norm,
                canonical_new.as_deref(),
            );
            self.search.upsert_note(&new_note_norm, &content);
        } else if old_abs.is_dir() {
            if is_descendant_rel(&session.root, &old_abs, &new_norm, &old_norm) {
                return Err(VaultError::InvalidRelPath(format!(
                    "Não é possível mover '{old_norm}' para dentro de si mesma ('{new_norm}')"
                )));
            }

            let matched_sidecars = collect_folder_sidecars(
                &session.root,
                &old_abs,
                &session.strokes_dir,
                &old_norm,
            )?;

            // Read, validate, and serialize ALL matching sidecars BEFORE renaming the folder on disk.
            struct PreparedSidecarMigration {
                old_sidecar_path: PathBuf,
                old_sidecar_name: String,
                new_sidecar_path: PathBuf,
                new_sidecar_name: String,
                json_bytes: Vec<u8>,
            }

            let now_iso = Utc::now().to_rfc3339();
            let mut prepared_sidecars = Vec::with_capacity(matched_sidecars.len());
            for (old_sidecar_path, old_sidecar_name, suffix_rel) in matched_sidecars {
                let updated_rel = format!("{new_norm}/{suffix_rel}");
                let new_sidecar_name = note_rel_to_sidecar_filename(&updated_rel)?;
                let new_sidecar_path = session.strokes_dir.join(&new_sidecar_name);

                let raw_json =
                    fs::read_to_string(&old_sidecar_path).map_err(|source| VaultError::Io {
                        operation: "ler sidecar durante renomeação de pasta",
                        path: old_sidecar_path.display().to_string(),
                        source,
                    })?;
                let mut sidecar: NoteSidecar =
                    serde_json::from_str(&raw_json).map_err(|source| {
                        VaultError::InvalidSidecarJson {
                            path: old_sidecar_path.display().to_string(),
                            source,
                        }
                    })?;
                sidecar.note_rel_path = updated_rel;
                sidecar.updated_at = now_iso.clone();

                let json_bytes = serde_json::to_vec_pretty(&sidecar)?;
                prepared_sidecars.push(PreparedSidecarMigration {
                    old_sidecar_path,
                    old_sidecar_name,
                    new_sidecar_path,
                    new_sidecar_name,
                    json_bytes,
                });
            }

            if let Some(parent) = new_abs.parent() {
                fs::create_dir_all(parent).map_err(|source| VaultError::Io {
                    operation: "criar diretório destino",
                    path: parent.display().to_string(),
                    source,
                })?;
            }

            rename_with_windows_retry(&old_abs, &new_abs).map_err(|source| VaultError::Io {
                operation: "renomear pasta",
                path: format!("{old_norm} -> {new_norm}"),
                source,
            })?;

            for migration in prepared_sidecars {
                atomic_write_bytes(&migration.new_sidecar_path, &migration.json_bytes)?;

                if is_same_sidecar_file(&migration.old_sidecar_path, &migration.new_sidecar_path) {
                    if migration.old_sidecar_name != migration.new_sidecar_name {
                        rename_with_windows_retry(
                            &migration.old_sidecar_path,
                            &migration.new_sidecar_path,
                        )
                        .map_err(|source| VaultError::Io {
                            operation: "atualizar casing do sidecar",
                            path: migration.new_sidecar_path.display().to_string(),
                            source,
                        })?;
                    }
                } else if migration.old_sidecar_path.exists() {
                    fs::remove_file(&migration.old_sidecar_path).map_err(|source| {
                        VaultError::Io {
                            operation: "remover sidecar antigo",
                            path: migration.old_sidecar_path.display().to_string(),
                            source,
                        }
                    })?;
                }
            }

            let canonical_new = fs::canonicalize(&new_abs).ok();
            remove_search_prefix_for_disk_target(
                &mut self.search,
                &session.root,
                &old_norm,
                canonical_new.as_deref(),
            );
            remove_search_prefix_for_disk_target(
                &mut self.search,
                &session.root,
                &new_norm,
                canonical_new.as_deref(),
            );
            let mut visited_dirs = HashSet::new();
            visited_dirs.insert(session.canonical_root.clone());
            if let Ok(canon_new) = fs::canonicalize(&new_abs) {
                visited_dirs.insert(canon_new);
            }
            let _ = build_tree_and_index(
                &new_abs,
                &session.canonical_root,
                &new_norm,
                &mut visited_dirs,
                &mut self.search,
            )?;
        } else {
            return Err(VaultError::EntryNotFound(old_norm));
        }

        Ok(())
    }

    /// Deletes a `.md` note (plus its `.ink.json`) or a folder (plus all nested `.ink.json`
    /// sidecars), keeping `SearchIndex` synchronized.
    pub fn delete_entry(&mut self, rel_path: &str) -> VaultResult<()> {
        let session = self.require_session()?.clone();
        let norm = normalize_rel_path(rel_path)?;
        let abs = resolve_existing_in_vault(&session.root, &session.canonical_root, &norm)?;

        if abs.is_file() {
            fs::remove_file(&abs).map_err(|source| VaultError::Io {
                operation: "remover arquivo",
                path: abs.display().to_string(),
                source,
            })?;

            if let Ok(sidecar_name) = note_rel_to_sidecar_filename(&norm) {
                let sidecar_path = session.strokes_dir.join(sidecar_name);
                if sidecar_path.exists() {
                    fs::remove_file(&sidecar_path).map_err(|source| VaultError::Io {
                        operation: "remover sidecar",
                        path: sidecar_path.display().to_string(),
                        source,
                    })?;
                }
            }

            remove_search_note_for_disk_target(&mut self.search, &session.root, &norm, None);
        } else if abs.is_dir() {
            let matched_sidecars =
                collect_folder_sidecars(&session.root, &abs, &session.strokes_dir, &norm)?;

            fs::remove_dir_all(&abs).map_err(|source| VaultError::Io {
                operation: "remover pasta",
                path: abs.display().to_string(),
                source,
            })?;

            for (sidecar_path, _, _) in matched_sidecars {
                if sidecar_path.exists() {
                    fs::remove_file(&sidecar_path).map_err(|source| VaultError::Io {
                        operation: "remover sidecar de pasta excluída",
                        path: sidecar_path.display().to_string(),
                        source,
                    })?;
                }
            }

            remove_search_prefix_for_disk_target(&mut self.search, &session.root, &norm, None);
        } else {
            return Err(VaultError::EntryNotFound(norm));
        }

        Ok(())
    }

    /// Saves `svg_content` atomically under `<note_dir>/assets/<slug>-diag-<6hex>.svg`
    /// and returns the Obsidian embed string `"![[assets/<slug>-diag-<6hex>.svg]]"`.
    pub fn save_svg_asset(&self, note_rel_path: &str, svg_content: &str) -> VaultResult<String> {
        let session = self.require_session()?;
        if svg_content.trim().is_empty() {
            return Err(VaultError::InvalidSvgContent(
                "Conteúdo SVG não pode estar vazio".to_string(),
            ));
        }

        let norm_rel = normalize_note_rel_path(note_rel_path)?;
        let note_abs =
            resolve_new_or_existing_in_vault(&session.root, &session.canonical_root, &norm_rel)?;
        let note_dir = note_abs
            .parent()
            .ok_or_else(|| VaultError::InvalidRelPath(norm_rel.clone()))?;
        let assets_dir = note_dir.join("assets");

        if let Ok(meta) = fs::symlink_metadata(&assets_dir) {
            if meta.file_type().is_symlink() {
                let canon = fs::canonicalize(&assets_dir)
                    .map_err(|_| VaultError::PathEscapesVault(norm_rel.clone()))?;
                if !canon.starts_with(&session.canonical_root) {
                    return Err(VaultError::PathEscapesVault(norm_rel.clone()));
                }
            }
            if !assets_dir.is_dir() {
                return Err(VaultError::InvalidRelPath(
                    "Caminho 'assets' já existe como arquivo".to_string(),
                ));
            }
        }

        fs::create_dir_all(&assets_dir).map_err(|source| VaultError::Io {
            operation: "criar pasta assets",
            path: assets_dir.display().to_string(),
            source,
        })?;

        let slug = sanitize_note_slug(&norm_rel);
        let svg_bytes = svg_content.as_bytes();
        let initial_hex = short_sha256_hex6(svg_bytes);
        let mut filename = format!("{slug}-diag-{initial_hex}.svg");
        let mut target_path = assets_dir.join(&filename);

        if target_path.exists() {
            let existing = fs::read(&target_path).map_err(|source| VaultError::Io {
                operation: "verificar colisão de SVG",
                path: target_path.display().to_string(),
                source,
            })?;
            if existing == svg_bytes {
                return Ok(format!("![[assets/{filename}]]"));
            }

            let mut counter = 0u32;
            loop {
                counter += 1;
                let mut hasher = Sha256::new();
                hasher.update(svg_bytes);
                hasher.update(counter.to_le_bytes());
                hasher.update(Uuid::new_v4().as_bytes());
                let digest = hasher.finalize();
                let alt_hex = hex::encode(&digest[..3]);
                filename = format!("{slug}-diag-{alt_hex}.svg");
                target_path = assets_dir.join(&filename);
                if !target_path.exists() {
                    break;
                }
                let existing_alt = fs::read(&target_path).map_err(|source| VaultError::Io {
                    operation: "verificar colisão de SVG alternativo",
                    path: target_path.display().to_string(),
                    source,
                })?;
                if existing_alt == svg_bytes {
                    return Ok(format!("![[assets/{filename}]]"));
                }
            }
        }

        atomic_write_bytes(&target_path, svg_bytes)?;
        Ok(format!("![[assets/{filename}]]"))
    }

    pub fn search_vault(&self, query: &str) -> VaultResult<Vec<SearchHit>> {
        self.require_session()?;
        Ok(self.search.search_vault(query))
    }

    pub fn list_wikilink_targets(&self) -> VaultResult<Vec<String>> {
        self.require_session()?;
        Ok(self.search.list_wikilink_targets())
    }
}

fn short_sha256_hex6(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    hex::encode(&digest[..3])
}

fn read_markdown_lossy(path: &Path) -> VaultResult<String> {
    let bytes = fs::read(path).map_err(|source| VaultError::Io {
        operation: "ler conteúdo Markdown",
        path: path.display().to_string(),
        source,
    })?;
    Ok(match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(err) => String::from_utf8_lossy(err.as_bytes()).into_owned(),
    })
}

fn eq_unicode_case_insensitive(a: &str, b: &str) -> bool {
    a == b || a.to_lowercase() == b.to_lowercase()
}

fn rel_to_disk_path(root: &Path, norm_rel: &str) -> PathBuf {
    let mut path = root.to_path_buf();
    for seg in norm_rel.split('/') {
        if !seg.is_empty() {
            path.push(seg);
        }
    }
    path
}

fn path_exists_or_symlink(path: &Path) -> bool {
    path.exists() || fs::symlink_metadata(path).is_ok()
}

fn is_same_canonical_path(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

fn is_same_sidecar_file(old_sidecar: &Path, new_sidecar: &Path) -> bool {
    old_sidecar == new_sidecar
        || (cfg!(windows)
            && new_sidecar.exists()
            && is_same_canonical_path(old_sidecar, new_sidecar))
}

fn remove_search_note_for_disk_target(
    search: &mut SearchIndex,
    root: &Path,
    norm_rel: &str,
    canonical_target: Option<&Path>,
) {
    if !cfg!(windows) {
        search.remove_note(norm_rel);
        return;
    }
    search.remove_notes_where(|k| {
        if k == norm_rel {
            return true;
        }
        if !eq_unicode_case_insensitive(k, norm_rel) {
            return false;
        }
        let disk_path = rel_to_disk_path(root, k);
        if !path_exists_or_symlink(&disk_path) {
            return true;
        }
        match canonical_target {
            Some(target) => fs::canonicalize(&disk_path).ok().as_deref() == Some(target),
            None => false,
        }
    });
}

fn remove_search_prefix_for_disk_target(
    search: &mut SearchIndex,
    root: &Path,
    folder_rel: &str,
    canonical_target: Option<&Path>,
) {
    if !cfg!(windows) {
        search.remove_prefix(folder_rel);
        return;
    }
    let folder_segs: Vec<&str> = folder_rel.split('/').collect();
    search.remove_notes_where(|k| {
        let k_segs: Vec<&str> = k.split('/').collect();
        if k_segs.len() <= folder_segs.len() {
            return false;
        }
        if k_segs[..folder_segs.len()] == folder_segs[..] {
            return true;
        }
        let unicode_ci = k_segs[..folder_segs.len()]
            .iter()
            .zip(folder_segs.iter())
            .all(|(a, b)| eq_unicode_case_insensitive(a, b));
        if !unicode_ci {
            return false;
        }
        let k_prefix_rel = k_segs[..folder_segs.len()].join("/");
        let k_prefix_abs = rel_to_disk_path(root, &k_prefix_rel);
        if !path_exists_or_symlink(&k_prefix_abs) {
            return true;
        }
        match canonical_target {
            Some(target) => fs::canonicalize(&k_prefix_abs).ok().as_deref() == Some(target),
            None => false,
        }
    });
}

fn is_descendant_rel(root: &Path, old_abs: &Path, candidate: &str, ancestor: &str) -> bool {
    let cand_segs: Vec<&str> = candidate.split('/').collect();
    let anc_segs: Vec<&str> = ancestor.split('/').collect();
    if cand_segs.len() <= anc_segs.len() {
        return false;
    }
    if cand_segs[..anc_segs.len()] == anc_segs[..] {
        return true;
    }
    if cfg!(windows) {
        let cand_anc_rel = cand_segs[..anc_segs.len()].join("/");
        let cand_anc_abs = rel_to_disk_path(root, &cand_anc_rel);
        return cand_anc_abs.exists() && is_same_canonical_path(old_abs, &cand_anc_abs);
    }
    false
}

fn collect_folder_sidecars(
    root: &Path,
    folder_abs: &Path,
    strokes_dir: &Path,
    folder_rel: &str,
) -> VaultResult<Vec<(PathBuf, String, String)>> {
    let mut matches = Vec::new();
    if !strokes_dir.exists() {
        return Ok(matches);
    }

    let folder_segs: Vec<&str> = folder_rel.split('/').collect();
    let entries = fs::read_dir(strokes_dir).map_err(|source| VaultError::Io {
        operation: "listar sidecars",
        path: strokes_dir.display().to_string(),
        source,
    })?;

    for entry_res in entries {
        let entry = entry_res.map_err(|source| VaultError::Io {
            operation: "ler entrada de sidecar",
            path: strokes_dir.display().to_string(),
            source,
        })?;
        let file_name = entry.file_name().to_string_lossy().into_owned();
        if !file_name.ends_with(".ink.json") {
            continue;
        }
        let Some(decoded_rel) = sidecar_filename_to_note_rel(&file_name) else {
            continue;
        };
        let dec_segs: Vec<&str> = decoded_rel.split('/').collect();
        if dec_segs.len() <= folder_segs.len() {
            continue;
        }
        let is_child = if dec_segs[..folder_segs.len()] == folder_segs[..] {
            true
        } else if cfg!(windows) {
            let unicode_ci = dec_segs[..folder_segs.len()]
                .iter()
                .zip(folder_segs.iter())
                .all(|(a, b)| eq_unicode_case_insensitive(a, b));
            if unicode_ci {
                let dec_folder_rel = dec_segs[..folder_segs.len()].join("/");
                let dec_folder_abs = rel_to_disk_path(root, &dec_folder_rel);
                dec_folder_abs.exists() && is_same_canonical_path(folder_abs, &dec_folder_abs)
            } else {
                false
            }
        } else {
            false
        };
        if is_child {
            let suffix = dec_segs[folder_segs.len()..].join("/");
            matches.push((entry.path(), file_name, suffix));
        }
    }

    Ok(matches)
}

fn build_tree_and_index(
    dir_path: &Path,
    canonical_root: &Path,
    rel_prefix: &str,
    visited_dirs: &mut HashSet<PathBuf>,
    search: &mut SearchIndex,
) -> VaultResult<Vec<VaultNode>> {
    let entries = fs::read_dir(dir_path).map_err(|source| VaultError::Io {
        operation: "listar diretório do Vault",
        path: dir_path.display().to_string(),
        source,
    })?;

    let mut nodes = Vec::new();
    for entry_res in entries {
        let entry = entry_res.map_err(|source| VaultError::Io {
            operation: "ler entrada do Vault",
            path: dir_path.display().to_string(),
            source,
        })?;

        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }

        let entry_path = entry.path();
        let file_type = entry.file_type().map_err(|source| VaultError::Io {
            operation: "inspecionar tipo de entrada",
            path: entry_path.display().to_string(),
            source,
        })?;

        let (is_dir, is_file) = if file_type.is_symlink() {
            let Ok(canon) = fs::canonicalize(&entry_path) else {
                continue;
            };
            if !canon.starts_with(canonical_root) {
                continue;
            }
            (canon.is_dir(), canon.is_file())
        } else {
            (file_type.is_dir(), file_type.is_file())
        };

        let rel_path = if rel_prefix.is_empty() {
            name.clone()
        } else {
            format!("{rel_prefix}/{name}")
        };

        if is_dir {
            if name.eq_ignore_ascii_case("assets") {
                continue;
            }
            let Ok(canon) = fs::canonicalize(&entry_path) else {
                continue;
            };
            if !canon.starts_with(canonical_root) || !visited_dirs.insert(canon) {
                continue;
            }
            let children =
                build_tree_and_index(&entry_path, canonical_root, &rel_path, visited_dirs, search)?;
            nodes.push(VaultNode {
                name,
                rel_path,
                is_dir: true,
                children: Some(children),
            });
        } else if is_file && has_md_extension(&name) {
            let content = read_markdown_lossy(&entry_path)?;
            search.upsert_note(&rel_path, &content);
            nodes.push(VaultNode {
                name,
                rel_path,
                is_dir: false,
                children: None,
            });
        }
    }

    nodes.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(nodes)
}

fn atomic_write_bytes(target_path: &Path, bytes: &[u8]) -> VaultResult<()> {
    let parent = target_path.parent().ok_or_else(|| VaultError::Io {
        operation: "resolver diretório pai",
        path: target_path.display().to_string(),
        source: std::io::Error::new(ErrorKind::InvalidInput, "missing parent directory"),
    })?;

    fs::create_dir_all(parent).map_err(|source| VaultError::Io {
        operation: "criar diretório pai",
        path: parent.display().to_string(),
        source,
    })?;

    let stem = target_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let tmp_name = format!(".{stem}.{}.tmp", Uuid::new_v4().simple());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        rename_with_windows_retry(&tmp_path, target_path)?;
        Ok(())
    })();

    if let Err(source) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(VaultError::Io {
            operation: "gravar arquivo atomicamente",
            path: target_path.display().to_string(),
            source,
        });
    }

    Ok(())
}

fn rename_with_windows_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    const MAX_ATTEMPTS: usize = 4;
    for attempt in 0..MAX_ATTEMPTS {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if attempt + 1 < MAX_ATTEMPTS && is_transient_windows_lock(&err) => {
                thread::sleep(Duration::from_millis(15));
            }
            Err(err) => return Err(err),
        }
    }
    unreachable!("loop returns on final attempt")
}

fn is_transient_windows_lock(err: &std::io::Error) -> bool {
    if err.kind() == ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(windows)]
    {
        matches!(err.raw_os_error(), Some(5 | 32))
    }
    #[cfg(not(windows))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{BackgroundPattern, PenColorRole, Stroke, StrokePoint, StrokeTool};

    fn sample_stroke(id: &str) -> Stroke {
        Stroke {
            id: id.to_string(),
            tool: StrokeTool::Pen,
            color_role: PenColorRole::Neutral,
            base_width: 2.5,
            points: vec![
                StrokePoint {
                    x: 10.0,
                    y: 20.0,
                    pressure: 0.5,
                    t: 0.0,
                },
                StrokePoint {
                    x: 42.0,
                    y: 64.0,
                    pressure: 0.8,
                    t: 16.0,
                },
            ],
            bbox: [10.0, 20.0, 42.0, 64.0],
            converted: false,
        }
    }

    fn no_tmp_files_in_dir(dir: &Path) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return true;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".tmp") {
                return false;
            }
            if path.is_dir() && !no_tmp_files_in_dir(&path) {
                return false;
            }
        }
        true
    }

    #[test]
    fn u04_open_vault_creates_inkmd_and_filters_ignored_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(root.join(".obsidian/app.json"), "{}").unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join(".git/config"), "[core]").unwrap();
        fs::create_dir_all(root.join("Calculo-I/assets")).unwrap();
        fs::write(root.join("Calculo-I/assets/diag.svg"), "<svg/>").unwrap();
        fs::write(root.join("Calculo-I/Limites.md"), "# Limites").unwrap();
        fs::write(root.join("Calculo-I/image.png"), b"png").unwrap();
        fs::create_dir_all(root.join("Algebra")).unwrap();
        fs::write(root.join("Algebra/Vetores.md"), "# Vetores").unwrap();
        fs::write(root.join("Zeta.md"), "# Zeta").unwrap();
        fs::write(root.join("alpha.md"), "# alpha").unwrap();
        fs::write(root.join("readme.txt"), "ignored").unwrap();

        let mut mgr = VaultManager::new();
        let tree = mgr.open_vault(root.to_str().unwrap()).unwrap();

        assert!(root.join(".inkmd").join("strokes").is_dir());

        // Folders sorted alphabetically before files alphabetically (case-insensitive)
        let names: Vec<&str> = tree.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["Algebra", "Calculo-I", "alpha.md", "Zeta.md"]);

        assert!(tree[0].is_dir);
        assert!(tree[0].children.is_some());
        assert!(!tree[2].is_dir);
        assert!(tree[2].children.is_none());

        let calc_children: Vec<&str> = tree[1]
            .children
            .as_ref()
            .unwrap()
            .iter()
            .map(|n| n.name.as_str())
            .collect();
        assert_eq!(calc_children, vec!["Limites.md"]);
    }

    #[test]
    fn u05_create_load_and_atomic_save_markdown_and_sidecar() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        let created = mgr.create_note("Calculo-I/Limites.md").unwrap();
        assert_eq!(created.rel_path, "Calculo-I/Limites.md");
        assert_eq!(created.markdown, "");
        assert_eq!(created.sidecar.schema_version, 1);
        assert_eq!(created.sidecar.canvas_height, 1600.0);
        assert_eq!(created.sidecar.viewport.zoom, 1.0);
        assert_eq!(created.sidecar.background, BackgroundPattern::Dots);

        // load_note does NOT write .ink.json when none exists yet
        let loaded_initial = mgr.load_note("Calculo-I/Limites.md").unwrap();
        assert!(loaded_initial.sidecar.strokes.is_empty());
        let expected_sidecar = tmp
            .path()
            .join(".inkmd/strokes/Calculo-I__Limites.ink.json");
        assert!(!expected_sidecar.exists());

        mgr.save_markdown("Calculo-I/Limites.md", "# Limites\n$$\\lim_{x\\to 0} x = 0$$\n")
            .unwrap();

        let mut sidecar = loaded_initial.sidecar;
        sidecar.canvas_height = 2800.0;
        sidecar.background = BackgroundPattern::Grid;
        sidecar.strokes.push(sample_stroke("s-1"));
        mgr.save_sidecar("Calculo-I/Limites.md", sidecar.clone())
            .unwrap();

        assert!(expected_sidecar.exists());
        let reloaded = mgr.load_note("Calculo-I/Limites.md").unwrap();
        assert_eq!(
            reloaded.markdown,
            "# Limites\n$$\\lim_{x\\to 0} x = 0$$\n"
        );
        assert_eq!(reloaded.sidecar.canvas_height, 2800.0);
        assert_eq!(reloaded.sidecar.background, BackgroundPattern::Grid);
        assert_eq!(reloaded.sidecar.strokes.len(), 1);
        assert_eq!(reloaded.sidecar.strokes[0].id, "s-1");
        assert!(no_tmp_files_in_dir(tmp.path()));
    }

    #[test]
    fn u06_create_note_rejects_duplicate_and_create_folder_persists() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Boas-Vindas.md").unwrap();
        mgr.save_markdown("Boas-Vindas.md", "Conteúdo original")
            .unwrap();
        let err = mgr.create_note("Boas-Vindas.md").unwrap_err();
        assert!(matches!(err, VaultError::EntryAlreadyExists(_)));
        assert_eq!(
            mgr.load_note("Boas-Vindas.md").unwrap().markdown,
            "Conteúdo original"
        );

        mgr.create_folder("Fisica/Mecanica/").unwrap();
        assert!(tmp.path().join("Fisica/Mecanica").is_dir());
        let tree = mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();
        assert_eq!(tree[0].name, "Fisica");
        assert_eq!(tree[0].children.as_ref().unwrap()[0].name, "Mecanica");
    }

    #[test]
    fn u07_rename_single_note_syncs_md_and_sidecar_and_search() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Calculo-I/Limites.md").unwrap();
        mgr.save_markdown("Calculo-I/Limites.md", "# Limites\nDefinição de épsilon-delta")
            .unwrap();
        let mut sidecar = NoteSidecar::default_for("Calculo-I/Limites.md");
        sidecar.strokes.push(sample_stroke("lim-1"));
        mgr.save_sidecar("Calculo-I/Limites.md", sidecar).unwrap();

        mgr.rename_entry("Calculo-I/Limites.md", "Calculo-I/Derivadas.md")
            .unwrap();

        assert!(!tmp.path().join("Calculo-I/Limites.md").exists());
        assert!(tmp.path().join("Calculo-I/Derivadas.md").is_file());
        assert!(!tmp
            .path()
            .join(".inkmd/strokes/Calculo-I__Limites.ink.json")
            .exists());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/Calculo-I__Derivadas.ink.json")
            .is_file());

        let loaded = mgr.load_note("Calculo-I/Derivadas.md").unwrap();
        assert_eq!(loaded.sidecar.note_rel_path, "Calculo-I/Derivadas.md");
        assert_eq!(loaded.sidecar.strokes.len(), 1);

        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["Derivadas"]);
        let old_hits = mgr.search_vault("Limites").unwrap();
        assert!(
            old_hits
                .iter()
                .all(|h| h.rel_path == "Calculo-I/Derivadas.md" && h.line_number == Some(1)),
            "old note path must not remain in index; got {old_hits:?}"
        );
        let new_hits = mgr.search_vault("Derivadas").unwrap();
        assert_eq!(new_hits.len(), 1);
        assert_eq!(new_hits[0].rel_path, "Calculo-I/Derivadas.md");
        assert_eq!(new_hits[0].line_number, None);
    }

    #[test]
    fn u08_rename_folder_syncs_nested_notes_sidecars_and_assets() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Calculo-I/Limites.md").unwrap();
        mgr.save_markdown("Calculo-I/Limites.md", "# Limites")
            .unwrap();
        let mut s1 = NoteSidecar::default_for("Calculo-I/Limites.md");
        s1.strokes.push(sample_stroke("s1"));
        mgr.save_sidecar("Calculo-I/Limites.md", s1).unwrap();

        mgr.create_note("Calculo-I/Sub/Integrais.md").unwrap();
        mgr.save_markdown("Calculo-I/Sub/Integrais.md", "# Integrais")
            .unwrap();
        let mut s2 = NoteSidecar::default_for("Calculo-I/Sub/Integrais.md");
        s2.strokes.push(sample_stroke("s2"));
        mgr.save_sidecar("Calculo-I/Sub/Integrais.md", s2).unwrap();

        mgr.save_svg_asset("Calculo-I/Limites.md", "<svg><circle/></svg>")
            .unwrap();

        // Sibling with overlapping prefix must remain untouched!
        mgr.create_note("Calculo-II/Series.md").unwrap();
        let mut s3 = NoteSidecar::default_for("Calculo-II/Series.md");
        s3.strokes.push(sample_stroke("s3"));
        mgr.save_sidecar("Calculo-II/Series.md", s3).unwrap();

        // Block moving folder into itself
        let self_move_err = mgr
            .rename_entry("Calculo-I", "Calculo-I/Subpasta")
            .unwrap_err();
        assert!(matches!(self_move_err, VaultError::InvalidRelPath(_)));

        mgr.rename_entry("Calculo-I", "Analise-I").unwrap();

        assert!(!tmp.path().join("Calculo-I").exists());
        assert!(tmp.path().join("Analise-I/Limites.md").is_file());
        assert!(tmp.path().join("Analise-I/Sub/Integrais.md").is_file());
        assert!(tmp.path().join("Analise-I/assets").is_dir());

        // Old sidecars cleaned, new sidecars updated
        assert!(!tmp
            .path()
            .join(".inkmd/strokes/Calculo-I__Limites.ink.json")
            .exists());
        assert!(!tmp
            .path()
            .join(".inkmd/strokes/Calculo-I__Sub__Integrais.ink.json")
            .exists());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/Analise-I__Limites.ink.json")
            .is_file());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/Analise-I__Sub__Integrais.ink.json")
            .is_file());

        let loaded_nested = mgr.load_note("Analise-I/Sub/Integrais.md").unwrap();
        assert_eq!(
            loaded_nested.sidecar.note_rel_path,
            "Analise-I/Sub/Integrais.md"
        );
        assert_eq!(loaded_nested.sidecar.strokes[0].id, "s2");

        // Sibling Calculo-II untouched
        assert!(tmp.path().join("Calculo-II/Series.md").is_file());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/Calculo-II__Series.ink.json")
            .is_file());
        assert_eq!(mgr.search_vault("Integrais").unwrap()[0].rel_path, "Analise-I/Sub/Integrais.md");
        assert_eq!(mgr.search_vault("Series").unwrap()[0].rel_path, "Calculo-II/Series.md");
    }

    #[test]
    fn windows_case_only_rename_preserves_note_folder_and_sidecar() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Foo/Nota.md").unwrap();
        mgr.save_markdown("Foo/Nota.md", "# Nota").unwrap();
        let mut s = NoteSidecar::default_for("Foo/Nota.md");
        s.strokes.push(sample_stroke("case-1"));
        mgr.save_sidecar("Foo/Nota.md", s).unwrap();

        mgr.rename_entry("Foo/Nota.md", "Foo/nota.md").unwrap();
        let loaded = mgr.load_note("Foo/nota.md").unwrap();
        assert_eq!(loaded.sidecar.strokes.len(), 1);
        assert_eq!(loaded.sidecar.note_rel_path, "Foo/nota.md");

        mgr.rename_entry("Foo", "foo").unwrap();
        let loaded_after_dir = mgr.load_note("foo/nota.md").unwrap();
        assert_eq!(loaded_after_dir.sidecar.strokes.len(), 1);
        assert_eq!(loaded_after_dir.sidecar.note_rel_path, "foo/nota.md");
    }

    #[test]
    fn u09_delete_note_and_delete_folder_clean_sidecars_without_prefix_leak() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Solo.md").unwrap();
        mgr.save_sidecar("Solo.md", NoteSidecar::default_for("Solo.md"))
            .unwrap();
        mgr.create_note("Foo/A.md").unwrap();
        mgr.save_sidecar("Foo/A.md", NoteSidecar::default_for("Foo/A.md"))
            .unwrap();
        mgr.create_note("FooBar/Keep.md").unwrap();
        mgr.save_sidecar("FooBar/Keep.md", NoteSidecar::default_for("FooBar/Keep.md"))
            .unwrap();

        mgr.delete_entry("Solo.md").unwrap();
        assert!(!tmp.path().join("Solo.md").exists());
        assert!(!tmp.path().join(".inkmd/strokes/Solo.ink.json").exists());

        mgr.delete_entry("Foo").unwrap();
        assert!(!tmp.path().join("Foo").exists());
        assert!(!tmp.path().join(".inkmd/strokes/Foo__A.ink.json").exists());

        assert!(tmp.path().join("FooBar/Keep.md").is_file());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/FooBar__Keep.ink.json")
            .is_file());
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["Keep"]);
    }

    #[test]
    fn u10_save_svg_asset_root_and_nested_notes() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"><path stroke="currentColor" d="M0 0 L10 10"/></svg>"#;

        let root_embed = mgr.save_svg_asset("Boas-Vindas.md", svg).unwrap();
        assert!(root_embed.starts_with("![[assets/boas-vindas-diag-"));
        assert!(root_embed.ends_with(".svg]]"));
        let root_file = root_embed
            .trim_start_matches("![[")
            .trim_end_matches("]]");
        assert_eq!(fs::read_to_string(tmp.path().join(root_file)).unwrap(), svg);

        let nested_embed = mgr
            .save_svg_asset("Fisica/Aula 01 (Mecânica).md", svg)
            .unwrap();
        assert!(nested_embed.starts_with("![[assets/aula-01-mec-nica-diag-"));
        assert!(nested_embed.ends_with(".svg]]"));
        let nested_file = nested_embed
            .trim_start_matches("![[")
            .trim_end_matches("]]");
        assert_eq!(
            fs::read_to_string(tmp.path().join("Fisica").join(nested_file)).unwrap(),
            svg
        );

        // open_vault must still ignore assets/
        let tree = mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();
        assert!(tree.iter().all(|n| !n.name.eq_ignore_ascii_case("assets")));
    }

    #[test]
    fn u11_save_svg_asset_validation_and_collision_handling() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        assert!(mgr.save_svg_asset("Nota.md", "   \n ").is_err());
        assert!(mgr.save_svg_asset("../escape.md", "<svg/>").is_err());

        let svg1 = "<svg id=\"1\"/>";
        let embed1 = mgr.save_svg_asset("Nota.md", svg1).unwrap();
        let embed1_repeat = mgr.save_svg_asset("Nota.md", svg1).unwrap();
        assert_eq!(embed1, embed1_repeat);

        // Force a collision at the exact expected path with DIFFERENT content
        let rel_file = embed1.trim_start_matches("![[").trim_end_matches("]]");
        let svg_other = "<svg id=\"different\"/>";
        let alt_hash = short_sha256_hex6(svg_other.as_bytes());
        let forced_collision_path = tmp
            .path()
            .join(format!("assets/nota-diag-{alt_hash}.svg"));
        fs::write(&forced_collision_path, b"pre-existing-different-bytes").unwrap();

        let embed2 = mgr.save_svg_asset("Nota.md", svg_other).unwrap();
        assert_ne!(
            embed2,
            format!("![[assets/nota-diag-{alt_hash}.svg]]")
        );
        assert_eq!(
            fs::read_to_string(&forced_collision_path).unwrap(),
            "pre-existing-different-bytes"
        );
        let rel_file2 = embed2.trim_start_matches("![[").trim_end_matches("]]");
        assert_eq!(fs::read_to_string(tmp.path().join(rel_file2)).unwrap(), svg_other);
        assert_eq!(fs::read_to_string(tmp.path().join(rel_file)).unwrap(), svg1);
    }

    #[test]
    fn u17_vault_mutations_keep_search_index_synced() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Algebra/Matrizes.md").unwrap();
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["Matrizes"]);
        assert_eq!(mgr.search_vault("Matrizes").unwrap().len(), 1);

        mgr.save_markdown("Algebra/Matrizes.md", "Linha 1\nDeterminante de Gauss")
            .unwrap();
        let gauss_hits = mgr.search_vault("Gauss").unwrap();
        assert_eq!(gauss_hits.len(), 1);
        assert_eq!(gauss_hits[0].line_number, Some(2));

        mgr.rename_entry("Algebra/Matrizes.md", "Algebra/Sistemas.md")
            .unwrap();
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["Sistemas"]);
        assert!(mgr.search_vault("Matrizes").unwrap().is_empty());
        assert_eq!(mgr.search_vault("Gauss").unwrap()[0].rel_path, "Algebra/Sistemas.md");

        mgr.rename_entry("Algebra", "AlgebraLinear").unwrap();
        assert_eq!(
            mgr.search_vault("Gauss").unwrap()[0].rel_path,
            "AlgebraLinear/Sistemas.md"
        );

        mgr.delete_entry("AlgebraLinear").unwrap();
        assert!(mgr.list_wikilink_targets().unwrap().is_empty());
        assert!(mgr.search_vault("Gauss").unwrap().is_empty());
    }

    #[test]
    fn vault_not_opened_errors_and_state_is_thread_safe() {
        let state = VaultState::default();
        fn assert_send_sync<T: Send + Sync + Clone + Default>() {}
        assert_send_sync::<VaultState>();

        let mut mgr = state.0.lock().unwrap();
        assert!(!mgr.is_open());
        assert!(matches!(mgr.load_note("A.md"), Err(VaultError::VaultNotOpened)));
        assert!(matches!(
            mgr.save_markdown("A.md", "x"),
            Err(VaultError::VaultNotOpened)
        ));
        assert!(matches!(
            mgr.save_sidecar("A.md", NoteSidecar::default_for("A.md")),
            Err(VaultError::VaultNotOpened)
        ));
        assert!(matches!(mgr.create_note("A.md"), Err(VaultError::VaultNotOpened)));
        assert!(matches!(mgr.create_folder("A"), Err(VaultError::VaultNotOpened)));
        assert!(matches!(
            mgr.rename_entry("A.md", "B.md"),
            Err(VaultError::VaultNotOpened)
        ));
        assert!(matches!(mgr.delete_entry("A.md"), Err(VaultError::VaultNotOpened)));
        assert!(matches!(mgr.search_vault("q"), Err(VaultError::VaultNotOpened)));
        assert!(matches!(
            mgr.list_wikilink_targets(),
            Err(VaultError::VaultNotOpened)
        ));
        assert!(matches!(
            mgr.save_svg_asset("A.md", "<svg/>"),
            Err(VaultError::VaultNotOpened)
        ));
        assert!(matches!(
            mgr.open_vault(""),
            Err(VaultError::EmptyVaultPath)
        ));
    }

    #[test]
    fn open_vault_and_delete_handle_utf8_non_md_files_without_panicking() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();

        fs::write(root.join("anotaçõ"), "binary or plain").unwrap();
        fs::write(root.join("café.c"), "int main() {}").unwrap();
        fs::write(root.join("éé"), "utf8").unwrap();
        fs::write(root.join("a🧪"), "emoji").unwrap();
        fs::write(root.join("Nota.md"), "# Nota").unwrap();
        fs::create_dir_all(root.join(".inkmd/strokes")).unwrap();
        fs::write(root.join(".inkmd/strokes/100%aé.ink.json"), "{}").unwrap();

        let mut mgr = VaultManager::new();
        let tree = mgr.open_vault(root.to_str().unwrap()).unwrap();
        let names: Vec<&str> = tree.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["Nota.md"]);

        mgr.delete_entry("anotaçõ").unwrap();
        assert!(!root.join("anotaçõ").exists());
        mgr.delete_entry("café.c").unwrap();
        assert!(!root.join("café.c").exists());
    }

    #[test]
    fn rename_entry_with_corrupt_sidecar_leaves_zero_torn_state() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        // 1. Single-note rename with corrupt sidecar
        mgr.create_note("Alpha.md").unwrap();
        mgr.save_markdown("Alpha.md", "# Alpha").unwrap();
        let alpha_sidecar = tmp.path().join(".inkmd/strokes/Alpha.ink.json");
        fs::write(&alpha_sidecar, "{invalid json").unwrap();

        let err_note = mgr.rename_entry("Alpha.md", "Beta.md").unwrap_err();
        assert!(matches!(err_note, VaultError::InvalidSidecarJson { .. }));
        assert!(tmp.path().join("Alpha.md").is_file());
        assert!(!tmp.path().join("Beta.md").exists());
        assert!(alpha_sidecar.is_file());
        assert!(!tmp.path().join(".inkmd/strokes/Beta.ink.json").exists());
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["Alpha"]);

        // 2. Folder rename with one valid sidecar and one corrupt sidecar
        mgr.create_note("OldDir/Valid.md").unwrap();
        mgr.save_markdown("OldDir/Valid.md", "# Valid").unwrap();
        let mut valid_sidecar = NoteSidecar::default_for("OldDir/Valid.md");
        valid_sidecar.strokes.push(sample_stroke("v-1"));
        mgr.save_sidecar("OldDir/Valid.md", valid_sidecar).unwrap();

        mgr.create_note("OldDir/Corrupt.md").unwrap();
        mgr.save_markdown("OldDir/Corrupt.md", "# Corrupt").unwrap();
        let corrupt_sidecar = tmp.path().join(".inkmd/strokes/OldDir__Corrupt.ink.json");
        fs::write(&corrupt_sidecar, "{invalid json").unwrap();

        let err_dir = mgr.rename_entry("OldDir", "NewDir").unwrap_err();
        assert!(matches!(err_dir, VaultError::InvalidSidecarJson { .. }));
        assert!(tmp.path().join("OldDir/Valid.md").is_file());
        assert!(tmp.path().join("OldDir/Corrupt.md").is_file());
        assert!(!tmp.path().join("NewDir").exists());
        assert!(tmp
            .path()
            .join(".inkmd/strokes/OldDir__Valid.ink.json")
            .is_file());
        assert!(corrupt_sidecar.is_file());
        assert!(!tmp
            .path()
            .join(".inkmd/strokes/NewDir__Valid.ink.json")
            .exists());
        assert_eq!(
            mgr.search_vault("Valid").unwrap()[0].rel_path,
            "OldDir/Valid.md"
        );
        assert!(mgr.search_vault("NewDir").unwrap().is_empty());
    }

    #[test]
    fn rename_entry_nonexistent_same_name_returns_entry_not_found() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        let err = mgr
            .rename_entry("DoesNotExist.md", "DoesNotExist.md")
            .unwrap_err();
        assert!(matches!(err, VaultError::EntryNotFound(_)));
    }

    #[cfg(windows)]
    #[test]
    fn windows_non_ascii_case_only_rename_and_save_markdown_keep_sync() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        mgr.create_note("Álgebra/Árvore.md").unwrap();
        mgr.save_markdown("Álgebra/Árvore.md", "# Árvore").unwrap();
        let mut s = NoteSidecar::default_for("Álgebra/Árvore.md");
        s.strokes.push(sample_stroke("non-ascii-case"));
        mgr.save_sidecar("Álgebra/Árvore.md", s).unwrap();

        // Case-only note rename with non-ASCII chars
        mgr.rename_entry("Álgebra/Árvore.md", "Álgebra/árvore.md")
            .unwrap();
        let loaded_note = mgr.load_note("Álgebra/árvore.md").unwrap();
        assert_eq!(loaded_note.sidecar.strokes.len(), 1);
        assert_eq!(loaded_note.sidecar.note_rel_path, "Álgebra/árvore.md");

        // Case-only folder rename with non-ASCII chars
        mgr.rename_entry("Álgebra", "álgebra").unwrap();
        let loaded_dir = mgr.load_note("álgebra/árvore.md").unwrap();
        assert_eq!(loaded_dir.sidecar.strokes.len(), 1);
        assert_eq!(loaded_dir.sidecar.note_rel_path, "álgebra/árvore.md");

        // Non-ASCII case-mismatch save_markdown must not duplicate SearchIndex entries
        mgr.save_markdown("álgebra/ÁRVORE.md", "# Árvore atualizada")
            .unwrap();
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["ÁRVORE"]);
        assert_eq!(mgr.search_vault("atualizada").unwrap().len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn windows_ntfs_distinct_eszett_pair_remains_independent() {
        let tmp = tempfile::tempdir().unwrap();
        let mut mgr = VaultManager::new();
        mgr.open_vault(tmp.path().to_str().unwrap()).unwrap();

        // U+1E9E (Capital Sharp S 'ẞ') and U+00DF (Small Sharp S 'ß') are distinct files on NTFS
        // even though Rust `str::to_lowercase()` folds both to "ß".
        mgr.create_note("ẞ.md").unwrap();
        mgr.save_markdown("ẞ.md", "Capital Eszett content").unwrap();
        let mut s_upper = NoteSidecar::default_for("ẞ.md");
        s_upper.strokes.push(sample_stroke("upper-s"));
        mgr.save_sidecar("ẞ.md", s_upper).unwrap();

        mgr.create_note("ß.md").unwrap();
        mgr.save_markdown("ß.md", "Lower Eszett content").unwrap();
        let mut s_lower = NoteSidecar::default_for("ß.md");
        s_lower.strokes.push(sample_stroke("lower-s"));
        mgr.save_sidecar("ß.md", s_lower).unwrap();

        // Both must remain present in SearchIndex and wikilink targets.
        let upper_hits = mgr.search_vault("Capital Eszett").unwrap();
        assert_eq!(upper_hits.len(), 1);
        assert_eq!(upper_hits[0].rel_path, "ẞ.md");

        let lower_hits = mgr.search_vault("Lower Eszett").unwrap();
        assert_eq!(lower_hits.len(), 1);
        assert_eq!(lower_hits[0].rel_path, "ß.md");

        let targets = mgr.list_wikilink_targets().unwrap();
        assert_eq!(targets, vec!["ß", "ẞ"]);

        // Renaming "ẞ.md" -> "ß.md" must fail with EntryAlreadyExists without overwriting "ß.md".
        let err = mgr.rename_entry("ẞ.md", "ß.md").unwrap_err();
        assert!(matches!(err, VaultError::EntryAlreadyExists(_)));
        assert_eq!(mgr.load_note("ß.md").unwrap().markdown, "Lower Eszett content");
        assert_eq!(mgr.load_note("ẞ.md").unwrap().markdown, "Capital Eszett content");
        assert_eq!(
            mgr.load_note("ß.md").unwrap().sidecar.strokes[0].id,
            "lower-s"
        );

        // Deleting "ß.md" must leave "ẞ.md" intact in disk, sidecar, and SearchIndex.
        mgr.delete_entry("ß.md").unwrap();
        assert_eq!(mgr.search_vault("Capital Eszett").unwrap().len(), 1);
        assert_eq!(mgr.list_wikilink_targets().unwrap(), vec!["ẞ"]);
        assert_eq!(
            mgr.load_note("ẞ.md").unwrap().sidecar.strokes[0].id,
            "upper-s"
        );

        // Same independence for folders "ẞ" and "ß".
        mgr.create_note("ẞ/NotaA.md").unwrap();
        mgr.save_markdown("ẞ/NotaA.md", "Pasta Capital").unwrap();
        let mut s_dir_upper = NoteSidecar::default_for("ẞ/NotaA.md");
        s_dir_upper.strokes.push(sample_stroke("dir-upper"));
        mgr.save_sidecar("ẞ/NotaA.md", s_dir_upper).unwrap();

        mgr.create_note("ß/NotaB.md").unwrap();
        mgr.save_markdown("ß/NotaB.md", "Pasta Lower").unwrap();
        let mut s_dir_lower = NoteSidecar::default_for("ß/NotaB.md");
        s_dir_lower.strokes.push(sample_stroke("dir-lower"));
        mgr.save_sidecar("ß/NotaB.md", s_dir_lower).unwrap();

        assert!(matches!(
            mgr.rename_entry("ẞ", "ß"),
            Err(VaultError::EntryAlreadyExists(_))
        ));

        mgr.delete_entry("ß").unwrap();
        assert_eq!(mgr.search_vault("Pasta Capital").unwrap().len(), 1);
        assert_eq!(
            mgr.load_note("ẞ/NotaA.md").unwrap().sidecar.strokes[0].id,
            "dir-upper"
        );

        // Moving folder "ẞ" inside distinct folder "ß/Sub" must NOT be blocked as self-move.
        mgr.create_folder("ß").unwrap();
        mgr.rename_entry("ẞ", "ß/Sub").unwrap();
        assert_eq!(
            mgr.load_note("ß/Sub/NotaA.md").unwrap().sidecar.strokes[0].id,
            "dir-upper"
        );
    }
}
