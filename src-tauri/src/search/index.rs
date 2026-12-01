use std::collections::{BTreeMap, HashMap};

use crate::types::SearchHit;

const MAX_SEARCH_HITS: usize = 50;
const MAX_SNIPPET_CHARS: usize = 160;

#[derive(Debug, Clone)]
struct IndexedNote {
    rel_path: String,
    rel_path_lower: String,
    title: String,
    title_lower: String,
    lines: Vec<String>,
    lines_lower: Vec<String>,
}

/// In-memory index of Markdown notes for quick search (`Ctrl+P` / `Ctrl+Shift+F`)
/// and `[[wikilinks]]` autocomplete.
#[derive(Debug, Clone, Default)]
pub struct SearchIndex {
    notes: BTreeMap<String, IndexedNote>,
}

impl SearchIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn clear(&mut self) {
        self.notes.clear();
    }

    pub fn len(&self) -> usize {
        self.notes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.notes.is_empty()
    }

    /// Inserts or updates a note in the index using `/` normalized `rel_path`.
    pub fn upsert_note(&mut self, rel_path: &str, markdown: &str) {
        let normalized = normalize_separators(rel_path);
        if normalized.is_empty() {
            return;
        }
        let title = extract_title(&normalized);
        let title_lower = title.to_lowercase();
        let rel_path_lower = normalized.to_lowercase();
        let lines: Vec<String> = markdown.lines().map(ToString::to_string).collect();
        let lines_lower: Vec<String> = lines.iter().map(|line| line.to_lowercase()).collect();

        self.notes.insert(
            normalized.clone(),
            IndexedNote {
                rel_path: normalized,
                rel_path_lower,
                title,
                title_lower,
                lines,
                lines_lower,
            },
        );
    }

    /// Removes a single note from the index.
    pub fn remove_note(&mut self, rel_path: &str) {
        self.remove_note_matching(rel_path, false);
    }

    /// Removes a single note from the index, optionally matching case-insensitively (for Windows NTFS).
    pub fn remove_note_matching(&mut self, rel_path: &str, case_insensitive: bool) {
        let normalized = normalize_separators(rel_path);
        if !case_insensitive {
            self.notes.remove(&normalized);
            return;
        }
        let normalized_lower = normalized.to_lowercase();
        self.notes
            .retain(|_, note| note.rel_path_lower != normalized_lower);
    }

    /// Removes notes matching a caller-supplied predicate on their normalized `rel_path` key.
    pub(crate) fn remove_notes_where<F>(&mut self, mut should_remove: F)
    where
        F: FnMut(&str) -> bool,
    {
        self.notes.retain(|key, _| !should_remove(key));
    }

    /// Removes all notes inside `dir_rel_path` (respecting `/` folder boundary).
    pub fn remove_prefix(&mut self, dir_rel_path: &str) {
        self.remove_prefix_matching(dir_rel_path, false);
    }

    /// Removes all notes inside `dir_rel_path` (respecting `/` folder boundary),
    /// optionally matching folder segments case-insensitively (for Windows NTFS).
    pub fn remove_prefix_matching(&mut self, dir_rel_path: &str, case_insensitive: bool) {
        let dir = normalize_separators(dir_rel_path);
        let dir = dir.trim_end_matches('/');
        if dir.is_empty() {
            return;
        }
        if case_insensitive {
            let dir_segs_lower: Vec<String> = dir.split('/').map(|s| s.to_lowercase()).collect();
            self.notes.retain(|_, note| {
                let key_segs: Vec<&str> = note.rel_path_lower.split('/').collect();
                if key_segs.len() <= dir_segs_lower.len() {
                    return true;
                }
                let matches = key_segs[..dir_segs_lower.len()]
                    .iter()
                    .zip(dir_segs_lower.iter())
                    .all(|(a, b)| *a == b.as_str());
                !matches
            });
        } else {
            let dir_segs: Vec<&str> = dir.split('/').collect();
            self.notes.retain(|key, _| {
                let key_segs: Vec<&str> = key.split('/').collect();
                if key_segs.len() <= dir_segs.len() {
                    return true;
                }
                let matches = key_segs[..dir_segs.len()]
                    .iter()
                    .zip(dir_segs.iter())
                    .all(|(a, b)| a == b);
                !matches
            });
        }
    }

    /// Renames a single indexed note while preserving its indexed lines.
    pub fn rename_note(&mut self, old_rel_path: &str, new_rel_path: &str) {
        self.rename_note_matching(old_rel_path, new_rel_path, cfg!(windows));
    }

    /// Renames a single indexed note, optionally matching `old_rel_path` case-insensitively.
    pub fn rename_note_matching(
        &mut self,
        old_rel_path: &str,
        new_rel_path: &str,
        case_insensitive: bool,
    ) {
        let old_norm = normalize_separators(old_rel_path);
        let matched_key = if !case_insensitive {
            self.notes.contains_key(&old_norm).then_some(old_norm)
        } else {
            let old_lower = old_norm.to_lowercase();
            self.notes
                .iter()
                .find(|(_, note)| note.rel_path_lower == old_lower)
                .map(|(k, _)| k.clone())
        };
        if let Some(key) = matched_key {
            if let Some(existing) = self.notes.remove(&key) {
                let markdown = existing.lines.join("\n");
                self.upsert_note(new_rel_path, &markdown);
            }
        }
    }

    /// Renames all indexed notes under `old_dir` to `new_dir`.
    pub fn rename_folder(&mut self, old_dir: &str, new_dir: &str) {
        self.rename_folder_matching(old_dir, new_dir, cfg!(windows));
    }

    /// Renames all indexed notes under `old_dir` to `new_dir`, optionally matching
    /// folder segments case-insensitively.
    pub fn rename_folder_matching(
        &mut self,
        old_dir: &str,
        new_dir: &str,
        case_insensitive: bool,
    ) {
        let old_clean = normalize_separators(old_dir);
        let old_clean = old_clean.trim_end_matches('/');
        let new_clean = normalize_separators(new_dir);
        let new_clean = new_clean.trim_end_matches('/');
        if old_clean.is_empty() || new_clean.is_empty() {
            return;
        }
        let old_segs_exact: Vec<&str> = old_clean.split('/').collect();
        let old_segs_lower: Vec<String> = old_segs_exact.iter().map(|s| s.to_lowercase()).collect();

        let keys_to_move: Vec<(String, String)> = self
            .notes
            .iter()
            .filter_map(|(key, note)| {
                let key_segs: Vec<&str> = key.split('/').collect();
                if key_segs.len() <= old_segs_exact.len() {
                    return None;
                }
                let matches = if case_insensitive {
                    let lower_segs: Vec<&str> = note.rel_path_lower.split('/').collect();
                    lower_segs.len() == key_segs.len()
                        && lower_segs[..old_segs_lower.len()]
                            .iter()
                            .zip(old_segs_lower.iter())
                            .all(|(a, b)| *a == b.as_str())
                } else {
                    key_segs[..old_segs_exact.len()]
                        .iter()
                        .zip(old_segs_exact.iter())
                        .all(|(a, b)| a == b)
                };
                if matches {
                    let suffix = key_segs[old_segs_exact.len()..].join("/");
                    Some((key.clone(), suffix))
                } else {
                    None
                }
            })
            .collect();

        for (old_key, suffix) in keys_to_move {
            if let Some(entry) = self.notes.remove(&old_key) {
                let new_key = format!("{new_clean}/{suffix}");
                let markdown = entry.lines.join("\n");
                self.upsert_note(&new_key, &markdown);
            }
        }
    }

    /// Case-insensitive UTF-8 search across indexed notes.
    ///
    /// Ranking:
    /// 1. Exact title match (300)
    /// 2. Title prefix match (200)
    /// 3. Substring title or relative path match (100)
    /// 4. First matching body line (10, 1-based `line_number`)
    ///
    /// Returns at most 50 `SearchHit`s (truncated AFTER sorting).
    pub fn search_vault(&self, query: &str) -> Vec<SearchHit> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        let needle = trimmed.to_lowercase();

        let mut ranked: Vec<(u16, &str, &str, SearchHit)> = Vec::new();

        for note in self.notes.values() {
            let title_score = if note.title_lower == needle {
                Some(300u16)
            } else if note.title_lower.starts_with(&needle) {
                Some(200u16)
            } else if note.title_lower.contains(&needle) || note.rel_path_lower.contains(&needle) {
                Some(100u16)
            } else {
                None
            };

            if let Some(score) = title_score {
                let first_line = note
                    .lines
                    .iter()
                    .map(|l| l.trim())
                    .find(|l| !l.is_empty());
                let snippet = match first_line {
                    Some(line) => extract_snippet(line, None, MAX_SNIPPET_CHARS),
                    None => note.title.clone(),
                };
                ranked.push((
                    score,
                    &note.title_lower,
                    &note.rel_path,
                    SearchHit {
                        rel_path: note.rel_path.clone(),
                        title: note.title.clone(),
                        snippet,
                        line_number: None,
                    },
                ));
                continue;
            }

            if let Some((idx, line)) = note
                .lines
                .iter()
                .enumerate()
                .find(|(idx, _)| note.lines_lower[*idx].contains(&needle))
            {
                let snippet = extract_snippet(line, Some(&needle), MAX_SNIPPET_CHARS);
                ranked.push((
                    10,
                    &note.title_lower,
                    &note.rel_path,
                    SearchHit {
                        rel_path: note.rel_path.clone(),
                        title: note.title.clone(),
                        snippet,
                        line_number: Some((idx + 1) as u32),
                    },
                ));
            }
        }

        ranked.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.cmp(b.1))
                .then_with(|| a.2.cmp(b.2))
        });
        ranked.truncate(MAX_SEARCH_HITS);
        ranked.into_iter().map(|(_, _, _, hit)| hit).collect()
    }

    /// Returns wikilink target strings:
    /// - Short note names (`"Limites"`) when unique across the Vault (case-insensitive stem check).
    /// - Relative paths without `.md` (`"Calculo-I/Aula01"`, `"Fisica/Aula01"`) when homonyms exist.
    pub fn list_wikilink_targets(&self) -> Vec<String> {
        let mut stem_counts: HashMap<&str, usize> = HashMap::new();
        for note in self.notes.values() {
            *stem_counts.entry(note.title_lower.as_str()).or_insert(0) += 1;
        }

        let mut targets: Vec<String> = self
            .notes
            .values()
            .map(|note| {
                if stem_counts.get(note.title_lower.as_str()).copied().unwrap_or(0) > 1 {
                    strip_md_suffix(&note.rel_path).to_string()
                } else {
                    note.title.clone()
                }
            })
            .collect();

        targets.sort_by(|a, b| {
            a.to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b))
        });
        targets
    }

    /// Resolves a wikilink target (e.g. `"Limites"`, `"Calculo-I/Limites"`, or `"[[Limites|alias]]"`)
    /// to its vault-relative `.md` path if present in the index.
    pub fn resolve_wikilink(&self, target: &str) -> Option<String> {
        let clean = target
            .trim()
            .trim_start_matches("[[")
            .trim_end_matches("]]");
        let clean = clean.split('|').next().unwrap_or(clean);
        let clean = clean.split('#').next().unwrap_or(clean).trim();
        if clean.is_empty() {
            return None;
        }
        let norm = normalize_separators(clean);
        let no_md = strip_md_suffix(&norm);
        let no_md_lower = no_md.to_lowercase();

        // 1. Exact relative path match (without .md)
        if let Some(note) = self
            .notes
            .values()
            .find(|n| strip_md_suffix(&n.rel_path) == no_md)
        {
            return Some(note.rel_path.clone());
        }

        // 2. Case-insensitive relative path match
        if let Some(note) = self
            .notes
            .values()
            .find(|n| strip_md_suffix(&n.rel_path).to_lowercase() == no_md_lower)
        {
            return Some(note.rel_path.clone());
        }

        // 3. Short stem match when target has no '/'
        if !no_md.contains('/') {
            if let Some(note) = self.notes.values().find(|n| n.title == no_md) {
                return Some(note.rel_path.clone());
            }
            if let Some(note) = self.notes.values().find(|n| n.title_lower == no_md_lower) {
                return Some(note.rel_path.clone());
            }
        }

        None
    }
}

