# search

## Overview
Provides an in-memory, UTF-8 case-insensitive Markdown note index (`SearchIndex`) supporting incremental note and folder CRUD updates, ranked full-text and title/path vault search with centered snippets, and Obsidian-compatible wikilink autocomplete and resolution.

## Interface
- Module exports: `pub mod index`, `pub use index::SearchIndex` — `[mod.rs:index]`, `[mod.rs:SearchIndex]`
- `SearchIndex` (derives `Debug`, `Clone`, `Default`) — `[index.rs:SearchIndex]`
- Lifecycle & inspection: `new() -> Self`, `clear(&mut self)`, `len(&self) -> usize`, `is_empty(&self) -> bool` — `[index.rs:SearchIndex::new]`, `[index.rs:SearchIndex::clear]`, `[index.rs:SearchIndex::len]`, `[index.rs:SearchIndex::is_empty]`
- Incremental CRUD mutations:
  - `upsert_note(&mut self, rel_path: &str, markdown: &str)` — `[index.rs:SearchIndex::upsert_note]`
  - `remove_note(&mut self, rel_path: &str)` and `remove_note_matching(&mut self, rel_path: &str, case_insensitive: bool)` — `[index.rs:SearchIndex::remove_note]`, `[index.rs:SearchIndex::remove_note_matching]`
  - `pub(crate) fn remove_notes_where<F>(&mut self, should_remove: F)` — `[index.rs:SearchIndex::remove_notes_where]`
  - `remove_prefix(&mut self, dir_rel_path: &str)` and `remove_prefix_matching(&mut self, dir_rel_path: &str, case_insensitive: bool)` — `[index.rs:SearchIndex::remove_prefix]`, `[index.rs:SearchIndex::remove_prefix_matching]`
  - `rename_note(&mut self, old_rel_path: &str, new_rel_path: &str)` and `rename_note_matching(&mut self, old_rel_path: &str, new_rel_path: &str, case_insensitive: bool)` — `[index.rs:SearchIndex::rename_note]`, `[index.rs:SearchIndex::rename_note_matching]`
  - `rename_folder(&mut self, old_dir: &str, new_dir: &str)` and `rename_folder_matching(&mut self, old_dir: &str, new_dir: &str, case_insensitive: bool)` — `[index.rs:SearchIndex::rename_folder]`, `[index.rs:SearchIndex::rename_folder_matching]`
- Query & wikilinks:
  - `search_vault(&self, query: &str) -> Vec<crate::types::SearchHit>` — `[index.rs:SearchIndex::search_vault]`
  - `list_wikilink_targets(&self) -> Vec<String>` — `[index.rs:SearchIndex::list_wikilink_targets]`
  - `resolve_wikilink(&self, target: &str) -> Option<String>` — `[index.rs:SearchIndex::resolve_wikilink]`

## Invariants
- Paths are trimmed and `\` separators are normalized to `/` before indexing, lookup, removal, or wikilink resolution; empty normalized paths are ignored by `upsert_note` — `[index.rs:normalize_separators]`, `[index.rs:SearchIndex::upsert_note]`.
- A note's title is the final `/` segment with any trailing ASCII case-insensitive `.md` suffix stripped — `[index.rs:extract_title]`, `[index.rs:strip_md_suffix]`.
- Folder removal and rename strip trailing `/`, no-op on empty paths, and match on full `/` path segments with strictly more segments in the note key than the directory (`key_segs.len() > dir_segs.len()`) so sibling folders sharing a string prefix are never matched — `[index.rs:SearchIndex::remove_prefix_matching]`, `[index.rs:SearchIndex::rename_folder_matching]`.
- `remove_note` and `remove_prefix` default to `case_insensitive = false`, whereas `rename_note` and `rename_folder` default to `cfg!(windows)` — `[index.rs:SearchIndex::remove_note]`, `[index.rs:SearchIndex::remove_prefix]`, `[index.rs:SearchIndex::rename_note]`, `[index.rs:SearchIndex::rename_folder]`.
- `search_vault` returns an empty `Vec` for empty/whitespace-only queries, matches case-insensitively across UTF-8 (`to_lowercase()`), emits at most one `SearchHit` per note scored by exact title (`300`), title prefix (`200`), title/path substring (`100`, `line_number: None`), or first matching body line (`10`, 1-based `line_number`), sorts by `(score DESC, title_lower ASC, rel_path ASC)`, and caps output at `MAX_SEARCH_HITS` (`50`) — `[index.rs:SearchIndex::search_vault]`, `[index.rs:MAX_SEARCH_HITS]`.
- Snippets are capped at `MAX_SNIPPET_CHARS` (`160`) Unicode scalar values on valid UTF-8 boundaries, centering body matches around the first match with `...` ellipses and handling multi-byte UTF-8 and Unicode lowercase expansions without slicing invalid boundaries — `[index.rs:MAX_SNIPPET_CHARS]`, `[index.rs:extract_snippet]`, `[index.rs:find_match_char_idx]`.
- `list_wikilink_targets` emits the short `title` when `title_lower` is unique across the index and `rel_path` without `.md` when case-insensitive homonyms exist, sorted by `(target.to_lowercase(), target)` — `[index.rs:SearchIndex::list_wikilink_targets]`.
- `resolve_wikilink` strips `[[`/`]]`, `|alias`, and `#heading`, normalizes separators, strips `.md`, and resolves in deterministic `BTreeMap` priority order: (1) exact relative path without `.md`, (2) case-insensitive relative path without `.md`, and when target contains no `/`: (3) exact `title`, (4) case-insensitive `title_lower` — `[index.rs:SearchIndex::resolve_wikilink]`.

## Side Effects
- Mutates the in-memory `SearchIndex.notes` `BTreeMap` across `clear`, `upsert_note`, `remove_note`, `remove_note_matching`, `remove_notes_where`, `remove_prefix`, `remove_prefix_matching`, `rename_note`, `rename_note_matching`, `rename_folder`, and `rename_folder_matching` (renames re-insert via `upsert_note`, overwriting any colliding destination key) — `[index.rs:SearchIndex::clear]`, `[index.rs:SearchIndex::upsert_note]`, `[index.rs:SearchIndex::remove_note_matching]`, `[index.rs:SearchIndex::remove_notes_where]`, `[index.rs:SearchIndex::remove_prefix_matching]`, `[index.rs:SearchIndex::rename_note_matching]`, `[index.rs:SearchIndex::rename_folder_matching]`.
- Performs no disk I/O, network I/O, or internal locking.

## Verification
- Run: `cargo test --manifest-path src-tauri/Cargo.toml`
