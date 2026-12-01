use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::vault::error::{VaultError, VaultResult};

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn is_windows_illegal_char(c: char) -> bool {
    c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')
}

fn is_windows_reserved_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment);
    WINDOWS_RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
}

/// Normalizes a Vault-relative file or folder path to `/` separators and rejects
/// empty strings, NUL bytes, absolute/drive/UNC paths, `.` / `..`, dot-prefixed
/// segments (`.inkmd`, `.obsidian`, `.git`, dotfiles), `assets` segments, Windows
/// illegal characters, and Windows reserved device names.
pub fn normalize_rel_path(raw: &str) -> VaultResult<String> {
    if raw.is_empty() || raw.trim().is_empty() || raw.contains('\0') {
        return Err(VaultError::InvalidRelPath(raw.to_string()));
    }
    if raw.starts_with('/') || raw.starts_with('\\') {
        return Err(VaultError::PathEscapesVault(raw.to_string()));
    }

    for component in Path::new(raw).components() {
        match component {
            Component::Prefix(_) | Component::RootDir | Component::ParentDir => {
                return Err(VaultError::PathEscapesVault(raw.to_string()));
            }
            Component::CurDir => {
                return Err(VaultError::InvalidRelPath(raw.to_string()));
            }
            Component::Normal(_) => {}
        }
    }

    let unified = raw.replace('\\', "/");
    let trimmed = unified.strip_suffix('/').unwrap_or(&unified);
    if trimmed.is_empty() {
        return Err(VaultError::InvalidRelPath(raw.to_string()));
    }

    let mut segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty()
            || seg == "."
            || seg == ".."
            || seg.starts_with('.')
            || seg.eq_ignore_ascii_case("assets")
            || seg.ends_with(' ')
            || seg.ends_with('.')
            || seg.chars().any(is_windows_illegal_char)
            || is_windows_reserved_name(seg)
        {
            return Err(VaultError::InvalidRelPath(raw.to_string()));
        }
        segments.push(seg);
    }

    Ok(segments.join("/"))
}

/// Returns `true` if `s` has a non-empty stem followed by ASCII case-insensitive `.md`.
/// Uses byte-level inspection so it never slices across multi-byte UTF-8 boundaries.
pub(crate) fn has_md_extension(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() > 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md")
}

/// Normalizes a Vault-relative Markdown note path and enforces a `.md` extension
/// with a non-empty stem (and no trailing directory slash).
pub fn normalize_note_rel_path(raw: &str) -> VaultResult<String> {
    if raw.ends_with('/') || raw.ends_with('\\') {
        return Err(VaultError::InvalidRelPath(raw.to_string()));
    }
    let norm = normalize_rel_path(raw)?;
    let file_name = norm.rsplit('/').next().unwrap_or(&norm);
    if !has_md_extension(file_name) {
        return Err(VaultError::InvalidRelPath(raw.to_string()));
    }
    Ok(norm)
}

/// Resolves an existing path inside `root`, verifying via `canonicalize` that
/// neither the target nor any intermediate symlink escapes `canonical_root`.
pub fn resolve_existing_in_vault(
    root: &Path,
    canonical_root: &Path,
    norm_rel: &str,
) -> VaultResult<PathBuf> {
    let mut candidate = root.to_path_buf();
    for seg in norm_rel.split('/') {
        candidate.push(seg);
    }

    match fs::symlink_metadata(&candidate) {
        Ok(_) => {}
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Err(VaultError::EntryNotFound(norm_rel.to_string()));
        }
        Err(err) => {
            return Err(VaultError::Io {
                operation: "inspecionar caminho",
                path: candidate.display().to_string(),
                source: err,
            });
        }
    }

    let canon = fs::canonicalize(&candidate)
        .map_err(|_| VaultError::PathEscapesVault(norm_rel.to_string()))?;
    if !canon.starts_with(canonical_root) {
        return Err(VaultError::PathEscapesVault(norm_rel.to_string()));
    }

    Ok(candidate)
}