fn normalize_separators(path: &str) -> String {
    path.trim().replace('\\', "/")
}

fn strip_md_suffix(path: &str) -> &str {
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        &path[..bytes.len() - 3]
    } else {
        path
    }
}

fn extract_title(rel_path: &str) -> String {
    let file_name = rel_path.rsplit('/').next().unwrap_or(rel_path);
    strip_md_suffix(file_name).to_string()
}

/// Linear-time `O(N)` mapping from a case-insensitive substring match in `trimmed`
/// back to its originating character index in `trimmed`, safe across multi-byte
/// UTF-8, Greek final sigma (`Σ` -> `ς`), and Unicode lowercase expansions (e.g. `'İ'` -> `"i\u{307}"`).
fn find_match_char_idx(trimmed: &str, needle_lower: &str) -> usize {
    if needle_lower.is_empty() {
        return 0;
    }

    let trimmed_lower = trimmed.to_lowercase();
    let Some(match_byte) = trimmed_lower.find(needle_lower) else {
        return 0;
    };

    let mut lower_bytes = 0usize;
    for (orig_char_idx, ch) in trimmed.chars().enumerate() {
        let step: usize = if ch == 'Σ' {
            // Rust `str::to_lowercase()` maps word-final 'Σ' to 'ς' and non-final 'Σ' to 'σ';
            // both are 2 UTF-8 bytes.
            'ς'.len_utf8()
        } else {
            ch.to_lowercase().map(char::len_utf8).sum()
        };
        if match_byte < lower_bytes + step {
            return orig_char_idx;
        }
        lower_bytes += step;
    }

    0
}

