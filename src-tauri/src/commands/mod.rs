use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, MutexGuard};

use uuid::Uuid;

use crate::inference::InferenceManager;
use crate::models::{ModelManager, TauriProgressSink};
use crate::types::{
    AppConfig, ConversionRequest, ConversionResponse, ModelBundleStatus, NotePayload, NoteSidecar,
    SearchHit, VaultNode, WorkspaceState,
};
use crate::vault::{VaultManager, VaultState};

/// Shared application state managed by Tauri across all IPC commands.
pub struct AppState {
    pub vault: VaultState,
    pub models: ModelManager,
    pub inference: InferenceManager,
    pub app_config_path: PathBuf,
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

impl AppState {
    pub fn new() -> Self {
        let models = ModelManager::new();
        let inference = InferenceManager::new(models.models_v1_dir());
        Self {
            vault: VaultState::default(),
            models,
            inference,
            app_config_path: resolve_app_config_path(),
        }
    }

    pub fn with_paths(models: ModelManager, inference: InferenceManager, app_config_path: PathBuf) -> Self {
        Self {
            vault: VaultState::default(),
            models,
            inference,
            app_config_path,
        }
    }
}

/// Resolves `%LOCALAPPDATA%\InkMD\app_config.json` (or `INKMD_APP_CONFIG_PATH` override).
pub fn resolve_app_config_path() -> PathBuf {
    if let Ok(override_path) = std::env::var("INKMD_APP_CONFIG_PATH") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        if !local_app_data.is_empty() {
            return PathBuf::from(local_app_data)
                .join("InkMD")
                .join("app_config.json");
        }
    }

    if let Some(user_profile) = std::env::var_os("USERPROFILE") {
        if !user_profile.is_empty() {
            return PathBuf::from(user_profile)
                .join("AppData")
                .join("Local")
                .join("InkMD")
                .join("app_config.json");
        }
    }

    if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("InkMD").join("app_config.json");
        }
    }

    if let Some(home) = std::env::var_os("HOME") {
        if !home.is_empty() {
            return PathBuf::from(home)
                .join(".config")
                .join("InkMD")
                .join("app_config.json");
        }
    }

    PathBuf::from(".inkmd_app_config.json")
}

fn lock_vault<'a>(state: &'a AppState) -> Result<MutexGuard<'a, VaultManager>, String> {
    state
        .vault
        .0
        .lock()
        .map_err(|_| "Erro interno: estado do Vault bloqueado por falha anterior.".to_string())
}

fn atomic_write_json_file<T: serde::Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)
        .map_err(|e| format!("Falha ao criar diretório de configuração: {e}"))?;

    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| format!("Falha ao serializar configuração JSON: {e}"))?;

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.json");
    let tmp_path = parent.join(format!(".{file_name}.{}.tmp", Uuid::new_v4()));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Falha ao gravar arquivo '{}': {err}", path.display()));
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        if path.exists() {
            let _ = fs::remove_file(path);
            if let Err(retry_err) = fs::rename(&tmp_path, path) {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!(
                    "Falha ao finalizar gravação de '{}': {retry_err}",
                    path.display()
                ));
            }
        } else {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "Falha ao mover arquivo temporário para '{}': {err}",
                path.display()
            ));
        }
    }

    Ok(())
}

fn backup_corrupt_json_file(path: &Path) {
    let mut bak = path.as_os_str().to_os_string();
    bak.push(".bak");
    let bak_path = PathBuf::from(bak);
    let _ = fs::copy(path, bak_path);
}

fn read_app_config_from(path: &Path) -> Result<AppConfig, String> {
    if !path.exists() {
        return Ok(AppConfig::default());
    }
    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Falha ao ler configuração do app: {e}"))?;
    match serde_json::from_str::<AppConfig>(&raw) {
        Ok(cfg) => Ok(cfg),
        Err(err) => {
            eprintln!(
                "[inkmd:config] app_config.json inválido ({err}); criando backup .bak"
            );
            backup_corrupt_json_file(path);
            Ok(AppConfig::default())
        }
    }
}

