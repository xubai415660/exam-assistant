use crate::capture::list_monitors;
use crate::ocr::check_screen_permission;
use crate::solve::pipeline::{trigger_solve_async, SolveService};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudStateSnapshot {
    pub visible: bool,
    pub sharing_protected: bool,
    pub actual_sharing_type: i32,
    pub alpha: f64,
    pub boss_hidden: bool,
    pub theme_mode: String,
    pub registered_shortcuts: Vec<String>,
}

pub struct WindowRuntimeState {
    pub hud_visible: bool,
    pub hud_protected: bool,
    pub actual_sharing_type: i32,
    pub hud_alpha: f64,
    pub boss_hidden: bool,
    pub pre_boss_main_visible: bool,
    pub pre_boss_hud_visible: bool,
    pub theme_mode: String,
    pub registered_shortcuts: Vec<String>,
}

impl Default for WindowRuntimeState {
    fn default() -> Self {
        Self {
            hud_visible: false,
            hud_protected: true,
            actual_sharing_type: 0,
            hud_alpha: 0.96,
            boss_hidden: false,
            pre_boss_main_visible: true,
            pre_boss_hud_visible: false,
            theme_mode: "dark".to_string(),
            registered_shortcuts: vec![],
        }
    }
}

pub struct WindowController {
    pub state: Mutex<WindowRuntimeState>,
}

impl WindowController {
    pub fn new(initial_theme: String) -> Self {
        let s = WindowRuntimeState {
            theme_mode: initial_theme,
            ..Default::default()
        };
        Self {
            state: Mutex::new(s),
        }
    }
}

fn appearance_code(mode: &str) -> i32 {
    match mode {
        "light" => 1,
        "dark" => 2,
        _ => 0,
    }
}

#[cfg(target_os = "macos")]
mod macos_win {
    use std::ffi::c_void;
    use std::os::raw::{c_double, c_int};
    use tauri::WebviewWindow;

    extern "C" {
        fn lucid_mac_configure_main_window(ns_window_ptr: *mut c_void, appearance_mode: c_int);
        fn lucid_mac_configure_hud_window(ns_window_ptr: *mut c_void, protected_mode: c_int, appearance_mode: c_int);
        fn lucid_mac_set_window_appearance(ns_window_ptr: *mut c_void, appearance_mode: c_int);
        fn lucid_mac_set_sharing_protection(ns_window_ptr: *mut c_void, protected_mode: c_int) -> c_int;
        fn lucid_mac_get_sharing_type(ns_window_ptr: *mut c_void) -> c_int;
        fn lucid_mac_show_hud_nonactivating(ns_window_ptr: *mut c_void);
        fn lucid_mac_hide_window(ns_window_ptr: *mut c_void);
        fn lucid_mac_set_window_alpha(ns_window_ptr: *mut c_void, alpha: c_double);
    }

    pub fn configure_main(win: &WebviewWindow, appearance: i32) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_configure_main_window(ptr, appearance) };
        }
    }

    pub fn configure_hud(win: &WebviewWindow, protected: bool, appearance: i32) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_configure_hud_window(ptr, i32::from(protected), appearance) };
        }
    }

    pub fn set_appearance(win: &WebviewWindow, appearance: i32) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_set_window_appearance(ptr, appearance) };
        }
    }

    pub fn set_sharing(win: &WebviewWindow, protected: bool) -> i32 {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_set_sharing_protection(ptr, i32::from(protected)) }
        } else {
            -1
        }
    }

    pub fn get_sharing(win: &WebviewWindow) -> i32 {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_get_sharing_type(ptr) }
        } else {
            -1
        }
    }

    pub fn show_hud_nonactivating(win: &WebviewWindow) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_show_hud_nonactivating(ptr) };
        }
    }

    pub fn hide_window(win: &WebviewWindow) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_hide_window(ptr) };
        }
    }

    pub fn set_alpha(win: &WebviewWindow, alpha: f64) {
        if let Ok(ptr) = win.ns_window() {
            unsafe { lucid_mac_set_window_alpha(ptr, alpha) };
        }
    }
}

