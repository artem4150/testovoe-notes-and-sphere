use crate::notes::{self, Notes};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{
    menu::{MenuBuilder, MenuItem, SubmenuBuilder},
    AppHandle, Emitter, Manager, RunEvent, WebviewWindow, WindowEvent, Wry,
};

const MAIN_WINDOW: &str = "main";

#[derive(Clone, Copy)]
enum CloseAction {
    Window,
    Application,
}

struct CloseAttempt {
    id: u32,
    action: CloseAction,
    saved: Option<bool>,
    menu_failed: bool,
}

#[derive(Default)]
struct Lifecycle {
    ready: bool,
    finalizing: bool,
    next_id: u32,
    pending: Option<CloseAttempt>,
    menu_writes: usize,
}

struct Desktop {
    lifecycle: Mutex<Lifecycle>,
    new_note: MenuItem<Wry>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloseEvent {
    attempt_id: u32,
}

#[tauri::command]
fn frontend_ready(window: WebviewWindow) -> Result<(), String> {
    let desktop = window.state::<Desktop>();
    let can_enable = {
        let mut lifecycle = desktop
            .lifecycle
            .lock()
            .map_err(|error| error.to_string())?;
        lifecycle.ready = true;
        !lifecycle.finalizing && lifecycle.pending.is_none()
    };
    desktop
        .new_note
        .set_enabled(can_enable)
        .map_err(|error| error.to_string())
}

fn request_close(window: &WebviewWindow, action: CloseAction, prevent: impl FnOnce()) -> bool {
    let desktop = window.state::<Desktop>();
    let Ok(mut lifecycle) = desktop.lifecycle.lock() else {
        prevent();
        return true;
    };
    if !lifecycle.ready || lifecycle.finalizing {
        return false;
    }
    prevent();
    if let Some(attempt) = &lifecycle.pending {
        let retry = attempt.saved.is_none();
        let attempt_id = attempt.id;
        drop(lifecycle);
        if retry {
            emit_close_request(window, attempt_id);
        }
        return true;
    }
    lifecycle.next_id = lifecycle.next_id.wrapping_add(1);
    let attempt_id = lifecycle.next_id;
    lifecycle.pending = Some(CloseAttempt {
        id: attempt_id,
        action,
        saved: None,
        menu_failed: false,
    });
    drop(lifecycle);

    if let Err(error) = desktop.new_note.set_enabled(false) {
        eprintln!("{error}");
    }
    emit_close_request(window, attempt_id);
    true
}

fn emit_close_request(window: &WebviewWindow, attempt_id: u32) {
    if let Err(error) = window.emit("app-close-requested", CloseEvent { attempt_id }) {
        eprintln!("{error}");
        if let Err(error) = complete_close(window.clone(), attempt_id, false) {
            eprintln!("{error}");
        }
    }
}

#[tauri::command]
fn complete_close(window: WebviewWindow, attempt_id: u32, saved: bool) -> Result<(), String> {
    let desktop = window.state::<Desktop>();
    let mut lifecycle = desktop
        .lifecycle
        .lock()
        .map_err(|error| error.to_string())?;
    let Some(attempt) = lifecycle
        .pending
        .as_mut()
        .filter(|attempt| attempt.id == attempt_id)
    else {
        return Err("Эта попытка закрытия уже завершилась.".into());
    };
    attempt.saved = Some(saved);
    drop(lifecycle);
    finalize_close(&window)
}

fn finalize_close(window: &WebviewWindow) -> Result<(), String> {
    let desktop = window.state::<Desktop>();
    let mut lifecycle = desktop
        .lifecycle
        .lock()
        .map_err(|error| error.to_string())?;
    if lifecycle.menu_writes > 0 {
        return Ok(());
    }
    let Some(attempt) = &lifecycle.pending else {
        return Ok(());
    };
    let Some(saved) = attempt.saved else {
        return Ok(());
    };
    let action = attempt.action;
    let attempt_id = attempt.id;
    let can_close = saved && !attempt.menu_failed;
    lifecycle.pending = None;
    lifecycle.finalizing = can_close;
    drop(lifecycle);

    if !can_close {
        return cancel_close(window, attempt_id);
    }
    match action {
        CloseAction::Window => {
            if let Err(error) = window.destroy() {
                desktop
                    .lifecycle
                    .lock()
                    .map_err(|err| err.to_string())?
                    .finalizing = false;
                cancel_close(window, attempt_id)?;
                return Err(error.to_string());
            }
        }
        CloseAction::Application => window.app_handle().exit(0),
    }
    Ok(())
}

fn cancel_close(window: &WebviewWindow, attempt_id: u32) -> Result<(), String> {
    let menu = window.state::<Desktop>().new_note.set_enabled(true);
    let event = window.emit("app-close-cancelled", CloseEvent { attempt_id });
    menu.and(event).map_err(|error| error.to_string())
}

fn create_from_menu(app: &AppHandle, window: WebviewWindow) {
    let desktop = app.state::<Desktop>();
    let Ok(mut lifecycle) = desktop.lifecycle.lock() else {
        return;
    };
    if !lifecycle.ready || lifecycle.finalizing || lifecycle.pending.is_some() {
        return;
    }
    lifecycle.menu_writes += 1;
    drop(lifecycle);

    let notes = Arc::clone(&app.state::<Arc<Notes>>());
    tauri::async_runtime::spawn(async move {
        let result = notes::create_from_menu(notes).await;
        let failed = result.is_err();
        let event = match result {
            Ok(note) => window.emit("note-created", note),
            Err(error) => window.emit("notes-error", error),
        };
        if let Err(error) = event {
            eprintln!("{error}");
        }
        let desktop = window.state::<Desktop>();
        if let Ok(mut lifecycle) = desktop.lifecycle.lock() {
            lifecycle.menu_writes -= 1;
            if let Some(attempt) = lifecycle.pending.as_mut() {
                attempt.menu_failed |= failed;
            }
        }
        if let Err(error) = finalize_close(&window) {
            eprintln!("{error}");
        }
    });
}

pub fn run() -> tauri::Result<()> {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                if let Err(error) = window.unminimize().and_then(|_| window.set_focus()) {
                    eprintln!("Не удалось активировать основное окно: {error}");
                }
            }
        }))
        .setup(|app| {
            #[cfg(target_os = "windows")]
            let new_note = MenuItem::with_id(
                app,
                "new-note",
                "Новая заметка\tCtrl+N",
                false,
                None::<&str>,
            )?;
            #[cfg(not(target_os = "windows"))]
            let new_note =
                MenuItem::with_id(app, "new-note", "Новая заметка", false, Some("CmdOrCtrl+N"))?;
            let file = SubmenuBuilder::new(app, "Файл").item(&new_note).build()?;
            let menu = MenuBuilder::new(app);
            #[cfg(target_os = "macos")]
            let menu = {
                let quit = MenuItem::with_id(app, "quit-app", "Завершить", true, Some("Cmd+Q"))?;
                let application = SubmenuBuilder::new(app, "Заметки и 3D-сфера")
                    .item(&quit)
                    .build()?;
                menu.item(&application)
            };
            app.set_menu(menu.item(&file).build()?)?;
            app.manage(Arc::new(Notes::new(app.path().app_data_dir()?)));
            app.manage(Desktop {
                lifecycle: Mutex::default(),
                new_note,
            });
            Ok(())
        })
        .on_menu_event(|app, event| {
            let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
                return;
            };
            if event.id() == "new-note" {
                create_from_menu(app, window);
                return;
            }
            if event.id() == "quit-app" && !request_close(&window, CloseAction::Application, || {})
            {
                app.exit(0);
            }
        })
        .on_window_event(|window, event| {
            if window.label() == MAIN_WINDOW {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    if let Some(view) = window.get_webview_window(MAIN_WINDOW) {
                        request_close(&view, CloseAction::Window, || api.prevent_close());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            frontend_ready,
            complete_close,
            notes::get_notes,
            notes::create_note,
            notes::update_note,
            notes::delete_note
        ])
        .build(tauri::generate_context!())?
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, .. } = event {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    request_close(&window, CloseAction::Application, || api.prevent_exit());
                }
            }
        });
    Ok(())
}
