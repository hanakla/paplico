use std::collections::VecDeque;
use std::sync::Mutex;
use tauri::Manager;

/// Windows still to be closed by an app quit, closed one at a time so each
/// window's unsaved-changes prompt is shown on its own.
#[derive(Default)]
pub struct AppQuitState(Mutex<AppQuitQueue>);

#[derive(Default)]
struct AppQuitQueue {
    closing: Option<String>,
    pending: VecDeque<String>,
}

/// Starts quitting by closing the windows one after another.
#[cfg(desktop)]
pub fn request(app: &tauri::AppHandle) {
    let labels: VecDeque<_> = app.webview_windows().into_keys().collect();
    if labels.is_empty() {
        app.exit(0);
        return;
    }
    *queue(app) = AppQuitQueue {
        closing: None,
        pending: labels,
    };
    close_next(app);
}

/// Moves on to the next window once the one being closed is gone.
pub fn on_window_destroyed(window: &tauri::Window) {
    let app = window.app_handle();
    if queue(app).closing.as_deref() == Some(window.label()) {
        close_next(app);
    }
}

/// Number of windows that will be asked after the one being closed.
#[tauri::command]
pub fn app_quit_pending_count(state: tauri::State<'_, AppQuitState>) -> usize {
    state.0.lock().unwrap().pending.len()
}

/// Stops quitting, keeping the remaining windows open.
#[tauri::command]
pub fn app_quit_cancel(state: tauri::State<'_, AppQuitState>) {
    *state.0.lock().unwrap() = AppQuitQueue::default();
}

/// Quits right away without asking the remaining windows.
#[tauri::command]
pub fn app_quit_discarding_all(app: tauri::AppHandle) {
    *queue(&app) = AppQuitQueue::default();
    app.exit(0);
}

fn close_next(app: &tauri::AppHandle) {
    let next = {
        let mut queue = queue(app);
        let next = std::iter::from_fn(|| queue.pending.pop_front())
            .find_map(|label| app.get_webview_window(&label));
        queue.closing = next.as_ref().map(|window| window.label().to_owned());
        next
    };
    if let Some(window) = next {
        window.close().ok();
    }
}

fn queue(app: &tauri::AppHandle) -> std::sync::MutexGuard<'_, AppQuitQueue> {
    app.state::<AppQuitState>().inner().0.lock().unwrap()
}
