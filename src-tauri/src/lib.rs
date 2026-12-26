// The native side is deliberately small: one window, a tray icon and the
// hotkeys. All data work happens in the web UI (TypeScript), which calls the
// Deadlock API directly. Nothing here touches the game: the hotkey only looks at
// which window is in front.
//
// Ctrl+Tab (or Ctrl+Shift+D) in a match brings the app to the front and
// remembers the game. Pressing it again (or Esc in the app) hides the app and
// puts the game back in front, un-minimizing it first if it was in exclusive
// fullscreen (Windows minimizes those when they lose focus).
//
// Ctrl+Tab is only switched on while a fullscreen window (the game) or this
// app is in front, so it keeps switching tabs in browsers. Ctrl+Shift+D always works.

use std::sync::Mutex;

use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// The window that was in front (normally the game) when the hotkey opened the app.
#[derive(Default)]
struct PreviousWindow(Mutex<Option<isize>>);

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
    pub fn restore(_hwnd: isize) {}
    pub fn tab_hotkey_wanted() -> bool {
        false
    }
}

fn remember_previous(app: &AppHandle, hwnd: Option<isize>) {
    if let Some(state) = app.try_state::<PreviousWindow>() {
        if let Ok(mut prev) = state.0.lock() {
            *prev = hwnd;
        }
    }
}

fn take_previous(app: &AppHandle) -> Option<isize> {
    app.try_state::<PreviousWindow>().and_then(|state| state.0.lock().ok().and_then(|mut g| g.take()))
}

fn main_is_in_front(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) && w.is_focused().unwrap_or(false))
        .unwrap_or(false)
}

fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Hide the app and put the game (or whatever was in front) back.
#[tauri::command]
fn back_to_game(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    if let Some(hwnd) = take_previous(&app) {
        foreground::restore(hwnd);
    }
}

/// Hotkey: in a match, bring the app up (remembering the game); press again to go back.
fn hotkey_toggle(app: &AppHandle) {
    if main_is_in_front(app) {
        back_to_game(app.clone());
    } else {
        remember_previous(app, foreground::current());
        show_main(app);
        let _ = app.emit_to("main", "app:summoned", ());
    }
}

/// Tray click: just show or hide the window (no game to return to).
fn tray_toggle(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
            let _ = window.hide();
        } else {
            remember_previous(app, None);
            show_main(app);
        }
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
    // Ctrl+Tab: in and out of the app while gaming (switched on only when needed).
    // Ctrl+Shift+D: same, always on, as a backup.
    let tab_key = Shortcut::new(Some(Modifiers::CONTROL), Code::Tab);
    let backup_key = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD);

    tauri::Builder::default()
        .manage(PreviousWindow::default())
        // Updates: checked from the UI at startup, signed with the repo's key.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if (shortcut == &tab_key || shortcut == &backup_key) && event.state() == ShortcutState::Pressed {
                        hotkey_toggle(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![back_to_game])
        .setup(move |app| {
            // If another program already owns the backup hotkey, keep running without it.
            if let Err(err) = app.global_shortcut().register(backup_key) {
                eprintln!("Ctrl+Shift+D is unavailable: {err}");
            }
            watch_tab_hotkey(app.handle().clone(), tab_key);

            let open = MenuItem::with_id(app, "open", "Open Lane Counters   (Ctrl+Tab in game)", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;

            let mut tray = TrayIconBuilder::with_id("main")
                .tooltip("Lane Counters  (Ctrl+Tab in game)")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        remember_previous(app, None);
                        show_main(app);
                    }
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
                        tray_toggle(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        // Closing the window hides it to the tray; "Quit" in the tray menu exits.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to start Lane Counters");
}
