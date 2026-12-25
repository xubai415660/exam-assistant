use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedBrowser {
    pub id: String,
    pub name: String,
    pub app_path: String,
    pub is_chromium: bool,
    pub is_default: bool,
    pub extensions_url: String,
    pub download_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDetectionResult {
    pub default_browser_id: String,
    pub default_browser_name: String,
    pub default_is_chromium: bool,
    pub recommended_browser_id: Option<String>,
    pub browsers: Vec<DetectedBrowser>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallLaunchResult {
    pub ok: bool,
    pub mode: String, // "store" | "offline_guide" | "offline_extensions"
    pub browser_id: String,
    pub browser_name: String,
    pub install_dir: String,
    pub clipboard_copied: bool,
    pub opened_url: String,
    pub guide_url: String,
    pub extensions_url: String,
    pub pair_nonce: String,
    pub note: String,
}

#[cfg(target_os = "macos")]
fn macos_default_bundle_id() -> Option<String> {
    use std::ffi::CStr;
    use std::os::raw::{c_char, c_int};

    extern "C" {
        fn lucid_mac_default_browser_bundle_id(out_bundle_id: *mut *mut c_char) -> c_int;
        fn lucid_mac_free_ptr(ptr: *mut std::ffi::c_void);
    }

    let mut ptr: *mut c_char = std::ptr::null_mut();
    let code = unsafe { lucid_mac_default_browser_bundle_id(&mut ptr) };
    if code == 0 && !ptr.is_null() {
        let s = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned();
        unsafe { lucid_mac_free_ptr(ptr as *mut _) };
        return Some(s);
    }
    None
}

#[cfg(target_os = "macos")]
fn find_mac_app(app_bundle_name: &str) -> Option<String> {
    let candidates = [
        PathBuf::from("/Applications").join(app_bundle_name),
        std::env::var("HOME")
            .map(|h| PathBuf::from(h).join("Applications").join(app_bundle_name))
            .unwrap_or_default(),
    ];
    for path in candidates {
        if !path.as_os_str().is_empty() && path.exists() {
            return Some(path.to_string_lossy().into_owned());
        }
    }
    None
}

pub fn detect_browsers() -> BrowserDetectionResult {
    #[cfg(target_os = "macos")]
    {
        let default_bid = macos_default_bundle_id().unwrap_or_default();
        let lower_default = default_bid.to_ascii_lowercase();

        type MacBrowserDef = (&'static str, &'static str, &'static str, &'static str, bool, &'static str, &'static str);
        let catalog: &[MacBrowserDef] = &[
            ("chrome", "Google Chrome", "Google Chrome.app", "com.google.chrome", true, "chrome://extensions", "https://www.google.com/chrome/"),
            ("edge", "Microsoft Edge", "Microsoft Edge.app", "com.microsoft.edgemac", true, "edge://extensions", "https://www.microsoft.com/edge"),
            ("brave", "Brave Browser", "Brave Browser.app", "com.brave.browser", true, "brave://extensions", "https://brave.com/download/"),
            ("arc", "Arc", "Arc.app", "company.thebrowser.browser", true, "arc://extensions", "https://arc.net/"),
            ("vivaldi", "Vivaldi", "Vivaldi.app", "com.vivaldi.vivaldi", true, "vivaldi://extensions", "https://vivaldi.com/download/"),
            ("chromium", "Chromium", "Chromium.app", "org.chromium.chromium", true, "chrome://extensions", "https://www.chromium.org/"),
        ];

        let mut browsers = Vec::new();
        let mut default_browser_id = String::new();
        let mut default_browser_name = String::new();
        let mut default_is_chromium = false;

        for (id, name, app_bundle, bid, is_chromium, ext_url, dl_url) in catalog {
            if let Some(app_path) = find_mac_app(app_bundle) {
                let is_def = lower_default == *bid;
                if is_def {
                    default_browser_id = (*id).to_string();
                    default_browser_name = (*name).to_string();
                    default_is_chromium = *is_chromium;
                }
                browsers.push(DetectedBrowser {
                    id: (*id).to_string(),
                    name: (*name).to_string(),
                    app_path,
                    is_chromium: *is_chromium,
                    is_default: is_def,
                    extensions_url: (*ext_url).to_string(),
                    download_url: (*dl_url).to_string(),
                });
            }
        }

        if default_browser_id.is_empty() {
            if lower_default.contains("safari") {
                default_browser_id = "safari".to_string();
                default_browser_name = "Safari".to_string();
            } else if lower_default.contains("firefox") || lower_default.contains("mozilla") {
                default_browser_id = "firefox".to_string();
                default_browser_name = "Firefox".to_string();
            } else if !default_bid.is_empty() {
                default_browser_id = default_bid.clone();
                default_browser_name = default_bid;
            } else {
                default_browser_id = "unknown".to_string();
                default_browser_name = "系统默认浏览器".to_string();
            }
        }

        // 将默认 Chromium 浏览器排到最前
        browsers.sort_by_key(|a| std::cmp::Reverse(a.is_default));
        let recommended_browser_id = browsers.first().map(|b| b.id.clone());

        BrowserDetectionResult {
            default_browser_id,
            default_browser_name,
            default_is_chromium,
            recommended_browser_id,
            browsers,
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let default_prog = std::process::Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
                "/v",
                "ProgId",
            ])
            .output()
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase())
            .unwrap_or_default();

        let program_files = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
        let program_files_x86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| r"C:\Program Files (x86)".into());
        let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();

        type WinBrowserDef = (
            &'static str,
            &'static str,
            &'static str,
            &'static str,
            &'static str,
            &'static [&'static str],
        );
        let defs: &[WinBrowserDef] = &[
            (
                "chrome",
                "Google Chrome",
                "chromehtml",
                "chrome://extensions",
                "https://www.google.com/chrome/",
                &[
                    r"Google\Chrome\Application\chrome.exe",
                ],
            ),
            (
                "edge",
                "Microsoft Edge",
                "msedgehtm",
                "edge://extensions",
                "https://www.microsoft.com/edge",
                &[
                    r"Microsoft\Edge\Application\msedge.exe",
                ],
            ),
            (
                "brave",
                "Brave Browser",
                "bravehtml",
                "brave://extensions",
                "https://brave.com/download/",
                &[
                    r"BraveSoftware\Brave-Browser\Application\brave.exe",
                ],
            ),
        ];

        let mut browsers = Vec::new();
        let mut default_browser_id = String::new();
        let mut default_browser_name = String::new();
        let mut default_is_chromium = false;

        for (id, name, prog_hint, ext_url, dl_url, rels) in defs {
            let mut found_path = None;
            for root in [&program_files, &program_files_x86, &local_app] {
                if root.is_empty() {
                    continue;
                }
                for rel in *rels {
                    let cand = PathBuf::from(root).join(rel);
                    if cand.exists() {
                        found_path = Some(cand.to_string_lossy().into_owned());
                        break;
                    }
                }
                if found_path.is_some() {
                    break;
                }
            }
            if let Some(app_path) = found_path {
                let is_def = default_prog.contains(prog_hint);
                if is_def {
                    default_browser_id = (*id).to_string();
                    default_browser_name = (*name).to_string();
                    default_is_chromium = true;
                }
                browsers.push(DetectedBrowser {
                    id: (*id).to_string(),
                    name: (*name).to_string(),
                    app_path,
                    is_chromium: true,
                    is_default: is_def,
                    extensions_url: (*ext_url).to_string(),
                    download_url: (*dl_url).to_string(),
                });
            }
        }

        if default_browser_id.is_empty() {
            if default_prog.contains("firefox") {
                default_browser_id = "firefox".to_string();
                default_browser_name = "Firefox".to_string();
            } else {
                default_browser_id = "unknown".to_string();
                default_browser_name = "系统默认浏览器".to_string();
            }
        }

        browsers.sort_by_key(|a| std::cmp::Reverse(a.is_default));
        let recommended_browser_id = browsers.first().map(|b| b.id.clone());

        BrowserDetectionResult {
            default_browser_id,
            default_browser_name,
            default_is_chromium,
            recommended_browser_id,
            browsers,
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        BrowserDetectionResult {
            default_browser_id: "unknown".into(),
            default_browser_name: "系统默认浏览器".into(),
            default_is_chromium: false,
            recommended_browser_id: None,
            browsers: vec![],
        }
    }
}

