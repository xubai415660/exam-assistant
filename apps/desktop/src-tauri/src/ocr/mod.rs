#[cfg(target_os = "macos")]
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrProbeResult {
    pub ok: bool,
    pub engine: String,
    pub latency_ms: u128,
    pub lines: Vec<OcrLine>,
    pub full_text: String,
    pub image_data_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenPermissionStatus {
    pub granted: bool,
    pub platform: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccessibilityPermissionStatus {
    pub granted: bool,
    pub platform: String,
    pub detail: String,
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};

    extern "C" {
        fn lucid_mac_screen_capture_preflight() -> c_int;
        fn lucid_mac_open_screen_capture_settings() -> c_int;
        fn lucid_mac_accessibility_trusted() -> c_int;
        fn lucid_mac_open_accessibility_settings() -> c_int;
        fn lucid_mac_ocr_image_bytes(
            bytes: *const u8,
            len: usize,
            out_json: *mut *mut c_char,
            out_err: *mut *mut c_char,
        ) -> c_int;
        fn lucid_mac_render_ocr_sample_png(
            text_utf8: *const c_char,
            out_bytes: *mut *mut u8,
            out_len: *mut usize,
        ) -> c_int;
        fn lucid_mac_free_ptr(ptr: *mut std::ffi::c_void);
    }

    pub fn screen_capture_permission() -> ScreenPermissionStatus {
        let granted = unsafe { lucid_mac_screen_capture_preflight() } == 1;
        ScreenPermissionStatus {
            granted,
            platform: "macos".into(),
            detail: if granted {
                "已获得 macOS 屏幕录制授权，可直接截屏识题".into()
            } else {
                "尚未授予屏幕录制权限；可先使用下方原生 OCR 测试图验证，授权后重启即可全桌面截屏".into()
            },
        }
    }

    pub fn open_screen_capture_settings() -> bool {
        unsafe { lucid_mac_open_screen_capture_settings() == 1 }
    }

    pub fn accessibility_permission() -> AccessibilityPermissionStatus {
        let granted = unsafe { lucid_mac_accessibility_trusted() } == 1;
        AccessibilityPermissionStatus {
            granted,
            platform: "macos".into(),
            detail: if granted {
                "已获得 macOS 辅助功能授权，全局热键与双击修饰键就绪".into()
            } else {
                "尚未授予辅助功能权限（全局快捷键仍可用，双击修饰键/部分系统热键建议授权）".into()
            },
        }
    }

    pub fn open_accessibility_settings() -> bool {
        unsafe { lucid_mac_open_accessibility_settings() == 1 }
    }

    pub fn recognize_bytes(bytes: &[u8]) -> Result<Vec<OcrLine>, String> {
        let mut out_json: *mut c_char = std::ptr::null_mut();
        let mut out_err: *mut c_char = std::ptr::null_mut();
        let code = unsafe { lucid_mac_ocr_image_bytes(bytes.as_ptr(), bytes.len(), &mut out_json, &mut out_err) };
        if code != 0 {
            let msg = if !out_err.is_null() {
                let s = unsafe { CStr::from_ptr(out_err) }.to_string_lossy().into_owned();
                unsafe { lucid_mac_free_ptr(out_err as *mut _) };
                s
            } else {
                format!("Apple Vision OCR 返回错误码 {code}")
            };
            return Err(msg);
        }
        if out_json.is_null() {
            return Err("Vision OCR 未返回数据".into());
        }
        let json_str = unsafe { CStr::from_ptr(out_json) }.to_string_lossy().into_owned();
        unsafe { lucid_mac_free_ptr(out_json as *mut _) };
        serde_json::from_str::<Vec<OcrLine>>(&json_str).map_err(|e| format!("解析 OCR JSON 失败: {e}"))
    }

    pub fn render_sample_png(text: &str) -> Result<Vec<u8>, String> {
        let c_text = CString::new(text).map_err(|_| "测试文本包含非法空字符".to_string())?;
        let mut out_ptr: *mut u8 = std::ptr::null_mut();
        let mut out_len: usize = 0;
        let code = unsafe { lucid_mac_render_ocr_sample_png(c_text.as_ptr(), &mut out_ptr, &mut out_len) };
        if code != 0 || out_ptr.is_null() || out_len == 0 {
            return Err(format!("生成测试题图失败 (code={code})"));
        }
        let slice = unsafe { std::slice::from_raw_parts(out_ptr, out_len) };
        let owned = slice.to_vec();
        unsafe { lucid_mac_free_ptr(out_ptr as *mut _) };
        Ok(owned)
    }
}

pub fn check_screen_permission() -> ScreenPermissionStatus {
    #[cfg(target_os = "macos")]
    {
        macos::screen_capture_permission()
    }
    #[cfg(target_os = "windows")]
    {
        ScreenPermissionStatus {
            granted: true,
            platform: "windows".into(),
            detail: "Windows 默认允许桌面截屏".into(),
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        ScreenPermissionStatus {
            granted: false,
            platform: std::env::consts::OS.into(),
            detail: "当前平台未启用原生截屏桥接".into(),
        }
    }
}

pub fn open_screen_permission_settings() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::open_screen_capture_settings()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

pub fn check_accessibility_permission() -> AccessibilityPermissionStatus {
    #[cfg(target_os = "macos")]
    {
        macos::accessibility_permission()
    }
    #[cfg(target_os = "windows")]
    {
        AccessibilityPermissionStatus {
            granted: true,
            platform: "windows".into(),
            detail: "Windows 默认支持全局热键，无需额外辅助功能授权".into(),
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        AccessibilityPermissionStatus {
            granted: true,
            platform: std::env::consts::OS.into(),
            detail: "当前平台无需辅助功能授权".into(),
        }
    }
}

pub fn open_accessibility_permission_settings() -> bool {
    #[cfg(target_os = "macos")]
    {
        macos::open_accessibility_settings()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

pub fn recognize_image_bytes(bytes: &[u8]) -> OcrProbeResult {
    let start = Instant::now();
    #[cfg(target_os = "macos")]
    {
        let engine = "macOS Apple Vision (VNRecognizeTextRequest · zh-Hans + en-US)".to_string();
        match macos::recognize_bytes(bytes) {
            Ok(lines) => {
                let full_text = lines.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("\n");
                OcrProbeResult {
                    ok: true,
                    engine,
                    latency_ms: start.elapsed().as_millis(),
                    lines,
                    full_text,
                    image_data_url: None,
                    error: None,
                }
            }
            Err(err) => OcrProbeResult {
                ok: false,
                engine,
                latency_ms: start.elapsed().as_millis(),
                lines: vec![],
                full_text: String::new(),
                image_data_url: None,
                error: Some(err),
            },
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bytes;
        OcrProbeResult {
            ok: false,
            engine: "WinRT / Native OCR".into(),
            latency_ms: start.elapsed().as_millis(),
            lines: vec![],
            full_text: String::new(),
            image_data_url: None,
            error: Some("请在目标平台使用对应系统 OCR 引擎".into()),
        }
    }
}

/// 零权限验证本地原生 OCR：离屏生成中文考题 PNG 并直接送入 Apple Vision 识别
pub fn run_sample_ocr_probe(sample_text: Option<String>) -> OcrProbeResult {
    let text = sample_text
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            "1. [单选题] 以下关于 CSS 中 flex: 1 说法正确的是（）\nA. 等价于 flex: 1 1 0%\nB. 等价于 flex-grow: 1\nC. 等价于 flex: 1 0 auto\nD. 无法用于弹性子项".to_string()
        });

    #[cfg(target_os = "macos")]
    {
        match macos::render_sample_png(&text) {
            Ok(png_bytes) => {
                let data_url = format!(
                    "data:image/png;base64,{}",
                    base64::engine::general_purpose::STANDARD.encode(&png_bytes)
                );
                let mut res = recognize_image_bytes(&png_bytes);
                res.image_data_url = Some(data_url);
                res
            }
            Err(err) => OcrProbeResult {
                ok: false,
                engine: "macOS Apple Vision".into(),
                latency_ms: 0,
                lines: vec![],
                full_text: String::new(),
                image_data_url: None,
                error: Some(err),
            },
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        OcrProbeResult {
            ok: false,
            engine: "Windows WinRT OCR".into(),
            latency_ms: 0,
            lines: vec![],
            full_text: String::new(),
            image_data_url: None,
            error: Some("示例离屏渲染探针当前在 macOS 原生桥接中提供".into()),
        }
    }
}

/// 抓取主屏图像并立即运行本地原生 OCR（需已授权屏幕录制权限）
pub fn capture_screen_and_ocr() -> OcrProbeResult {
    let perm = check_screen_permission();
    if !perm.granted {
        return OcrProbeResult {
            ok: false,
            engine: "macOS Apple Vision".into(),
            latency_ms: 0,
            lines: vec![],
            full_text: String::new(),
            image_data_url: None,
            error: Some("尚未授予屏幕录制权限，请先点击「前往系统设置授权」并重启应用。".into()),
        };
    }

    #[cfg(target_os = "macos")]
    {
        let tmp_path = std::env::temp_dir().join(format!("lucid_cap_{}.png", uuid::Uuid::new_v4()));
        let status = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-x", "-m", "-t", "png"])
            .arg(&tmp_path)
            .status();

        match status {
            Ok(s) if s.success() => match std::fs::read(&tmp_path) {
                Ok(bytes) => {
                    let _ = std::fs::remove_file(&tmp_path);
                    let mut res = recognize_image_bytes(&bytes);
                    res.image_data_url = Some(format!(
                        "data:image/png;base64,{}",
                        base64::engine::general_purpose::STANDARD.encode(&bytes)
                    ));
                    res
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp_path);
                    OcrProbeResult {
                        ok: false,
                        engine: "macOS Apple Vision".into(),
                        latency_ms: 0,
                        lines: vec![],
                        full_text: String::new(),
                        image_data_url: None,
                        error: Some(format!("读取截屏文件失败: {e}")),
                    }
                }
            },
            Ok(s) => {
                let _ = std::fs::remove_file(&tmp_path);
                OcrProbeResult {
                    ok: false,
                    engine: "macOS Apple Vision".into(),
                    latency_ms: 0,
                    lines: vec![],
                    full_text: String::new(),
                    image_data_url: None,
                    error: Some(format!("系统截屏返回非零状态: {s}")),
                }
            }
            Err(e) => OcrProbeResult {
                ok: false,
                engine: "macOS Apple Vision".into(),
                latency_ms: 0,
                lines: vec![],
                full_text: String::new(),
                image_data_url: None,
                error: Some(format!("调用 screencapture 失败: {e}")),
            },
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        OcrProbeResult {
            ok: false,
            engine: "Native OCR".into(),
            latency_ms: 0,
            lines: vec![],
            full_text: String::new(),
            image_data_url: None,
            error: Some("当前版本在非 macOS 平台暂未启用原生 OCR，识题时将自动回退视觉大模型。".into()),
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn apple_vision_recognizes_chinese_exam_question() {
        let res = run_sample_ocr_probe(None);
        assert!(res.ok, "Vision OCR should succeed: {:?}", res.error);
        assert!(
            res.full_text.contains("flex") && res.full_text.contains("等价于"),
            "Expected Chinese + CSS exam text, got: {}",
            res.full_text
        );
    }
}