#[cfg(target_os = "windows")]
mod windows_win {
    use tauri::WebviewWindow;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowDisplayAffinity, SetWindowLongW, GWL_EXSTYLE,
        WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WDA_NONE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_EX_TOPMOST,
    };

    pub fn configure_hud(win: &WebviewWindow, protected: bool) -> i32 {
        let Ok(raw) = win.hwnd() else { return -1 };
        let hwnd = HWND(raw.0);
        unsafe {
            let ex = GetWindowLongW(hwnd, GWL_EXSTYLE);
            let next = ex | (WS_EX_NOACTIVATE.0 as i32) | (WS_EX_TOOLWINDOW.0 as i32) | (WS_EX_TOPMOST.0 as i32);
            let _ = SetWindowLongW(hwnd, GWL_EXSTYLE, next);
            set_sharing(win, protected)
        }
    }

    pub fn set_sharing(win: &WebviewWindow, protected: bool) -> i32 {
        let Ok(raw) = win.hwnd() else { return -1 };
        let hwnd = HWND(raw.0);
        unsafe {
            if !protected {
                let _ = SetWindowDisplayAffinity(hwnd, WDA_NONE);
                return 1;
            }
            if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE).is_ok() {
                0
            } else if SetWindowDisplayAffinity(hwnd, WDA_MONITOR).is_ok() {
                2
            } else {
                -1
            }
        }
    }
}

pub fn init_windows(app: &AppHandle, ctrl: &WindowController) {
    let (protected, alpha, appearance) = {
        let s = ctrl.state.lock().unwrap();
        (s.hud_protected, s.hud_alpha, appearance_code(&s.theme_mode))
    };

    #[cfg(target_os = "macos")]
    if let Some(main_win) = app.get_webview_window("main") {
        macos_win::configure_main(&main_win, appearance);
    }

    #[cfg(not(target_os = "macos"))]
    let _ = appearance;

    if let Some(hud_win) = app.get_webview_window("hud") {
        #[cfg(target_os = "macos")]
        {
            macos_win::configure_hud(&hud_win, protected, appearance);
            macos_win::set_alpha(&hud_win, alpha);
            ctrl.state.lock().unwrap().actual_sharing_type = macos_win::get_sharing(&hud_win);
        }
        #[cfg(target_os = "windows")]
        {
            let actual = windows_win::configure_hud(&hud_win, protected);
            ctrl.state.lock().unwrap().actual_sharing_type = actual;
            let _ = alpha;
        }
    }
}

pub fn snapshot_state(app: &AppHandle, ctrl: &WindowController) -> HudStateSnapshot {
    let s = ctrl.state.lock().unwrap();
    let actual_sharing = app
        .get_webview_window("hud")
        .map(|w| {
            #[cfg(target_os = "macos")]
            {
                macos_win::get_sharing(&w)
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = w;
                s.actual_sharing_type
            }
        })
        .unwrap_or(s.actual_sharing_type);

    HudStateSnapshot {
        visible: s.hud_visible,
        sharing_protected: s.hud_protected,
        actual_sharing_type: actual_sharing,
        alpha: s.hud_alpha,
        boss_hidden: s.boss_hidden,
        theme_mode: s.theme_mode.clone(),
        registered_shortcuts: s.registered_shortcuts.clone(),
    }
}

pub fn show_hud(app: &AppHandle, ctrl: &WindowController) -> HudStateSnapshot {
    if let Some(hud) = app.get_webview_window("hud") {
        #[cfg(target_os = "macos")]
        macos_win::show_hud_nonactivating(&hud);
        #[cfg(not(target_os = "macos"))]
        let _ = hud.show();
    }
    {
        let mut s = ctrl.state.lock().unwrap();
        s.hud_visible = true;
        s.boss_hidden = false;
    }
    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    snap
}

pub fn hide_hud(app: &AppHandle, ctrl: &WindowController) -> HudStateSnapshot {
    if let Some(hud) = app.get_webview_window("hud") {
        #[cfg(target_os = "macos")]
        macos_win::hide_window(&hud);
        #[cfg(not(target_os = "macos"))]
        let _ = hud.hide();
    }
    {
        let mut s = ctrl.state.lock().unwrap();
        s.hud_visible = false;
    }
    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    snap
}

