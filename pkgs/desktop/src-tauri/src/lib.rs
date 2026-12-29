mod allowed_path;
mod app_quit;
mod automation_file_system;
mod documents;
mod launch_files;
mod linked_files;
#[cfg(windows)]
mod windows_chrome;

use app_quit::AppQuitState;
use automation_file_system::AutomationFileSystemState;
use launch_files::LaunchFilesState;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.runtime(
        tauri_runtime_cef::Cef::default().secret_storage(tauri_runtime_cef::SecretStorage::Mock),
    );
    #[cfg(mobile)]
    let builder = builder.runtime(tauri_runtime_wry::Wry::default());

    builder
        .plugin(tauri_plugin_safe_area_insets_css::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_oauth::init())
        .plugin(tauri_plugin_paplico_query_local_fonts::init())
        .manage(AutomationFileSystemState::default())
        .manage(LaunchFilesState::default())
        .manage(AppQuitState::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                app_quit::on_window_destroyed(window);
            }
        })
        .invoke_handler(tauri::generate_handler![
            automation_file_system::automation_open_files,
            automation_file_system::automation_save_file,
            automation_file_system::automation_register_document_directory,
            automation_file_system::automation_read_file,
            automation_file_system::automation_write_file,
            automation_file_system::automation_create_directory,
            automation_file_system::automation_directory_file,
            automation_file_system::automation_revoke_access,
            launch_files::take_launch_files,
            open_new_window,
            app_quit::app_quit_pending_count,
            app_quit::app_quit_cancel,
            app_quit::app_quit_discarding_all,
            linked_files::read_linked_image,
            linked_files::stat_linked_images,
            documents::documents_list_metas,
            documents::documents_get_meta,
            documents::documents_load,
            documents::documents_get_current_snapshot_meta,
            documents::documents_list_revisions,
            documents::documents_load_revision,
            documents::documents_count_revisions,
            documents::documents_create,
            documents::documents_upsert,
            documents::documents_save,
            documents::documents_add_revision,
            documents::documents_delete,
            documents::documents_rename
        ])
        .setup(|app| {
            let documents_db =
                tauri::async_runtime::block_on(documents::open(&app.path().app_data_dir()?))?;
            app.manage(documents_db);

            #[cfg(all(desktop, not(target_os = "windows")))]
            setup_menu(app)?;

            #[cfg(windows)]
            for window in app.webview_windows().values() {
                windows_chrome::install(window);
            }

            launch_files::open_files(app.handle(), launch_files::command_line_documents());

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            #[cfg(desktop)]
            tauri::RunEvent::ExitRequested { api, code, .. } if code.is_none() => {
                if !app.webview_windows().is_empty() {
                    api.prevent_exit();
                    app_quit::request(app);
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                launch_files::open_files(
                    app,
                    urls.into_iter().filter_map(|url| url.to_file_path().ok()),
                );
            }
            _ => {}
        });
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn setup_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};

    let quit = MenuItemBuilder::new(format!("Quit {}", app.package_info().name))
        .id("quit")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_menu = SubmenuBuilder::new(app, &app.package_info().name)
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let reload = MenuItemBuilder::new("Reload")
        .id("reload")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;

    let force_reload = MenuItemBuilder::new("Force Reload")
        .id("force-reload")
        .accelerator("CmdOrCtrl+Shift+R")
        .build(app)?;

    let devtools = MenuItemBuilder::new("Toggle Developer Tools")
        .id("devtools")
        .accelerator("CmdOrCtrl+Shift+I")
        .build(app)?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&reload)
        .item(&force_reload)
        .separator()
        .item(&devtools)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&app_menu, &edit_menu, &view_menu])
        .build()?;

    app.set_menu(menu)?;

    app.on_menu_event(move |app, event| {
        let id = event.id().0.as_str();
        match id {
            "quit" => {
                app_quit::request(app);
            }
            "reload" | "force-reload" => {
                if let Some(window) = focused_window(app) {
                    window.eval("location.reload()").ok();
                }
            }
            "devtools" => {
                if let Some(window) = focused_window(app) {
                    if window.is_devtools_open() {
                        window.close_devtools();
                    } else {
                        window.open_devtools();
                    }
                }
            }
            _ => {}
        }
    });

    Ok(())
}

/// Opens another window with the first window's settings under a label of its own.
#[tauri::command]
async fn open_new_window(app: tauri::AppHandle) -> tauri::Result<()> {
    static NEXT_WINDOW_NUMBER: AtomicU32 = AtomicU32::new(2);

    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .expect("tauri.conf.json defines no window");
    config.label = format!(
        "window-{}",
        NEXT_WINDOW_NUMBER.fetch_add(1, Ordering::Relaxed)
    );
    let window = tauri::WebviewWindowBuilder::from_config(&app, &config)?.build()?;
    #[cfg(windows)]
    {
        let window_for_chrome = window.clone();
        let _ = app.run_on_main_thread(move || windows_chrome::install(&window_for_chrome));
    }
    #[cfg(not(windows))]
    let _ = window;
    Ok(())
}

#[cfg(all(desktop, not(target_os = "windows")))]
fn focused_window(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
}