/// Resolves a new or existing path inside `root`, ensuring all existing parent
/// directories and symlinks remain inside `canonical_root` and no existing
/// non-directory blocks a parent segment.
pub fn resolve_new_or_existing_in_vault(
    root: &Path,
    canonical_root: &Path,
    norm_rel: &str,
) -> VaultResult<PathBuf> {
    let segments: Vec<&str> = norm_rel.split('/').collect();
    let mut curr = root.to_path_buf();

    for (idx, seg) in segments.iter().enumerate() {
        curr.push(seg);
        match fs::symlink_metadata(&curr) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    let canon = fs::canonicalize(&curr)
                        .map_err(|_| VaultError::PathEscapesVault(norm_rel.to_string()))?;
                    if !canon.starts_with(canonical_root) {
                        return Err(VaultError::PathEscapesVault(norm_rel.to_string()));
                    }
                }
                if idx + 1 < segments.len() && !curr.is_dir() {
                    return Err(VaultError::InvalidRelPath(norm_rel.to_string()));
                }
            }
            Err(err) if err.kind() == ErrorKind::NotFound => {
                break;
            }
            Err(err) => {
                return Err(VaultError::Io {
                    operation: "validar caminho",
                    path: curr.display().to_string(),
                    source: err,
                });
            }
        }
    }

    let mut candidate = root.to_path_buf();
    for seg in segments {
        candidate.push(seg);
    }

    // Verify nearest existing ancestor is inside canonical_root
    let mut ancestor = candidate.as_path();
    while !ancestor.exists() {
        ancestor = ancestor
            .parent()
            .ok_or_else(|| VaultError::PathEscapesVault(norm_rel.to_string()))?;
    }
    let canon_ancestor = fs::canonicalize(ancestor)
        .map_err(|_| VaultError::PathEscapesVault(norm_rel.to_string()))?;
    if !canon_ancestor.starts_with(canonical_root) {
        return Err(VaultError::PathEscapesVault(norm_rel.to_string()));
    }

    Ok(candidate)
}

/// Maps a normalized `.md` relative path to a deterministic, collision-safe,
/// reversible sidecar filename inside `.inkmd/strokes/`.
///
/// Examples:
/// - `"Calculo-I/Limites.md"` -> `"Calculo-I__Limites.ink.json"`
/// - `"Boas-Vindas.md"` -> `"Boas-Vindas.ink.json"`
/// - `"Calculo-I__Limites.md"` -> `"Calculo-I%5F%5FLimites.ink.json"`
/// - `"a_/b.md"` -> `"a%5F__b.ink.json"`
/// - `"a/_b.md"` -> `"a__%5Fb.ink.json"`
pub fn note_rel_to_sidecar_filename(note_rel_path: &str) -> VaultResult<String> {
    let norm = normalize_note_rel_path(note_rel_path)?;
    let without_ext = &norm[..norm.len() - 3];
    let segments: Vec<&str> = without_ext.split('/').collect();
    let count = segments.len();

    let encoded_segments: Vec<String> = segments
        .iter()
        .enumerate()
        .map(|(idx, seg)| encode_sidecar_segment(seg, idx > 0, idx + 1 < count))
        .collect();

    Ok(format!("{}.ink.json", encoded_segments.join("__")))
}