pub fn stable_extension_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("chrome-extension")
}

pub fn resolve_bundled_extension_source(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("chrome-extension"));
        candidates.push(res_dir.join("chrome-extension"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("apps/desktop/src-tauri/resources/chrome-extension"));
        candidates.push(cwd.join("src-tauri/resources/chrome-extension"));
        candidates.push(cwd.join("resources/chrome-extension"));
        candidates.push(cwd.join("apps/extension"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("extension"));
            if let Some(grand) = parent.parent() {
                candidates.push(grand.join("apps/extension"));
            }
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources/chrome-extension"));
    if let Some(desktop_dir) = manifest_dir.parent() {
        if let Some(apps_dir) = desktop_dir.parent() {
            candidates.push(apps_dir.join("extension"));
        }
    }

    for cand in candidates {
        if cand.join("manifest.json").exists() {
            return Ok(cand);
        }
    }
    Err("未找到内置浏览器扩展资源，请先运行 `pnpm sync:assets` 或检查安装包完整性。".into())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("创建扩展目录失败: {e}"))?;
    let mut count = 0usize;
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取扩展源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".DS_Store" || name_str == "Thumbs.db" || name_str.starts_with("._") {
            continue;
        }
        let from = entry.path();
        let to = dst.join(&name);
        if from.is_dir() {
            count += copy_dir_recursive(&from, &to)?;
        } else if from.is_file() {
            std::fs::copy(&from, &to).map_err(|e| format!("复制扩展文件失败: {e}"))?;
            count += 1;
        }
    }
    Ok(count)
}

