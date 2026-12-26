// The native side is deliberately small: two windows, a tray icon and the
// hotkeys. All data work happens in the web UI (TypeScript), which calls the
// Deadlock API directly. Nothing here touches the game: the overlay is an
// ordinary window, and the hotkey only looks at which window is in front.
//
// Windows:
//   main    - the full app (counters, builds, settings). Opened from the tray.
//   overlay - small panel for in-game use. Ctrl+Tab (or Ctrl+Shift+D) opens it.
//
// Two ways it behaves, picked automatically:
//   borderless game  - the panel floats over the game; after the counters show
//                      it lets clicks through, gives the game the keyboard back
//                      and hides itself after a timer.
//   exclusive fullscreen - the game minimizes when the panel opens (Windows
//                      can't draw over it). The counters stay up until Ctrl+Tab,
//                      Esc or Enter, which restores the game and puts it in front.
//
// Ctrl+Tab is only switched on while a fullscreen window (the game) or this
// app is in front, so it keeps switching tabs in browsers. Ctrl+Shift+D always works.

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
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetShellWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic,
        SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    pub fn current() -> Option<isize> {
        let hwnd = unsafe { GetForegroundWindow() };
        if hwnd as usize == 0 {
            None
        } else {
            Some(hwnd as isize)
        }
    }

    /// True if the window is minimized (an exclusive-fullscreen game minimizes when it loses focus).
    pub fn is_minimized(hwnd: isize) -> bool {
        unsafe { IsIconic(hwnd as HWND) != 0 }
    }

    /// Bring a window back to the front, un-minimizing it first if needed.
    pub fn restore(hwnd: isize) {
        unsafe {
            let h = hwnd as HWND;
            if IsIconic(h) != 0 {
                ShowWindow(h, SW_RESTORE);
            }
            SetForegroundWindow(h);
        }
    }

    /// Should Ctrl+Tab be ours right now? Yes when this app is in front, or when
    /// the window in front covers its whole monitor (a game, fullscreen or
    /// borderless). No for normal windows like a browser, so their Ctrl+Tab still works.
    pub fn tab_hotkey_wanted() -> bool {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd as usize == 0 {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == std::process::id() {
                return true;
            }
            if hwnd == GetShellWindow() || is_desktop(hwnd) {
                return false;
            }
            let mut rect: RECT = std::mem::zeroed();
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return false;
            }
            let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(monitor, &mut info) == 0 {
                return false;
            }
            let m = info.rcMonitor;
            rect.left <= m.left && rect.top <= m.top && rect.right >= m.right && rect.bottom >= m.bottom
        }
    }

    /// The desktop itself also covers the screen; don't count it as a game.
    unsafe fn is_desktop(hwnd: HWND) -> bool {
        let mut buf = [0u16; 32];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return false;
        }
        let class = String::from_utf16_lossy(&buf[..len as usize]);
        class == "Progman" || class == "WorkerW"
    }
}

#[cfg(not(windows))]
mod foreground {
    pub fn current() -> Option<isize> {
        None
    }
    pub fn is_minimized(_hwnd: isize) -> bool {
        false
    }
    pub fn restore(_hwnd: isize) {}
    pub fn tab_hotkey_wanted() -> bool {
        false
    }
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

fn previous_window(app: &AppHandle) -> Option<isize> {
    app.try_state::<OverlayFocus>().and_then(|state| state.0.lock().ok().and_then(|g| *g))
}

/// Results are showing. Borderless game: let clicks through and give the game
/// focus back; returns "borderless". Exclusive fullscreen (the game minimized):
/// keep the panel up so the counters can be read; returns "fullscreen".
#[tauri::command]
fn overlay_passive(app: AppHandle) -> &'static str {
    if previous_window(&app).map(foreground::is_minimized).unwrap_or(false) {
        return "fullscreen";
    }
    if let Some(window) = overlay(&app) {
        let _ = window.set_focusable(false);
        let _ = window.set_ignore_cursor_events(true);
    }
    restore_previous_focus(&app);
    "borderless"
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

/// Switch Ctrl+Tab on while a fullscreen window (the game) or this app is in
/// front, and off otherwise, so browsers keep their Ctrl+Tab. Checks 3x a second.
fn watch_tab_hotkey(app: AppHandle, key: Shortcut) {
    std::thread::spawn(move || {
        let mut registered = false;
        loop {
            let wanted = foreground::tab_hotkey_wanted();
            if wanted != registered {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let shortcuts = handle.global_shortcut();
                    let _ = if wanted { shortcuts.register(key) } else { shortcuts.unregister(key) };
                });
                registered = wanted;
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Ctrl+Tab: in and out of the overlay while gaming (switched on only when needed).
    // Ctrl+Shift+D: same, always on, as a backup.
    let tab_key = Shortcut::new(Some(Modifiers::CONTROL), Code::Tab);
    let toggle_key = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);

    tauri::Builder::default()
        .manage(OverlayFocus::default())
        // Updates: checked from the UI at startup, signed with the repo's key.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if (shortcut == &toggle_key || shortcut == &tab_key) && event.state() == ShortcutState::Pressed {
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
            watch_tab_hotkey(app.handle().clone(), tab_key);

            if let Some(window) = app.get_webview_window("overlay") {
                place_overlay(&window);
            }

            let open = MenuItem::with_id(app, "open", "Open Lane Counters", true, None::<&str>)?;
            let overlay_item = MenuItem::with_id(app, "overlay", "Overlay   (Ctrl+Tab)", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &overlay_item, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Lane Counters  (Ctrl+Tab in game for the overlay)")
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