fn encode_sidecar_segment(seg: &str, has_left: bool, has_right: bool) -> String {
    let chars: Vec<char> = seg.chars().collect();
    let mut out = String::with_capacity(seg.len());
    let mut i = 0;

    while i < chars.len() {
        if chars[i] == '%' {
            out.push_str("%25");
            i += 1;
        } else if chars[i] == '_' {
            let start = i;
            while i < chars.len() && chars[i] == '_' {
                i += 1;
            }
            let run_len = i - start;
            if run_len >= 2 || (start == 0 && has_left) || (i == chars.len() && has_right) {
                for _ in 0..run_len {
                    out.push_str("%5F");
                }
            } else {
                out.push('_');
            }
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }

    out
}

/// Reverses `note_rel_to_sidecar_filename`, returning `None` if the filename is
/// malformed or decodes to an invalid note path.
pub fn sidecar_filename_to_note_rel(filename: &str) -> Option<String> {
    let stem = filename.strip_suffix(".ink.json")?;
    if stem.is_empty() {
        return None;
    }

    let mut decoded_segments = Vec::new();
    for encoded_seg in stem.split("__") {
        if encoded_seg.is_empty() {
            return None;
        }
        decoded_segments.push(decode_sidecar_segment(encoded_seg));
    }

    let candidate = format!("{}.md", decoded_segments.join("/"));
    normalize_note_rel_path(&candidate).ok()
}

fn decode_sidecar_segment(encoded: &str) -> String {
    let mut out = String::with_capacity(encoded.len());
    let bytes = encoded.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let code = &bytes[i..i + 3];
            if code.eq_ignore_ascii_case(b"%5F") {
                out.push('_');
                i += 3;
                continue;
            } else if code == b"%25" {
                out.push('%');
                i += 3;
                continue;
            }
        }
        let ch = encoded[i..].chars().next().expect("valid UTF-8 slice");
        out.push(ch);
        i += ch.len_utf8();
    }

    out
}