fn sanitize_workspace_state(mut ws: WorkspaceState) -> WorkspaceState {
    if !matches!(ws.view_mode.as_str(), "canvas" | "split" | "editor") {
        ws.view_mode = "split".to_string();
    }
    if !ws.split_ratio.is_finite() {
        ws.split_ratio = 0.5;
    } else {
        ws.split_ratio = ws.split_ratio.clamp(0.2, 0.8);
    }
    if !matches!(ws.theme.as_str(), "light" | "dark") {
        ws.theme = "light".to_string();
    }
    ws
}

fn read_workspace_state_for_root(vault_root: &Path) -> Result<WorkspaceState, String> {
    let ws_path = vault_root.join(".inkmd").join("workspace.json");
    if !ws_path.exists() {
        return Ok(WorkspaceState::default());
    }
    let raw = fs::read_to_string(&ws_path)
        .map_err(|e| format!("Falha ao ler estado do workspace: {e}"))?;
    match serde_json::from_str::<WorkspaceState>(&raw) {
        Ok(ws) => Ok(sanitize_workspace_state(ws)),
        Err(err) => {
            eprintln!(
                "[inkmd:workspace] workspace.json inválido ({err}); criando backup .bak"
            );
            backup_corrupt_json_file(&ws_path);
            Ok(WorkspaceState::default())
        }
    }
}

fn write_workspace_state_for_root(
    vault_root: &Path,
    workspace: WorkspaceState,
) -> Result<(), String> {
    let ws_path = vault_root.join(".inkmd").join("workspace.json");
    let clean = sanitize_workspace_state(workspace);
    atomic_write_json_file(&ws_path, &clean)
}

#[tauri::command]
pub async fn open_vault(
    state: tauri::State<'_, AppState>,
    vault_path: String,
) -> Result<Vec<VaultNode>, String> {
    let tree = {
        let mut vault = lock_vault(&state)?;
        vault.open_vault(&vault_path).map_err(|e| e.to_string())?
    };

    // Best-effort persistence of last opened vault in app_config.json.
    let mut cfg = read_app_config_from(&state.app_config_path).unwrap_or_default();
    cfg.last_vault_path = Some(vault_path);
    let _ = atomic_write_json_file(&state.app_config_path, &cfg);

    Ok(tree)
}