/// 幂等原地覆盖解压至固定非受限目录（保持扩展 ID 与本地存储不变），并写入一次性配对码文件
pub fn unpack_extension_to_stable_dir(
    src_dir: &Path,
    dst_dir: &Path,
    pair_nonce: &str,
    port: u16,
) -> Result<usize, String> {
    let copied = copy_dir_recursive(src_dir, dst_dir)?;
    write_ephemeral_pair_file(dst_dir, pair_nonce, port)?;
    Ok(copied)
}

/// 仅写入一次性 pairNonce 与端口号（严禁写入任何 API Key 或持久化 bridgeToken）
pub fn write_ephemeral_pair_file(dst_dir: &Path, pair_nonce: &str, port: u16) -> Result<(), String> {
    if !dst_dir.exists() {
        return Ok(());
    }
    let payload = serde_json::json!({
        "pairNonce": pair_nonce,
        "port": port,
        "issuedAt": Utc::now().timestamp_millis()
    });
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into());
    std::fs::write(dst_dir.join(".lucid-pair.json"), text)
        .map_err(|e| format!("写入扩展配对引导文件失败: {e}"))
}

pub fn copy_text_to_clipboard(text: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::io::Write;
        use std::process::{Command, Stdio};
        if let Ok(mut child) = Command::new("pbcopy").stdin(Stdio::piped()).spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            return child.wait().map(|s| s.success()).unwrap_or(false);
        }
        false
    }
    #[cfg(target_os = "windows")]
    {
        use std::io::Write;
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if let Ok(mut child) = Command::new("clip")
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::piped())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                // 使用带 BOM 的 UTF-16LE 避免中文 Windows OEM/CP936 下路径乱码
                let mut utf16_bytes = Vec::with_capacity(2 + text.len() * 2);
                utf16_bytes.extend_from_slice(&[0xFF, 0xFE]);
                for unit in text.encode_utf16() {
                    utf16_bytes.extend_from_slice(&unit.to_le_bytes());
                }
                let _ = stdin.write_all(&utf16_bytes);
            }
            return child.wait().map(|s| s.success()).unwrap_or(false);
        }
        false
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = text;
        false
    }
}

pub fn reveal_directory(dir: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = dir;
        false
    }
}

pub fn launch_browser_with_url(browser: &DetectedBrowser, url: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-a", &browser.app_path, url])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&browser.app_path)
            .arg(url)
            .spawn()
            .is_ok()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (browser, url);
        false
    }
}
