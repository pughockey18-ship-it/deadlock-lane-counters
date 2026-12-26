// The native side is deliberately small: two windows, a tray icon and one
// global hotkey. All data work happens in the web UI (TypeScript), which calls
// the Deadlock API directly. Nothing here touches the game: the overlay is an
// ordinary always-on-top window, visible over Deadlock in borderless windowed
// mode.
//
// Windows:
//   main    - the full app (counters, builds, settings). Opened from the tray.
//   overlay - small floating panel. Ctrl+Shift+D opens it to type lane opponents;
//             after results show it turns click-through, hands focus back to
//             the game, and hides itself after a timer (set in the UI).

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// The window that had focus (normally the game) when the overlay was opened,
/// so focus can be handed back once you've picked your opponents.
#[derive(Default)]
struct OverlayFocus(Mutex<Option<isize>>);

#[cfg(windows)]
mod foreground {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow};

    pub fn current() -> Option<isize> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd as usize == 0 {
            None
        } else {
            Some(hwnd as isize)
        }
    }

    pub fn restore(hwnd: isize) {
        unsafe {
            SetForegroundWindow(hwnd as _);
        }
    }
}

#[cfg(not(windows))]
mod foreground {
    pub fn current() -> Option<isize> {
        None
    }
    pub fn restore(_hwnd: isize) {}
}

fn overlay(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("overlay")
}

fn restore_previous_focus(app: &AppHandle) {
    if let Some(state) = app.try_state::<OverlayFocus>() {
        if let Some(hwnd) = state.0.lock().ok().and_then(|g| *g) {
            foreground::restore(hwnd);
        }
    }
}

/// Show the overlay ready for typing (it takes keyboard focus).
fn open_overlay_for_picking(app: &AppHandle) {
    let Some(window) = overlay(app) else { return };
    if let Some(state) = app.try_state::<OverlayFocus>() {
        if let Ok(mut prev) = state.0.lock() {
            *prev = foreground::current();
        }
    }
    let _ = window.set_ignore_cursor_events(false);
    let _ = window.set_focusable(true);
    let _ = window.show();
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    let _ = app.emit_to("overlay", "overlay:pick", ());
}

/// Results are showing: let clicks pass through to the game and give it focus back.
#[tauri::command]
fn overlay_passive(app: AppHandle) {
    if let Some(window) = overlay(&app) {
        let _ = window.set_focusable(false);
        let _ = window.set_ignore_cursor_events(true);
    }
    restore_previous_focus(&app);
}

/// Hide the overlay and give focus back to whatever had it before.
#[tauri::command]
fn overlay_hide(app: AppHandle) {
    if let Some(window) = overlay(&app) {
        let _ = window.hide();
        let _ = window.set_ignore_cursor_events(false);
    }
    restore_previous_focus(&app);
}

/// Open the full app window (settings, builds).
#[tauri::command]
fn open_main_window(app: AppHandle) {
    show_main_window(&app);
}

fn toggle_overlay(app: &AppHandle) {
    let visible = overlay(app).map(|w| w.is_visible().unwrap_or(false)).unwrap_or(false);
    if visible {
        overlay_hide(app.clone());
    } else {
        open_overlay_for_picking(app);
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

/// Default overlay spot: right edge, about a quarter of the way down. The UI
/// moves it to wherever you last dragged it.
fn place_overlay(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size();
        let origin = monitor.position();
        let width = (360.0 * scale) as i32;
        let x = origin.x + size.width as i32 - width - (24.0 * scale) as i32;
        let y = origin.y + (size.height as f64 * 0.22) as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Ctrl+Shift+D opens or hides the overlay from anywhere, including in game.
    let toggle_key = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);

    tauri::Builder::default()
        .manage(OverlayFocus::default())
        // Updates: checked from the UI at startup, signed with the repo's key.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if shortcut == &toggle_key && event.state() == ShortcutState::Pressed {
                        toggle_overlay(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![overlay_passive, overlay_hide, open_main_window])
        .setup(move |app| {
            // If another program already owns the hotkey, keep running without it.
            if let Err(err) = app.global_shortcut().register(toggle_key) {
                eprintln!("Ctrl+Shift+D is unavailable: {err}");
            }

            if let Some(window) = app.get_webview_window("overlay") {
                place_overlay(&window);
            }

            let open = MenuItem::with_id(app, "open", "Open Lane Counters", true, None::<&str>)?;
            let overlay_item = MenuItem::with_id(app, "overlay", "Overlay   (Ctrl+Shift+D)", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &overlay_item, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Lane Counters  (Ctrl+Shift+D for the overlay)")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main_window(app),
                    "overlay" => open_overlay_for_picking(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_main_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        // Closing either window hides it; "Quit" in the tray menu exits.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to start Lane Counters");
}