#[tauri::command]
pub async fn load_note(
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<NotePayload, String> {
    let vault = lock_vault(&state)?;
    vault.load_note(&rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_markdown(
    state: tauri::State<'_, AppState>,
    rel_path: String,
    markdown: String,
) -> Result<(), String> {
    let mut vault = lock_vault(&state)?;
    vault
        .save_markdown(&rel_path, &markdown)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_sidecar(
    state: tauri::State<'_, AppState>,
    rel_path: String,
    sidecar: NoteSidecar,
) -> Result<(), String> {
    let vault = lock_vault(&state)?;
    vault
        .save_sidecar(&rel_path, sidecar)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_note(
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<NotePayload, String> {
    let mut vault = lock_vault(&state)?;
    vault.create_note(&rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_folder(
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<(), String> {
    let vault = lock_vault(&state)?;
    vault.create_folder(&rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn rename_entry(
    state: tauri::State<'_, AppState>,
    old_rel_path: String,
    new_rel_path: String,
) -> Result<(), String> {
    let mut vault = lock_vault(&state)?;
    vault
        .rename_entry(&old_rel_path, &new_rel_path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_entry(
    state: tauri::State<'_, AppState>,
    rel_path: String,
) -> Result<(), String> {
    let mut vault = lock_vault(&state)?;
    vault.delete_entry(&rel_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_vault(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchHit>, String> {
    let vault = lock_vault(&state)?;
    vault.search_vault(&query).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_wikilink_targets(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let vault = lock_vault(&state)?;
    vault.list_wikilink_targets().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_svg_asset(
    state: tauri::State<'_, AppState>,
    note_rel_path: String,
    svg_content: String,
) -> Result<String, String> {
    let vault = lock_vault(&state)?;
    vault
        .save_svg_asset(&note_rel_path, &svg_content)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_model_status(
    state: tauri::State<'_, AppState>,
) -> Result<ModelBundleStatus, String> {
    Ok(state
        .models
        .get_model_status(state.inference.execution_provider()))
}

#[tauri::command]
pub async fn download_models(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<ModelBundleStatus, String> {
    let sink = TauriProgressSink(app);
    let status = state
        .models
        .download_models(&sink, state.inference.execution_provider())
        .await
        .map_err(|e| e.to_string())?;
    state.inference.invalidate_sessions();
    Ok(status)
}

#[tauri::command]
pub async fn import_offline_model_pack(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    zip_path: String,
) -> Result<ModelBundleStatus, String> {
    let trimmed = zip_path.trim();
    if trimmed.is_empty() {
        return Err("Caminho do pacote .zip inválido.".to_string());
    }
    let sink = Arc::new(TauriProgressSink(app));
    let status = state
        .models
        .import_offline_model_pack(
            Path::new(trimmed),
            sink,
            state.inference.execution_provider(),
        )
        .await
        .map_err(|e| e.to_string())?;
    state.inference.invalidate_sessions();
    Ok(status)
}

#[tauri::command]
pub async fn transcribe_strokes(
    state: tauri::State<'_, AppState>,
    request: ConversionRequest,
) -> Result<ConversionResponse, String> {
    state
        .inference
        .transcribe_async(request)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cancel_transcription(
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    state.inference.cancel_active_conversion();
    Ok(())
}

#[tauri::command]
pub async fn load_app_config(
    state: tauri::State<'_, AppState>,
) -> Result<AppConfig, String> {
    read_app_config_from(&state.app_config_path)
}

#[tauri::command]
pub async fn save_app_config(
    state: tauri::State<'_, AppState>,
    config: AppConfig,
) -> Result<(), String> {
    atomic_write_json_file(&state.app_config_path, &config)
}

#[tauri::command]
pub async fn load_workspace_state(
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceState, String> {
    let vault_root = {
        let vault = lock_vault(&state)?;
        vault.vault_root().map(Path::to_path_buf)
    };
    let Some(root) = vault_root else {
        return Ok(WorkspaceState::default());
    };
    read_workspace_state_for_root(&root)
}

#[tauri::command]
pub async fn save_workspace_state(
    state: tauri::State<'_, AppState>,
    workspace: WorkspaceState,
) -> Result<(), String> {
    let vault_root = {
        let vault = lock_vault(&state)?;
        vault.vault_root().map(Path::to_path_buf)
    };
    let Some(root) = vault_root else {
        return Ok(());
    };
    write_workspace_state_for_root(&root, workspace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inference::MockDeterministicEngine;
    use crate::types::{ConversionKind, PenColorRole, Stroke, StrokePoint, StrokeTool};
    use tempfile::TempDir;

    fn sample_pen_stroke() -> Stroke {
        Stroke {
            id: "s-1".to_string(),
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
                    x: 90.0,
                    y: 45.0,
                    pressure: 0.8,
                    t: 15.0,
                },
            ],
            bbox: [10.0, 20.0, 90.0, 45.0],
            converted: false,
        }
    }

    #[tokio::test]
    async fn full_backend_e2e_flow_keeps_markdown_clean_and_persists_session() {
        let tmp = TempDir::new().unwrap();
        let vault_dir = tmp.path().join("MeuVault");
        std::fs::create_dir_all(&vault_dir).unwrap();
        let models_dir = tmp.path().join("models");
        let app_cfg_path = tmp.path().join("InkMD").join("app_config.json");

        let models = ModelManager::with_root(models_dir);
        let inference = InferenceManager::with_engine(Arc::new(MockDeterministicEngine));
        let state = AppState::with_paths(models, inference, app_cfg_path.clone());

        // 1. Open vault & save app_config
        {
            let mut vault = lock_vault(&state).unwrap();
            let tree = vault.open_vault(vault_dir.to_str().unwrap()).unwrap();
            assert!(tree.is_empty());
        }
        atomic_write_json_file(
            &state.app_config_path,
            &AppConfig {
                last_vault_path: Some(vault_dir.to_string_lossy().to_string()),
                allow_mouse_drawing: Some(true),
                model_version: None,
            },
        )
        .unwrap();

        // 2. Create note, write sidecar + transcribe text & math + save SVG asset
        {
            let mut vault = lock_vault(&state).unwrap();
            vault.create_note("Calculo/Derivadas.md").unwrap();
        }

        let text_resp = state
            .inference
            .transcribe_async(ConversionRequest {
                note_rel_path: "Calculo/Derivadas.md".to_string(),
                kind: ConversionKind::Text,
                strokes: vec![sample_pen_stroke()],
            })
            .await
            .unwrap();
        assert!(!text_resp.formatted_markdown.is_empty());

        let math_resp = state
            .inference
            .transcribe_async(ConversionRequest {
                note_rel_path: "Calculo/Derivadas.md".to_string(),
                kind: ConversionKind::MathBlock,
                strokes: vec![sample_pen_stroke()],
            })
            .await
            .unwrap();
        assert!(math_resp.formatted_markdown.contains("$$"));

        let svg_embed = {
            let vault = lock_vault(&state).unwrap();
            vault
                .save_svg_asset(
                    "Calculo/Derivadas.md",
                    r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path fill="currentColor" d="M0 0h10v10z"/></svg>"##,
                )
                .unwrap()
        };
        assert!(svg_embed.starts_with("![[assets/") && svg_embed.ends_with(".svg]]"));

        let final_md = format!(
            "# Derivadas\n\n{}\n\n{}\n\n{}\n",
            text_resp.formatted_markdown, math_resp.formatted_markdown, svg_embed
        );
        {
            let mut vault = lock_vault(&state).unwrap();
            vault
                .save_markdown("Calculo/Derivadas.md", &final_md)
                .unwrap();

            let mut sidecar = NoteSidecar::default_for("Calculo/Derivadas.md");
            let mut stroke = sample_pen_stroke();
            stroke.converted = true;
            sidecar.strokes.push(stroke);
            vault
                .save_sidecar("Calculo/Derivadas.md", sidecar)
                .unwrap();
        }

        // 3. Search & wikilink targets
        {
            let vault = lock_vault(&state).unwrap();
            let hits = vault.search_vault("Derivadas").unwrap();
            assert_eq!(hits.len(), 1);
            let targets = vault.list_wikilink_targets().unwrap();
            assert_eq!(targets, vec!["Derivadas".to_string()]);
        }

        // 4. Persist workspace.json inside .inkmd/
        write_workspace_state_for_root(
            &vault_dir,
            WorkspaceState {
                last_note_rel_path: Some("Calculo/Derivadas.md".to_string()),
                view_mode: "split".to_string(),
                split_ratio: 0.65,
                theme: "dark".to_string(),
                highlight_converted: true,
            },
        )
        .unwrap();

        let loaded_cfg = read_app_config_from(&state.app_config_path).unwrap();
        assert_eq!(
            loaded_cfg.last_vault_path.as_deref(),
            Some(vault_dir.to_string_lossy().as_ref())
        );
        let loaded_ws = read_workspace_state_for_root(&vault_dir).unwrap();
        assert_eq!(
            loaded_ws.last_note_rel_path.as_deref(),
            Some("Calculo/Derivadas.md")
        );
        assert_eq!(loaded_ws.theme, "dark");
        assert!((loaded_ws.split_ratio - 0.65).abs() < 1e-6);

        // 5. Rename & verify clean .md without .inkmd metadata
        {
            let mut vault = lock_vault(&state).unwrap();
            vault
                .rename_entry("Calculo/Derivadas.md", "Calculo/Integrais.md")
                .unwrap();
            let loaded = vault.load_note("Calculo/Integrais.md").unwrap();
            assert!(!loaded.markdown.contains(".inkmd"));
            assert_eq!(loaded.sidecar.strokes.len(), 1);
            assert!(loaded.sidecar.strokes[0].converted);
        }
    }
}