/// Builds a lowercase ASCII filename slug from a note path (matching `src/shared/ipc.ts`).
pub fn sanitize_note_slug(note_rel_path: &str) -> String {
    let file_name = note_rel_path.rsplit('/').next().unwrap_or(note_rel_path);
    let stem = if has_md_extension(file_name) {
        &file_name[..file_name.len() - 3]
    } else {
        file_name
    };

    let mut slug = String::new();
    let mut prev_dash = true;
    for c in stem.chars() {
        let lc = c.to_ascii_lowercase();
        if lc.is_ascii_alphanumeric() {
            slug.push(lc);
            prev_dash = false;
        } else if !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "nota".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn u01_normalizes_windows_backslashes_and_trailing_folder_slash() {
        assert_eq!(
            normalize_note_rel_path("Calculo-I\\Limites.md").unwrap(),
            "Calculo-I/Limites.md"
        );
        assert_eq!(
            normalize_rel_path("Calculo-I\\Subpasta/").unwrap(),
            "Calculo-I/Subpasta"
        );
        assert_eq!(
            note_rel_to_sidecar_filename("Calculo-I\\Limites.md").unwrap(),
            "Calculo-I__Limites.ink.json"
        );
        assert_eq!(
            note_rel_to_sidecar_filename("Boas-Vindas.md").unwrap(),
            "Boas-Vindas.ink.json"
        );
    }

    #[test]
    fn u02_blocks_path_traversal_absolute_reserved_and_hidden_paths() {
        let bad_paths = [
            "",
            "   ",
            ".",
            "..",
            "../secret.md",
            "a/../../b.md",
            "/etc/passwd",
            "/Calculo-I/Limites.md",
            "\\Windows\\System32\\cmd.exe",
            "\\\\server\\share\\note.md",
            "C:\\Windows\\win.ini",
            "C:relative.md",
            "foo\0bar.md",
            ".inkmd/workspace.json",
            ".obsidian/app.json",
            ".git/config",
            "Calculo-I/.hidden.md",
            "Calculo-I/assets/diag.md",
            "assets/diag.md",
            "a//b.md",
            "bad:name.md",
            "bad*name.md",
            "bad?name.md",
            "CON.md",
            "Folder/nul.md",
            "Folder/LPT1.md",
            "Folder/com9.md",
            "trailing_dot.",
            "trailing_space ",
        ];
        for path in bad_paths {
            assert!(
                normalize_rel_path(path).is_err(),
                "expected rejection for '{path}'"
            );
        }

        // Non-.md or directory-style paths rejected by normalize_note_rel_path
        for bad_note in ["plain.txt", ".md", "Calculo-I/", "Nota.md/", "NoExt"] {
            assert!(
                normalize_note_rel_path(bad_note).is_err(),
                "expected note rejection for '{bad_note}'"
            );
        }
    }

    #[test]
    fn u03_sidecar_filename_collision_safety_and_round_trip() {
        let cases = [
            "Calculo-I/Limites.md",
            "Calculo-I__Limites.md",
            "Calculo-I/Minha_Nota.md",
            "a_/b.md",
            "a/_b.md",
            "a_b/c.md",
            "a/b_c.md",
            "100%/Nota_100%.md",
            "Literal%5F/Test.md",
            "_lead.md",
            "trail_.md",
            "Sub1/Sub2/Deep___Note.md",
        ];

        let mut seen = std::collections::HashSet::new();
        for note in cases {
            let encoded = note_rel_to_sidecar_filename(note).unwrap();
            assert!(
                seen.insert(encoded.clone()),
                "collision on '{note}' -> '{encoded}'"
            );
            assert!(encoded.ends_with(".ink.json"));
            assert!(!encoded.contains('/'));
            assert!(!encoded.contains('\\'));
            let decoded = sidecar_filename_to_note_rel(&encoded)
                .unwrap_or_else(|| panic!("failed to decode '{encoded}' for '{note}'"));
            assert_eq!(decoded, note);
        }

        assert_eq!(
            note_rel_to_sidecar_filename("Calculo-I/Limites.md").unwrap(),
            "Calculo-I__Limites.ink.json"
        );
        assert_eq!(
            note_rel_to_sidecar_filename("Calculo-I__Limites.md").unwrap(),
            "Calculo-I%5F%5FLimites.ink.json"
        );
        assert_eq!(
            note_rel_to_sidecar_filename("a_/b.md").unwrap(),
            "a%5F__b.ink.json"
        );
        assert_eq!(
            note_rel_to_sidecar_filename("a/_b.md").unwrap(),
            "a__%5Fb.ink.json"
        );
    }

    #[test]
    fn symlink_escape_detection_blocks_external_targets() {
        let vault = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_file = outside.path().join("secret.md");
        fs::write(&outside_file, "secret").unwrap();

        let vault_canon = fs::canonicalize(vault.path()).unwrap();
        let link_path = vault.path().join("escape.md");

        #[cfg(unix)]
        let created = std::os::unix::fs::symlink(&outside_file, &link_path).is_ok();
        #[cfg(windows)]
        let created = std::os::windows::fs::symlink_file(&outside_file, &link_path).is_ok();

        if created {
            let err = resolve_existing_in_vault(vault.path(), &vault_canon, "escape.md")
                .expect_err("symlink outside vault must be rejected");
            assert!(matches!(err, VaultError::PathEscapesVault(_)));
        }
    }

    #[test]
    fn utf8_non_md_and_malformed_percent_sidecars_never_panic() {
        for bad_utf8_note in [
            "éé",
            "Ação!",
            "a🧪",
            "anotaçõ",
            "café.c",
            "café.1",
            "🦀",
            "N🦀",
            "folder/café.c",
            ".md",
        ] {
            assert!(
                normalize_note_rel_path(bad_utf8_note).is_err(),
                "expected Err without panic for '{bad_utf8_note}'"
            );
            let slug = sanitize_note_slug(bad_utf8_note);
            assert!(!slug.is_empty());
        }

        assert_eq!(sanitize_note_slug("a🧪"), "a");
        assert_eq!(sanitize_note_slug("🦀"), "nota");
        assert_eq!(sanitize_note_slug("Equação (1º Grau).md"), "equa-o-1-grau");

        assert_eq!(
            sidecar_filename_to_note_rel("100%aé.ink.json"),
            Some("100%aé.md".to_string())
        );
        assert_eq!(
            sidecar_filename_to_note_rel("folder__100%a🧪.ink.json"),
            Some("folder/100%a🧪.md".to_string())
        );
        assert_eq!(sidecar_filename_to_note_rel("..__100%aé.ink.json"), None);
    }
}