pub fn toggle_hud(app: &AppHandle, ctrl: &WindowController) -> HudStateSnapshot {
    let currently_visible = ctrl.state.lock().unwrap().hud_visible;
    if currently_visible {
        hide_hud(app, ctrl)
    } else {
        show_hud(app, ctrl)
    }
}

pub fn set_hud_protection(app: &AppHandle, ctrl: &WindowController, protected: bool) -> HudStateSnapshot {
    let mut updated_sharing: Option<i32> = None;
    if let Some(hud) = app.get_webview_window("hud") {
        #[cfg(target_os = "macos")]
        {
            updated_sharing = Some(macos_win::set_sharing(&hud, protected));
        }
        #[cfg(target_os = "windows")]
        {
            updated_sharing = Some(windows_win::set_sharing(&hud, protected));
        }
    }
    {
        let mut s = ctrl.state.lock().unwrap();
        s.hud_protected = protected;
        if let Some(code) = updated_sharing {
            s.actual_sharing_type = code;
        }
    }
    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    snap
}

pub fn set_hud_opacity(app: &AppHandle, ctrl: &WindowController, alpha: f64) -> HudStateSnapshot {
    let clamped = alpha.clamp(0.35, 1.0);
    if let Some(hud) = app.get_webview_window("hud") {
        #[cfg(target_os = "macos")]
        macos_win::set_alpha(&hud, clamped);
        #[cfg(not(target_os = "macos"))]
        let _ = hud;
    }
    {
        let mut s = ctrl.state.lock().unwrap();
        s.hud_alpha = clamped;
    }
    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    snap
}

pub fn set_theme_mode(app: &AppHandle, ctrl: &WindowController, mode: &str) -> HudStateSnapshot {
    let normalized = match mode {
        "light" => "light",
        "dark" => "dark",
        _ => "system",
    };
    let code = appearance_code(normalized);
    #[cfg(target_os = "macos")]
    {
        if let Some(main_win) = app.get_webview_window("main") {
            macos_win::set_appearance(&main_win, code);
        }
        if let Some(hud_win) = app.get_webview_window("hud") {
            macos_win::set_appearance(&hud_win, code);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = code;

    {
        let mut s = ctrl.state.lock().unwrap();
        s.theme_mode = normalized.to_string();
    }
    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    let _ = app.emit("lucid:theme-changed", normalized);
    snap
}

pub fn toggle_boss_key(app: &AppHandle, ctrl: &WindowController) -> HudStateSnapshot {
    let should_hide = !ctrl.state.lock().unwrap().boss_hidden;
    let main_win = app.get_webview_window("main");
    let hud_win = app.get_webview_window("hud");

    if should_hide {
        close_crop_overlays(app);
        if let Some(solve_svc) = app.try_state::<SolveService>() {
            solve_svc.pause_watch_for_boss(app);
        }
        if let Some(mock_win) = app.get_webview_window("mock-exam") {
            let _ = mock_win.hide();
        }
        let main_vis = main_win.as_ref().and_then(|w| w.is_visible().ok()).unwrap_or(false);
        let hud_vis = ctrl.state.lock().unwrap().hud_visible;

        if let Some(w) = &main_win {
            let _ = w.hide();
        }
        if let Some(w) = &hud_win {
            #[cfg(target_os = "macos")]
            macos_win::hide_window(w);
            #[cfg(not(target_os = "macos"))]
            let _ = w.hide();
        }

        let mut s = ctrl.state.lock().unwrap();
        s.pre_boss_main_visible = main_vis;
        s.pre_boss_hud_visible = hud_vis;
        s.hud_visible = false;
        s.boss_hidden = true;
    } else {
        let (restore_main, restore_hud) = {
            let mut s = ctrl.state.lock().unwrap();
            s.boss_hidden = false;
            (s.pre_boss_main_visible, s.pre_boss_hud_visible)
        };
        if restore_main {
            if let Some(w) = &main_win {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }
        if restore_hud {
            if let Some(w) = &hud_win {
                #[cfg(target_os = "macos")]
                macos_win::show_hud_nonactivating(w);
                #[cfg(not(target_os = "macos"))]
                let _ = w.show();
            }
            ctrl.state.lock().unwrap().hud_visible = true;
        }
    }

    let snap = snapshot_state(app, ctrl);
    let _ = app.emit("lucid:hud-state", &snap);
    snap
}

pub fn show_main_window(app: &AppHandle, ctrl: &WindowController) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    ctrl.state.lock().unwrap().boss_hidden = false;
}

/// 打开或聚焦内置离线「模拟考场演练窗」（普通窗口，刻意不排除录屏，用于安全测试框选、自动监测与防录屏浮窗）
pub fn open_mock_exam_window(app: &AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("mock-exam") {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }
    WebviewWindowBuilder::new(app, "mock-exam", WebviewUrl::App("mock-exam.html".into()))
        .title("知微 · 模拟考场演练沙盒（可安全测试框选与自动监测）")
        .inner_size(920.0, 700.0)
        .min_inner_size(720.0, 560.0)
        .center()
        .resizable(true)
        .build()
        .map_err(|e| format!("打开模拟考场演练窗失败: {e}"))?;
    Ok(())
}

pub fn close_crop_overlays(app: &AppHandle) {
    let labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|k| k.starts_with("crop-overlay-"))
        .cloned()
        .collect();
    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.destroy();
        }
    }
}

