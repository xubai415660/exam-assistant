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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportExtensionResult {
    pub ok: bool,
    pub format: String,
    pub output_path: String,
    pub bytes: u64,
    pub revealed: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareExtensionResult {
    pub ready: bool,
    pub install_dir: String,
    pub display_path: String,
    pub file_count: usize,
    pub pair_nonce: String,
    pub native_drag_supported: bool,
    pub legacy_cleaned: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenExtensionsPageResult {
    pub ok: bool,
    pub opened_directly: bool,
    pub fallback_used: bool,
    pub clipboard_copied: bool,
    pub browser_id: String,
    pub browser_name: String,
    pub extensions_url: String,
    pub note: String,
}

#[derive(Debug, Clone)]
pub enum BundledExtensionSource {
    Zip(PathBuf),
    Dir(PathBuf),
}

fn user_home_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn unpack_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

/// 按可见性优先级返回候选扩展目录：
/// 1. `~/Documents/Lucid-Extension`（首选可见「文稿」目录）
/// 2. `~/Lucid-Extension`（macOS TCC 拒绝「文稿」访问时自动无缝兜底，免隐私弹窗）
/// 3. `app_data_dir/chrome-extension`（最终必可写兜底）
pub fn extension_dir_candidates(app_data_dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(home) = user_home_dir().filter(|p| p.is_dir()) {
        out.push(home.join("Documents").join("Lucid-Extension"));
        out.push(home.join("Lucid-Extension"));
    }
    out.push(app_data_dir.join("chrome-extension"));
    out
}

/// 固定可见的非隐藏稳定扩展目录（M10 规格）：
/// - macOS: `~/Documents/Lucid-Extension`
/// - Windows: `%USERPROFILE%\Documents\Lucid-Extension`
///
/// 若无法获取主目录则平滑回退 `app_data_dir/chrome-extension`。
pub fn stable_extension_dir(app_data_dir: &Path) -> PathBuf {
    extension_dir_candidates(app_data_dir)
        .into_iter()
        .next()
        .unwrap_or_else(|| app_data_dir.join("chrome-extension"))
}

/// 面向普通用户的可读短路径（如「文稿 / Lucid-Extension」）
pub fn human_readable_extension_path(dir: &Path) -> String {
    let dir_str = dir.to_string_lossy();
    if dir_str.contains("/Documents/Lucid-Extension") || dir_str.contains("\\Documents\\Lucid-Extension") {
        return "文稿 / Lucid-Extension".to_string();
    }
    if dir_str.ends_with("Lucid-Extension") {
        return "个人主目录 / Lucid-Extension".to_string();
    }
    dir_str.into_owned()
}

/// 若旧路径 `app_data_dir/chrome-extension` 残留历史扁平损坏目录，则安全清理避免困扰用户
pub fn cleanup_legacy_broken_extension_dir(app_data_dir: &Path) -> bool {
    let legacy = app_data_dir.join("chrome-extension");
    if !legacy.is_dir() {
        return false;
    }
    if validate_extension_dir_structure(&legacy).is_err() {
        return std::fs::remove_dir_all(&legacy).is_ok();
    }
    false
}

/// 强制清单完整性自检：解析 `manifest.json`，验证所有声明的 icons、default_icon、
/// service_worker、content_scripts 与 question-bank/index.html 100% 真实存在。
pub fn validate_extension_dir_structure(dir: &Path) -> Result<(), String> {
    let manifest_path = dir.join("manifest.json");
    if !manifest_path.is_file() {
        return Err("内置浏览器扩展缺少 manifest.json，请重新运行 `pnpm sync:assets` 或安装最新版客户端。".into());
    }
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("读取扩展 manifest.json 失败: {e}"))?;
    let manifest: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析扩展 manifest.json 失败: {e}"))?;

    let mut required: Vec<String> = vec![
        "desktop-bridge.js".to_string(),
        "question-bank/index.html".to_string(),
        "question-bank/vendor/read-excel-file.js".to_string(),
    ];

    if let Some(icons) = manifest.get("icons").and_then(|v| v.as_object()) {
        for v in icons.values() {
            if let Some(p) = v.as_str() {
                required.push(p.to_string());
            }
        }
    }
    if let Some(action) = manifest.get("action").and_then(|v| v.as_object()) {
        if let Some(popup) = action.get("default_popup").and_then(|v| v.as_str()) {
            required.push(popup.to_string());
        }
        match action.get("default_icon") {
            Some(serde_json::Value::String(p)) => required.push(p.clone()),
            Some(serde_json::Value::Object(map)) => {
                for v in map.values() {
                    if let Some(p) = v.as_str() {
                        required.push(p.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(sw) = manifest
        .get("background")
        .and_then(|b| b.get("service_worker"))
        .and_then(|v| v.as_str())
    {
        required.push(sw.to_string());
    }
    if let Some(scripts) = manifest.get("content_scripts").and_then(|v| v.as_array()) {
        for item in scripts {
            for key in ["js", "css"] {
                if let Some(arr) = item.get(key).and_then(|v| v.as_array()) {
                    for v in arr {
                        if let Some(p) = v.as_str() {
                            required.push(p.to_string());
                        }
                    }
                }
            }
        }
    }

    required.sort();
    required.dedup();

    let mut missing: Vec<String> = Vec::new();
    for rel in required {
        if rel.is_empty() || rel.contains("..") || rel.starts_with('/') || rel.contains('\\') {
            missing.push(format!("{rel}（非法路径）"));
            continue;
        }
        if !dir.join(&rel).is_file() {
            missing.push(rel);
        }
    }

    if !missing.is_empty() {
        return Err(format!(
            "浏览器扩展文件结构不完整（缺少 {}），请重新运行 `pnpm sync:assets` 或安装最新版客户端。",
            missing.join("、")
        ));
    }
    Ok(())
}

/// 优先定位单一防扁平化内嵌压缩包 `chrome-extension.zip`，开发态平滑回退 `apps/extension/` 源码目录
pub fn resolve_bundled_extension_source(app: &AppHandle) -> Result<BundledExtensionSource, String> {
    let mut zip_candidates: Vec<PathBuf> = Vec::new();
    let mut dir_candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        zip_candidates.push(res_dir.join("resources").join("chrome-extension.zip"));
        zip_candidates.push(res_dir.join("chrome-extension.zip"));
        dir_candidates.push(res_dir.join("resources").join("chrome-extension"));
        dir_candidates.push(res_dir.join("chrome-extension"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        zip_candidates.push(cwd.join("apps/desktop/src-tauri/resources/chrome-extension.zip"));
        zip_candidates.push(cwd.join("src-tauri/resources/chrome-extension.zip"));
        zip_candidates.push(cwd.join("resources/chrome-extension.zip"));
        dir_candidates.push(cwd.join("apps/extension"));
        dir_candidates.push(cwd.join("apps/desktop/src-tauri/resources/chrome-extension"));
        if let Some(parent) = cwd.parent() {
            dir_candidates.push(parent.join("extension"));
            if let Some(grand) = parent.parent() {
                dir_candidates.push(grand.join("apps/extension"));
            }
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    zip_candidates.push(manifest_dir.join("resources/chrome-extension.zip"));
    dir_candidates.push(manifest_dir.join("resources/chrome-extension"));
    if let Some(desktop_dir) = manifest_dir.parent() {
        if let Some(apps_dir) = desktop_dir.parent() {
            dir_candidates.push(apps_dir.join("extension"));
        }
    }

    for z in zip_candidates {
        if z.is_file() {
            return Ok(BundledExtensionSource::Zip(z));
        }
    }
    for d in &dir_candidates {
        if validate_extension_dir_structure(d).is_ok() {
            return Ok(BundledExtensionSource::Dir(d.clone()));
        }
    }
    for d in &dir_candidates {
        if d.join("manifest.json").exists() {
            validate_extension_dir_structure(d)?;
        }
    }
    Err("未找到内置浏览器扩展资源（chrome-extension.zip），请先运行 `pnpm sync:assets` 或检查安装包完整性。".into())
}

pub fn resolve_bundled_extension_package(app: &AppHandle, ext: &str) -> Option<PathBuf> {
    let file_name = format!("lucid-extension.{ext}");
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(
            res_dir
                .join("resources")
                .join("extension-packages")
                .join(&file_name),
        );
        candidates.push(res_dir.join("extension-packages").join(&file_name));
        if ext == "zip" {
            candidates.push(res_dir.join("resources").join("chrome-extension.zip"));
            candidates.push(res_dir.join("chrome-extension.zip"));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(
            cwd.join("apps/desktop/src-tauri/resources/extension-packages")
                .join(&file_name),
        );
        candidates.push(
            cwd.join("src-tauri/resources/extension-packages")
                .join(&file_name),
        );
        candidates.push(cwd.join("resources/extension-packages").join(&file_name));
        if ext == "zip" {
            candidates.push(cwd.join("apps/desktop/src-tauri/resources/chrome-extension.zip"));
            candidates.push(cwd.join("src-tauri/resources/chrome-extension.zip"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(
        manifest_dir
            .join("resources/extension-packages")
            .join(&file_name),
    );
    if ext == "zip" {
        candidates.push(manifest_dir.join("resources/chrome-extension.zip"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn clear_dir_contents(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    // 防御性护栏：仅允许清理专属扩展目录（或临时测试目录），杜绝误清用户主目录/文稿目录
    let dir_name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let in_temp = dir.starts_with(std::env::temp_dir());
    if !in_temp && dir_name != "Lucid-Extension" && dir_name != "chrome-extension" {
        return Err(format!(
            "拒绝清理非扩展专属目录：{}",
            dir.to_string_lossy()
        ));
    }
    let entries = std::fs::read_dir(dir).map_err(|e| format!("读取扩展目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let p = entry.path();
        if p.is_dir() {
            std::fs::remove_dir_all(&p).map_err(|e| format!("清理旧扩展子目录失败: {e}"))?;
        } else {
            std::fs::remove_file(&p).map_err(|e| format!("清理旧扩展文件失败: {e}"))?;
        }
    }
    Ok(())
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

/// 严格防 Zip Slip 安全解压单一扩展压缩包，完整保留嵌套目录结构（`icons/`、`question-bank/` 等）
pub fn extract_extension_zip_safe(zip_path: &Path, dst_dir: &Path) -> Result<usize, String> {
    use std::io::Read;
    use std::path::Component;

    const MAX_ENTRY_BYTES: u64 = 20 * 1024 * 1024;

    let file =
        std::fs::File::open(zip_path).map_err(|e| format!("打开内置扩展压缩包失败: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("解析内置扩展压缩包失败: {e}"))?;
    let mut count = 0usize;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取扩展压缩条目失败: {e}"))?;
        let raw_name = entry
            .name()
            .map_err(|e| format!("扩展压缩条目名非法: {e}"))?
            .into_owned();
        if raw_name.is_empty() || raw_name.ends_with('/') {
            continue;
        }
        if raw_name.contains('\\') || raw_name.contains(':') {
            return Err(format!("拦截到不安全的扩展压缩路径: {raw_name}"));
        }
        let rel_path = Path::new(&raw_name);
        let mut safe_rel = PathBuf::new();
        for comp in rel_path.components() {
            match comp {
                Component::Normal(part) => {
                    let s = part.to_string_lossy();
                    if s == "__MACOSX" || s == ".DS_Store" || s == "Thumbs.db" || s.starts_with("._") {
                        safe_rel.clear();
                        break;
                    }
                    safe_rel.push(part);
                }
                _ => {
                    return Err(format!("拦截到 Zip Slip 越权扩展路径: {raw_name}"));
                }
            }
        }
        if safe_rel.as_os_str().is_empty() {
            continue;
        }
        if entry.size() > MAX_ENTRY_BYTES {
            return Err(format!("扩展条目体积异常超限: {raw_name}"));
        }
        let out_path = dst_dir.join(&safe_rel);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建扩展子目录失败: {e}"))?;
        }
        let mut buf = Vec::with_capacity(entry.size() as usize);
        (&mut entry)
            .take(MAX_ENTRY_BYTES + 1)
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压扩展文件失败 ({raw_name}): {e}"))?;
        if buf.len() as u64 > MAX_ENTRY_BYTES {
            return Err(format!("扩展条目解压体积超限: {raw_name}"));
        }
        std::fs::write(&out_path, &buf)
            .map_err(|e| format!("写入扩展文件失败 ({raw_name}): {e}"))?;
        count += 1;
    }

    Ok(count)
}

fn unpack_extension_from_source_unlocked(
    src: &BundledExtensionSource,
    dst_dir: &Path,
    pair_nonce: &str,
    port: u16,
) -> Result<usize, String> {
    std::fs::create_dir_all(dst_dir).map_err(|e| format!("创建扩展目录失败: {e}"))?;
    clear_dir_contents(dst_dir)?;
    let copied = match src {
        BundledExtensionSource::Zip(zip_path) => extract_extension_zip_safe(zip_path, dst_dir)?,
        BundledExtensionSource::Dir(src_dir) => {
            validate_extension_dir_structure(src_dir)?;
            copy_dir_recursive(src_dir, dst_dir)?
        }
    };
    validate_extension_dir_structure(dst_dir)?;
    write_ephemeral_pair_file(dst_dir, pair_nonce, port)?;
    Ok(copied)
}

/// 从单一 `.zip` 或开发态目录幂等解压至指定目录（进程级加锁防 StrictMode 并发解压竞态）：
/// 先清空陈旧扁平文件 → 解压/复制完整嵌套结构 → 动态解析 `manifest.json` 完整性自检 → 写入一次性 `.lucid-pair.json`
pub fn unpack_extension_from_source(
    src: &BundledExtensionSource,
    dst_dir: &Path,
    pair_nonce: &str,
    port: u16,
) -> Result<usize, String> {
    let _guard = unpack_lock().lock().unwrap_or_else(|e| e.into_inner());
    unpack_extension_from_source_unlocked(src, dst_dir, pair_nonce, port)
}

/// 自动按优先级解压至首个可写可见目录（macOS TCC 拒绝「文稿」权限时自动无缝回退至 `~/Lucid-Extension` 再回退 `app_data_dir`）
pub fn unpack_extension_to_best_dir(
    src: &BundledExtensionSource,
    app_data_dir: &Path,
    pair_nonce: &str,
    port: u16,
) -> Result<(PathBuf, usize), String> {
    let _guard = unpack_lock().lock().unwrap_or_else(|e| e.into_inner());
    unpack_extension_to_candidates_unlocked(
        src,
        &extension_dir_candidates(app_data_dir),
        pair_nonce,
        port,
    )
}

fn unpack_extension_to_candidates_unlocked(
    src: &BundledExtensionSource,
    candidates: &[PathBuf],
    pair_nonce: &str,
    port: u16,
) -> Result<(PathBuf, usize), String> {
    let mut last_err = String::new();
    for cand in candidates {
        match unpack_extension_from_source_unlocked(src, cand, pair_nonce, port) {
            Ok(copied) => return Ok((cand.clone(), copied)),
            Err(err) => {
                // 若是内置包结构缺失/Zip Slip 等源包自身问题，直接暴露报错而非静默换目录掩盖
                if err.contains("文件结构不完整")
                    || err.contains("Zip Slip")
                    || err.contains("不安全的扩展压缩路径")
                    || err.contains("缺少 manifest.json")
                {
                    return Err(err);
                }
                last_err = err;
            }
        }
    }
    Err(if last_err.is_empty() {
        "未能找到可写的浏览器扩展目录，请检查系统文件夹访问权限。".into()
    } else {
        format!("写入浏览器扩展目录失败（已自动尝试备选目录）：{last_err}")
    })
}

/// 兼容旧调用签名（开发目录模式）
pub fn unpack_extension_to_stable_dir(
    src_dir: &Path,
    dst_dir: &Path,
    pair_nonce: &str,
    port: u16,
) -> Result<usize, String> {
    unpack_extension_from_source(
        &BundledExtensionSource::Dir(src_dir.to_path_buf()),
        dst_dir,
        pair_nonce,
        port,
    )
}

fn zip_dir_recursive(
    root: &Path,
    cur: &Path,
    writer: &mut zip::ZipWriter<std::fs::File>,
) -> Result<(), String> {
    use std::io::Write;
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let mut entries: Vec<_> = std::fs::read_dir(cur)
        .map_err(|e| format!("读取扩展目录失败: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".DS_Store"
            || name_str == "Thumbs.db"
            || name_str.starts_with("._")
            || name_str == ".lucid-pair.json"
        {
            continue;
        }
        let path = entry.path();
        let rel = path
            .strip_prefix(root)
            .map_err(|e| format!("计算扩展相对路径失败: {e}"))?;
        let rel_unix = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        if path.is_dir() {
            zip_dir_recursive(root, &path, writer)?;
        } else if path.is_file() {
            let bytes = std::fs::read(&path).map_err(|e| format!("读取扩展文件失败: {e}"))?;
            writer
                .start_file(&rel_unix, options)
                .map_err(|e| format!("写入 ZIP 条目失败: {e}"))?;
            writer
                .write_all(&bytes)
                .map_err(|e| format!("写入 ZIP 数据失败: {e}"))?;
        }
    }
    Ok(())
}

/// 从扩展目录现场生成保留完整子目录结构的标准 ZIP（作为离线兜底与单测验证）
pub fn write_extension_zip_from_dir(src_dir: &Path, dst_zip: &Path) -> Result<u64, String> {
    validate_extension_dir_structure(src_dir)?;
    if let Some(parent) = dst_zip.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建导出目录失败: {e}"))?;
    }
    let file =
        std::fs::File::create(dst_zip).map_err(|e| format!("创建 ZIP 导出文件失败: {e}"))?;
    let mut writer = zip::ZipWriter::new(file);
    zip_dir_recursive(src_dir, src_dir, &mut writer)?;
    writer
        .finish()
        .map_err(|e| format!("完成 ZIP 归档失败: {e}"))?;
    let meta = std::fs::metadata(dst_zip).map_err(|e| format!("读取导出文件大小失败: {e}"))?;
    Ok(meta.len())
}

/// 导出浏览器扩展安装包（支持 `.crx` CRX3 拖拽格式与 `.zip` 通用压缩包）并在文件管理器中选中高亮
pub fn export_extension_package(
    app: &AppHandle,
    format: &str,
    target_path: &Path,
) -> Result<ExportExtensionResult, String> {
    let fmt = format.trim().to_ascii_lowercase();
    if fmt != "crx" && fmt != "zip" {
        return Err("仅支持导出 `crx` 或 `zip` 格式的浏览器插件包。".into());
    }
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建保存目录失败: {e}"))?;
        }
    }

    let bytes = if fmt == "crx" {
        let bundled = resolve_bundled_extension_package(app, "crx").ok_or_else(|| {
            "未找到内置 `.crx` 扩展包，请先运行 `pnpm sync:assets` 或使用 `.zip` / 文件夹方式加载。".to_string()
        })?;
        let raw = std::fs::read(&bundled).map_err(|e| format!("读取内置 .crx 失败: {e}"))?;
        if raw.len() < 16 || &raw[..4] != b"Cr24" {
            return Err("内置 .crx 文件头校验失败，请重新同步构建资源。".into());
        }
        std::fs::write(target_path, &raw).map_err(|e| format!("保存 .crx 文件失败: {e}"))?;
        raw.len() as u64
    } else if let Some(bundled) = resolve_bundled_extension_package(app, "zip") {
        std::fs::copy(&bundled, target_path).map_err(|e| format!("保存 .zip 文件失败: {e}"))?;
        std::fs::metadata(target_path)
            .map(|m| m.len())
            .unwrap_or(0)
    } else {
        match resolve_bundled_extension_source(app)? {
            BundledExtensionSource::Zip(zip_src) => {
                std::fs::copy(&zip_src, target_path)
                    .map_err(|e| format!("保存 .zip 文件失败: {e}"))?;
                std::fs::metadata(target_path)
                    .map(|m| m.len())
                    .unwrap_or(0)
            }
            BundledExtensionSource::Dir(src_dir) => {
                write_extension_zip_from_dir(&src_dir, target_path)?
            }
        }
    };

    let revealed = reveal_directory(target_path);
    let output_path = target_path.to_string_lossy().into_owned();
    let note = if fmt == "crx" {
        "已导出 CRX3 插件包并在文件管理器高亮。在 Chrome/Edge 扩展页开启「开发者模式」后可直接拖入；若被浏览器策略拦截非商店 .crx，请直接拖入「文稿 / Lucid-Extension」文件夹。".to_string()
    } else {
        "已导出 ZIP 插件包并在文件管理器高亮。解压后在扩展页开启「开发者模式」，点击「加载未打包的扩展程序」（Edge 为「加载解压缩的扩展」）选择解压目录即可。".to_string()
    };

    Ok(ExportExtensionResult {
        ok: true,
        format: fmt,
        output_path,
        bytes,
        revealed,
        note,
    })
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

/// 在系统文件管理器中高亮选中目标文件夹或文件本身（方便直接拖入 Chrome 扩展页，不再陷入隐藏目录内部）
pub fn reveal_directory(dir: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(dir)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("explorer")
            .args(["/select,", &dir.to_string_lossy()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .is_ok()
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

/// 严格白名单校验扩展管理页 URL，杜绝任何 AppleScript / 命令行与非浏览器协议注入风险
pub fn is_safe_extensions_url(url: &str) -> bool {
    matches!(
        url,
        "chrome://extensions"
            | "edge://extensions"
            | "brave://extensions"
            | "vivaldi://extensions"
            | "opera://extensions"
            | "arc://extensions"
    )
}

#[cfg(target_os = "macos")]
fn run_osascript_with_timeout(script: &str, timeout: std::time::Duration) -> bool {
    use std::process::{Command, Stdio};
    let Ok(mut child) = Command::new("osascript")
        .args(["-e", script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };

    let deadline = std::time::Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// 一键直达目标浏览器的 `chrome://extensions` / `edge://extensions` 管理页：
/// - macOS 优先通过 AppleScript 激活并切换/新建扩展页标签（带 6 秒超时与 URL 白名单防护），失败平滑回退本地引导页并复制地址；
/// - Windows 直接将扩展页 URL 传给浏览器可执行文件启动，失败回退本地引导页。
pub fn open_browser_extensions_page(
    browser: &DetectedBrowser,
    guide_url: &str,
) -> OpenExtensionsPageResult {
    let ext_url = if is_safe_extensions_url(&browser.extensions_url) {
        browser.extensions_url.clone()
    } else {
        "chrome://extensions".to_string()
    };

    #[cfg(target_os = "macos")]
    {
        let app_name = match browser.id.as_str() {
            "chrome" => Some("Google Chrome"),
            "edge" => Some("Microsoft Edge"),
            "brave" => Some("Brave Browser"),
            "vivaldi" => Some("Vivaldi"),
            "opera" => Some("Opera"),
            "arc" => Some("Arc"),
            _ => None,
        };

        let mut direct_ok = false;
        if let Some(name) = app_name {
            let script = if name == "Arc" {
                format!(
                    r#"tell application "Arc"
  activate
  if (count of windows) = 0 then
    make new window
  end if
  tell front window
    make new tab with properties {{URL:"{ext_url}"}}
  end tell
end tell"#
                )
            } else {
                format!(
                    r#"tell application "{name}"
  activate
  set foundTab to false
  repeat with w in windows
    set idx to 1
    repeat with t in tabs of w
      try
        if (URL of t) starts with "{ext_url}" then
          set active tab index of w to idx
          set index of w to 1
          set foundTab to true
          exit repeat
        end if
      end try
      set idx to idx + 1
    end repeat
    if foundTab then exit repeat
  end repeat
  if not foundTab then
    if (count of windows) = 0 then
      make new window
      set URL of active tab of front window to "{ext_url}"
    else
      tell front window to make new tab with properties {{URL:"{ext_url}"}}
    end if
  end if
end tell"#
                )
            };

            direct_ok = run_osascript_with_timeout(&script, std::time::Duration::from_secs(6));
        }

        if direct_ok {
            return OpenExtensionsPageResult {
                ok: true,
                opened_directly: true,
                fallback_used: false,
                clipboard_copied: false,
                browser_id: browser.id.clone(),
                browser_name: browser.name.clone(),
                extensions_url: ext_url,
                note: format!("已为你直接打开 {} 扩展管理页，请拨开右上角「开发者模式」。", browser.name),
            };
        }

        let clipboard_copied = copy_text_to_clipboard(&ext_url);
        let fallback_opened = launch_browser_with_url(browser, guide_url);
        OpenExtensionsPageResult {
            ok: fallback_opened || clipboard_copied,
            opened_directly: false,
            fallback_used: true,
            clipboard_copied,
            browser_id: browser.id.clone(),
            browser_name: browser.name.clone(),
            extensions_url: ext_url.clone(),
            note: format!(
                "已为你复制 {ext_url}，请在 {} 地址栏按 ⌘V 回车打开扩展页并开启「开发者模式」。",
                browser.name
            ),
        }
    }

    #[cfg(target_os = "windows")]
    {
        let clipboard_copied = copy_text_to_clipboard(&ext_url);
        let direct_ok = std::process::Command::new(&browser.app_path)
            .arg(&ext_url)
            .spawn()
            .is_ok();
        if direct_ok {
            return OpenExtensionsPageResult {
                ok: true,
                opened_directly: true,
                fallback_used: false,
                clipboard_copied,
                browser_id: browser.id.clone(),
                browser_name: browser.name.clone(),
                extensions_url: ext_url,
                note: format!("已为你打开 {} 扩展管理页，请拨开右上角「开发者模式」。", browser.name),
            };
        }
        let fallback_opened = launch_browser_with_url(browser, guide_url);
        OpenExtensionsPageResult {
            ok: fallback_opened || clipboard_copied,
            opened_directly: false,
            fallback_used: true,
            clipboard_copied,
            browser_id: browser.id.clone(),
            browser_name: browser.name.clone(),
            extensions_url: ext_url.clone(),
            note: format!(
                "已为你复制 {ext_url}，请在 {} 地址栏按 Ctrl+V 回车打开扩展页并开启「开发者模式」。",
                browser.name
            ),
        }
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = guide_url;
        OpenExtensionsPageResult {
            ok: false,
            opened_directly: false,
            fallback_used: true,
            clipboard_copied: false,
            browser_id: browser.id.clone(),
            browser_name: browser.name.clone(),
            extensions_url: ext_url,
            note: "请在浏览器地址栏手动打开扩展管理页并开启开发者模式。".into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_valid_mock_extension(dir: &Path) {
        std::fs::create_dir_all(dir.join("icons")).unwrap();
        std::fs::create_dir_all(dir.join("question-bank/vendor")).unwrap();
        std::fs::write(
            dir.join("manifest.json"),
            r#"{
              "manifest_version": 3,
              "name": "Test",
              "version": "3.1.0",
              "icons": { "16": "icons/icon16.png", "128": "icons/icon128.png" },
              "action": { "default_popup": "popup.html", "default_icon": { "16": "icons/icon16.png" } },
              "background": { "service_worker": "background.js" },
              "content_scripts": [{ "matches": ["<all_urls>"], "js": ["content.js"] }]
            }"#,
        )
        .unwrap();
        std::fs::write(dir.join("background.js"), "// bg").unwrap();
        std::fs::write(dir.join("content.js"), "// content").unwrap();
        std::fs::write(dir.join("popup.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("desktop-bridge.js"), "// bridge").unwrap();
        std::fs::write(dir.join("icons/icon16.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(dir.join("icons/icon128.png"), b"\x89PNG\r\n\x1a\n").unwrap();
        std::fs::write(dir.join("question-bank/index.html"), "<html></html>").unwrap();
        std::fs::write(dir.join("question-bank/vendor/read-excel-file.js"), "// xlsx").unwrap();
    }

    #[test]
    fn unpack_extension_zip_preserves_subdirectories_cleans_stale_flat_files_and_validates_manifest() {
        let base = std::env::temp_dir().join(format!("lucid-ext-zip-test-{}", uuid::Uuid::new_v4()));
        let src = base.join("src");
        let zip_file = base.join("chrome-extension.zip");
        let dst = base.join("Lucid-Extension");
        create_valid_mock_extension(&src);
        write_extension_zip_from_dir(&src, &zip_file).unwrap();

        // 预埋旧版扁平化遗留的脏文件
        std::fs::create_dir_all(&dst).unwrap();
        std::fs::write(dst.join("icon16.png"), b"stale-flat").unwrap();
        std::fs::write(dst.join("index.html"), b"stale-flat").unwrap();

        let copied = unpack_extension_from_source(
            &BundledExtensionSource::Zip(zip_file),
            &dst,
            "nonce-zip-123",
            18766,
        )
        .unwrap();
        assert_eq!(copied, 9);
        assert!(dst.join("icons/icon16.png").is_file());
        assert!(dst.join("icons/icon128.png").is_file());
        assert!(dst.join("question-bank/index.html").is_file());
        assert!(dst.join("question-bank/vendor/read-excel-file.js").is_file());
        assert!(dst.join(".lucid-pair.json").is_file());
        // 旧版根目录扁平脏文件必须被彻底清理
        assert!(!dst.join("icon16.png").exists());
        assert!(!dst.join("index.html").exists());

        // 清单完整性自检：删除 icons/icon16.png 或 content.js 后必须拦截报错
        std::fs::remove_file(dst.join("icons/icon16.png")).unwrap();
        let err = validate_extension_dir_structure(&dst).unwrap_err();
        assert!(err.contains("icons/icon16.png"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn extract_extension_zip_rejects_zip_slip_traversal() {
        use std::io::Write;
        let base = std::env::temp_dir().join(format!("lucid-ext-slip-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let evil_zip = base.join("evil.zip");
        let dst = base.join("Lucid-Extension");
        std::fs::create_dir_all(&dst).unwrap();

        {
            let file = std::fs::File::create(&evil_zip).unwrap();
            let mut w = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            w.start_file("../escape.txt", opts).unwrap();
            w.write_all(b"evil").unwrap();
            w.finish().unwrap();
        }
        let err = extract_extension_zip_safe(&evil_zip, &dst).unwrap_err();
        assert!(err.contains("Zip Slip"));
        assert!(!base.join("escape.txt").exists());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn write_extension_zip_from_dir_preserves_icons_and_question_bank_subpaths() {
        let base = std::env::temp_dir().join(format!("lucid-zip-test-{}", uuid::Uuid::new_v4()));
        let src = base.join("src");
        let zip_path = base.join("out/lucid-ext.zip");
        create_valid_mock_extension(&src);
        std::fs::write(src.join(".lucid-pair.json"), r#"{"pairNonce":"secret"}"#).unwrap();

        let size = write_extension_zip_from_dir(&src, &zip_path).unwrap();
        assert!(size > 100);

        let file = std::fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut names: Vec<String> = Vec::new();
        for i in 0..archive.len() {
            names.push(
                archive
                    .by_index(i)
                    .unwrap()
                    .name()
                    .unwrap()
                    .into_owned(),
            );
        }
        assert!(names.contains(&"manifest.json".to_string()));
        assert!(names.contains(&"icons/icon16.png".to_string()));
        assert!(names.contains(&"question-bank/index.html".to_string()));
        assert!(names.contains(&"question-bank/vendor/read-excel-file.js".to_string()));
        // 导出 ZIP 严禁夹带临时配对文件
        assert!(!names.contains(&".lucid-pair.json".to_string()));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn is_safe_extensions_url_blocks_script_injection_payloads() {
        assert!(is_safe_extensions_url("chrome://extensions"));
        assert!(is_safe_extensions_url("edge://extensions"));
        assert!(is_safe_extensions_url("brave://extensions"));
        assert!(!is_safe_extensions_url("chrome://extensions\" & do shell script \"id"));
        assert!(!is_safe_extensions_url("javascript://extensions"));
        assert!(!is_safe_extensions_url("https://evil.example/extensions"));
        assert!(!is_safe_extensions_url("chrome://extensions\nquit"));
    }

    #[test]
    fn unpack_extension_to_candidates_falls_back_when_first_dir_blocked() {
        let base = std::env::temp_dir().join(format!("lucid-fallback-test-{}", uuid::Uuid::new_v4()));
        let src = base.join("src");
        create_valid_mock_extension(&src);

        // 用一个普通文件占住第 1 个候选路径，模拟 macOS TCC 拒绝创建/写入文稿目录
        std::fs::create_dir_all(&base).unwrap();
        let blocked_file = base.join("blocked-docs");
        std::fs::write(&blocked_file, b"not-a-dir").unwrap();
        let first_unwritable = blocked_file.join("Lucid-Extension");
        let second_writable = base.join("fallback-home").join("Lucid-Extension");

        let (chosen, copied) = unpack_extension_to_candidates_unlocked(
            &BundledExtensionSource::Dir(src),
            &[first_unwritable, second_writable.clone()],
            "nonce-fb",
            18766,
        )
        .unwrap();

        assert_eq!(chosen, second_writable);
        assert_eq!(copied, 9);
        assert!(chosen.join("icons/icon16.png").is_file());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn stable_extension_dir_uses_visible_documents_lucid_extension_folder() {
        let fallback = PathBuf::from("/tmp/com.lucid.desktop");
        let resolved = stable_extension_dir(&fallback);
        if user_home_dir().filter(|p| p.is_dir()).is_some() {
            assert_eq!(
                resolved.file_name().and_then(|n| n.to_str()),
                Some("Lucid-Extension")
            );
            assert!(
                resolved.to_string_lossy().contains("Documents"),
                "应落在用户可见的 Documents/Lucid-Extension 下，实际: {}",
                resolved.display()
            );
        } else {
            assert_eq!(resolved, fallback.join("chrome-extension"));
        }
    }
}