/// UTF-8 char-boundary-safe snippet extraction in `O(N)` with optional match centering.
fn extract_snippet(line: &str, needle_lower: Option<&str>, max_chars: usize) -> String {
    let trimmed = line.trim();
    if trimmed.is_empty() || max_chars == 0 {
        return String::new();
    }

    if needle_lower.is_none() {
        let mut iter = trimmed.char_indices();
        if let Some((end_byte, _)) = iter.nth(max_chars) {
            return format!("{}...", trimmed[..end_byte].trim());
        }
        return trimmed.to_string();
    }

    let char_indices: Vec<usize> = trimmed.char_indices().map(|(idx, _)| idx).collect();
    let total_chars = char_indices.len();
    if total_chars <= max_chars {
        return trimmed.to_string();
    }

    let match_char_idx = needle_lower
        .map(|needle| find_match_char_idx(trimmed, needle))
        .unwrap_or(0);

    let half = max_chars / 3;
    let start_char = match_char_idx.saturating_sub(half);
    let end_char = (start_char + max_chars).min(total_chars);
    let start_char = if end_char == total_chars {
        total_chars.saturating_sub(max_chars)
    } else {
        start_char
    };

    let start_byte = char_indices[start_char];
    let end_byte = if end_char < total_chars {
        char_indices[end_char]
    } else {
        trimmed.len()
    };

    let mut out = String::new();
    if start_char > 0 {
        out.push_str("...");
    }
    out.push_str(trimmed[start_byte..end_byte].trim());
    if end_char < total_chars {
        out.push_str("...");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn u12_wikilink_targets_short_names_and_homonym_disambiguation() {
        let mut index = SearchIndex::new();
        index.upsert_note("Boas-Vindas.md", "# Boas-Vindas");
        index.upsert_note("Calculo-I/Limites.md", "# Limites");
        index.upsert_note("intro.md", "Root intro");
        index.upsert_note("math/intro.md", "Math intro");
        index.upsert_note("a/Resumo.md", "Resumo A");
        index.upsert_note("b/resumo.md", "Resumo B");

        let targets = index.list_wikilink_targets();
        assert_eq!(
            targets,
            vec![
                "a/Resumo",
                "b/resumo",
                "Boas-Vindas",
                "intro",
                "Limites",
                "math/intro",
            ]
        );
        assert_eq!(
            index.resolve_wikilink("Limites"),
            Some("Calculo-I/Limites.md".to_string())
        );
        assert_eq!(
            index.resolve_wikilink("[[math/intro|Introdução]]"),
            Some("math/intro.md".to_string())
        );
    }

    #[test]
    fn u13_wikilink_targets_update_incrementally_on_rename_and_delete() {
        let mut index = SearchIndex::new();
        index.upsert_note("a/Nota.md", "A");
        index.upsert_note("b/Nota.md", "B");
        assert_eq!(index.list_wikilink_targets(), vec!["a/Nota", "b/Nota"]);

        index.remove_note("a/Nota.md");
        assert_eq!(index.list_wikilink_targets(), vec!["Nota"]);

        index.upsert_note("a/Nota.md", "A again");
        assert_eq!(index.list_wikilink_targets(), vec!["a/Nota", "b/Nota"]);

        index.rename_note("a/Nota.md", "a/Outra.md");
        assert_eq!(index.list_wikilink_targets(), vec!["Nota", "Outra"]);
    }

    #[test]
    fn u14_search_vault_empty_whitespace_and_utf8_case_insensitivity() {
        let mut index = SearchIndex::new();
        let long_utf8 = format!(
            "{} CÁLCULO avançado com émojis 🧪 e áéíóú {}",
            "á".repeat(120),
            "ç".repeat(120)
        );
        index.upsert_note("Notas/Cálculo.md", "Resumo de CÁLCULO diferencial");

        assert!(index.search_vault("").is_empty());
        assert!(index.search_vault("   \t\n  ").is_empty());

        let hits = index.search_vault("CÁLCULO");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Cálculo");
        assert!(hits[0].line_number.is_none());
        assert!(hits[0].snippet.contains("CÁLCULO"));

        index.upsert_note("Notas/Geral.md", &format!("Introdução\n{long_utf8}"));
        let body_hits = index.search_vault("avançado");
        assert_eq!(body_hits.len(), 1);
        assert_eq!(body_hits[0].rel_path, "Notas/Geral.md");
        assert_eq!(body_hits[0].line_number, Some(2));
        assert!(body_hits[0].snippet.contains("avançado"));
    }

    #[test]
    fn u15_search_vault_ranking_title_over_body_and_1_based_line_numbers() {
        let mut index = SearchIndex::new();
        index.upsert_note("BodyOnly.md", "linha 1\nlinha 2\n   termo limite aqui   \nlinha 4");
        index.upsert_note("Sub/MeuLimiteExtra.md", "Sem match no corpo");
        index.upsert_note("Sub/Limites.md", "Primeira linha não vazia");
        index.upsert_note("Calculo/Limite.md", "Definição formal");

        let hits = index.search_vault("limite");
        assert_eq!(hits.len(), 4);

        // 1. Exact title match ("Limite")
        assert_eq!(hits[0].title, "Limite");
        assert_eq!(hits[0].line_number, None);
        assert_eq!(hits[0].snippet, "Definição formal");

        // 2. Prefix title match ("Limites")
        assert_eq!(hits[1].title, "Limites");
        assert_eq!(hits[1].line_number, None);

        // 3. Substring title match ("MeuLimiteExtra")
        assert_eq!(hits[2].title, "MeuLimiteExtra");
        assert_eq!(hits[2].line_number, None);

        // 4. Body line match ("BodyOnly" line 3)
        assert_eq!(hits[3].title, "BodyOnly");
        assert_eq!(hits[3].line_number, Some(3));
        assert_eq!(hits[3].snippet, "termo limite aqui");
    }

    #[test]
    fn u16_search_vault_50_hit_cap_preserves_top_ranked_title_hits() {
        let mut index = SearchIndex::new();
        for i in 0..60 {
            let path = format!("Folder/Note_{i:02}.md");
            index.upsert_note(&path, "conteudo com palavra alvo no corpo");
        }
        // Insert exact title match last alphabetically ("Z..." or matching "alvo")
        index.upsert_note("ZFolder/alvo.md", "Sem o termo no corpo");

        let hits = index.search_vault("alvo");
        assert_eq!(hits.len(), 50);
        assert_eq!(hits[0].rel_path, "ZFolder/alvo.md");
        assert_eq!(hits[0].title, "alvo");
        assert_eq!(hits[0].line_number, None);
    }

    #[test]
    fn utf8_non_md_wikilinks_and_upsert_never_panic() {
        let mut index = SearchIndex::new();
        for weird in ["éé", "Ação!", "a🧪", "café.1", "🦀"] {
            assert_eq!(index.resolve_wikilink(&format!("[[{weird}]]")), None);
            index.upsert_note(weird, &format!("Body for {weird}"));
        }
        assert_eq!(index.resolve_wikilink("[[éé]]"), Some("éé".to_string()));
        assert_eq!(index.resolve_wikilink("[[café.1]]"), Some("café.1".to_string()));
        assert!(!index.list_wikilink_targets().is_empty());
    }

    #[test]
    fn non_ascii_case_insensitive_remove_and_rename_matching() {
        let mut index = SearchIndex::new();
        index.upsert_note("Álgebra/Árvore.md", "# Árvore");
        index.upsert_note("Álgebra/Sub/Equação.md", "# Equação");
        index.upsert_note("ÁlgebraLinear/Matriz.md", "# Matriz");

        index.remove_note_matching("álgebra/árvore.md", true);
        assert_eq!(index.len(), 2);

        index.rename_folder_matching("álgebra", "Geometria", true);
        assert_eq!(
            index.resolve_wikilink("Geometria/Sub/Equação"),
            Some("Geometria/Sub/Equação.md".to_string())
        );
        assert_eq!(
            index.resolve_wikilink("ÁlgebraLinear/Matriz"),
            Some("ÁlgebraLinear/Matriz.md".to_string())
        );

        index.remove_prefix_matching("geometria", true);
        assert_eq!(index.len(), 1);
        assert_eq!(index.list_wikilink_targets(), vec!["Matriz"]);
    }

    #[test]
    fn long_100kb_single_line_snippet_extraction_is_linear_and_utf8_safe() {
        let mut index = SearchIndex::new();
        let line = format!("{}İ{} TARGET_END tail", "a".repeat(100_000), "é".repeat(50));
        index.upsert_note("LongLine.md", &line);

        let start = std::time::Instant::now();
        let hits = index.search_vault("target_end");
        let elapsed = start.elapsed();

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line_number, Some(1));
        assert!(hits[0].snippet.contains("TARGET_END"));
        assert!(
            elapsed < std::time::Duration::from_millis(500),
            "expected linear-time search, took {elapsed:?}"
        );
    }

    #[test]
    fn greek_final_sigma_snippet_centers_around_match() {
        let mut index = SearchIndex::new();
        let line = format!("{} ΤΕΛΟΣ {}", "α".repeat(300), "ω".repeat(300));
        index.upsert_note("Greek.md", &line);

        let hits = index.search_vault("τελος");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].line_number, Some(1));
        assert!(
            hits[0].snippet.contains("ΤΕΛΟΣ"),
            "expected snippet centered around ΤΕΛΟΣ, got {:?}",
            hits[0].snippet
        );
    }
}
