use tauri::Manager;

pub mod commands;
pub mod inference;
pub mod models;
pub mod search;
pub mod types;
pub mod vault;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app_state = commands::AppState::new();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .setup(|app| {
            let state = app.state::<commands::AppState>();
            state.inference.spawn_idle_reaper();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_vault,
            commands::load_note,
            commands::save_markdown,
            commands::save_sidecar,
            commands::create_note,
            commands::create_folder,
            commands::rename_entry,
            commands::delete_entry,
            commands::search_vault,
            commands::list_wikilink_targets,
            commands::save_svg_asset,
            commands::get_model_status,
            commands::download_models,
            commands::import_offline_model_pack,
            commands::transcribe_strokes,
            commands::cancel_transcription,
            commands::load_app_config,
            commands::save_app_config,
            commands::load_workspace_state,
            commands::save_workspace_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