pub fn open_crop_overlays(
    app: &AppHandle,
    purpose: &str,
    force_model: bool,
) -> Result<usize, String> {
    let perm = check_screen_permission();
    if !perm.granted {
        return Err("尚未授予屏幕录制权限，请先在系统设置中勾选「知微 · Lucid」并重启应用。".into());
    }
    close_crop_overlays(app);

    let monitors = list_monitors(app)?;
    if monitors.is_empty() {
        return Err("未检测到可用显示器".into());
    }

    let mut opened = 0usize;
    for (idx, mon) in monitors.iter().enumerate() {
        let label = format!("crop-overlay-{idx}");
        let encoded_name = url::form_urlencoded::byte_serialize(mon.name.as_bytes()).collect::<String>();
        let encoded_id = url::form_urlencoded::byte_serialize(mon.id.as_bytes()).collect::<String>();
        let query = format!(
            "crop.html?monitorId={encoded_id}&monitorName={encoded_name}&scale={}&lx={}&ly={}&px={}&py={}&purpose={}&forceModel={}",
            mon.scale_factor,
            mon.logical_rect.x,
            mon.logical_rect.y,
            mon.physical_rect.x,
            mon.physical_rect.y,
            purpose,
            if force_model { "1" } else { "0" }
        );
        let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(query.into()))
            .title("知微 · 框选识题")
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .resizable(false)
            .position(mon.logical_rect.x, mon.logical_rect.y)
            .inner_size(mon.logical_rect.width, mon.logical_rect.height)
            .focused(mon.is_primary);

        if builder.build().is_ok() {
            opened += 1;
        }
    }
    if opened == 0 {
        return Err("无法打开跨屏框选遮罩窗口".into());
    }
    Ok(opened)
}

pub fn setup_tray(app: &AppHandle) -> Result<(), String> {
    let quick_solve = MenuItem::with_id(app, "tray_quick_solve", "立即识题（监控区/当前屏）", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let crop_solve = MenuItem::with_id(app, "tray_crop_solve", "框选识题", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sep0 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let open_main = MenuItem::with_id(app, "tray_open_main", "打开主控台", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let toggle_hud_item = MenuItem::with_id(app, "tray_toggle_hud", "显示 / 隐藏防录屏浮窗", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let toggle_protect = MenuItem::with_id(app, "tray_toggle_protect", "切换防录屏保护", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let boss_item = MenuItem::with_id(app, "tray_boss", "一键老板键（隐身/恢复）", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let show_android_qr = MenuItem::with_id(
        app,
        "tray_show_android_qr",
        "显示安卓配对二维码",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let open_connect = MenuItem::with_id(
        app,
        "tray_open_connect",
        "多端协同（插件与手机）",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "退出 知微 · Lucid", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &quick_solve,
            &crop_solve,
            &sep0,
            &open_main,
            &toggle_hud_item,
            &toggle_protect,
            &boss_item,
            &sep1,
            &show_android_qr,
            &open_connect,
            &sep,
            &quit_item,
        ],
    )
    .map_err(|e| e.to_string())?;

    let mut builder = TrayIconBuilder::with_id("lucid-tray")
        .menu(&menu)
        .tooltip("知微 · Lucid Desktop")
        .show_menu_on_left_click(false);

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder
        .on_menu_event(|app, event| {
            let ctrl = app.state::<WindowController>();
            match event.id.as_ref() {
                "tray_quick_solve" => {
                    let _ = trigger_solve_async(app, "quick", None, false, None, None);
                }
                "tray_crop_solve" => {
                    let _ = open_crop_overlays(app, "solve", false);
                }
                "tray_open_main" => show_main_window(app, &ctrl),
                "tray_toggle_hud" => {
                    let _ = toggle_hud(app, &ctrl);
                }
                "tray_toggle_protect" => {
                    let cur = ctrl.state.lock().unwrap().hud_protected;
                    let _ = set_hud_protection(app, &ctrl, !cur);
                }
                "tray_boss" => {
                    let _ = toggle_boss_key(app, &ctrl);
                }
                "tray_show_android_qr" => {
                    show_main_window(app, &ctrl);
                    let _ = app.emit("lucid:open-android-qr", ());
                }
                "tray_open_connect" => {
                    show_main_window(app, &ctrl);
                    let _ = app.emit("lucid:navigate", "connect");
                }
                "tray_quit" => {
                    if let Some(receiver) =
                        app.try_state::<std::sync::Arc<crate::receiver::ReceiverService>>()
                    {
                        receiver.tunnel.stop_sync();
                        receiver.stop_server_and_disconnect();
                    }
                    app.exit(0);
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let ctrl = app.state::<WindowController>();
                show_main_window(app, &ctrl);
            }
        })
        .build(app)
        .map_err(|e| format!("初始化系统托盘失败: {e}"))?;

    Ok(())
}

pub fn register_default_shortcuts(app: &AppHandle, ctrl: &WindowController) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

    let prefix = if cfg!(target_os = "macos") {
        "⌥⇧"
    } else {
        "Alt+Shift+"
    };

    let quick_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit1);
    let crop_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit2);
    let boss_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit3);
    let detail_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit4);
    let watch_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit5);
    let hud_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit6);
    let region_sc = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyR);

    let mut registered = Vec::new();
    let gs = app.global_shortcut();

    if gs
        .on_shortcut(quick_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let _ = trigger_solve_async(app, "quick", None, false, None, None);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}1 识题"));
    }

    if gs
        .on_shortcut(crop_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let _ = open_crop_overlays(app, "solve", false);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}2 框选"));
    }

    if gs
        .on_shortcut(boss_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let ctrl = app.state::<WindowController>();
                let _ = toggle_boss_key(app, &ctrl);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}3 老板键"));
    }

    if gs
        .on_shortcut(detail_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let _ = app.emit("lucid:hud-toggle-details", true);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}4 解析"));
    }

    if gs
        .on_shortcut(watch_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                if let Some(solve_svc) = app.try_state::<SolveService>() {
                    let next = !solve_svc.get_watch_state().enabled;
                    let _ = solve_svc.set_watch_enabled(app, next);
                }
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}5 自动"));
    }

    if gs
        .on_shortcut(hud_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let ctrl = app.state::<WindowController>();
                let _ = toggle_hud(app, &ctrl);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}6 浮窗"));
    }

    if gs
        .on_shortcut(region_sc, |app, _s, event| {
            if event.state() == ShortcutState::Pressed {
                let _ = open_crop_overlays(app, "watch_region", false);
            }
        })
        .is_ok()
    {
        registered.push(format!("{prefix}R 监控区"));
    }

    ctrl.state.lock().unwrap().registered_shortcuts = registered;
}
