use serde::Serialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelStatusSnapshot {
    pub binary_found: bool,
    pub binary_path: String,
    pub enabled: bool,
    pub status: String, // "stopped" | "starting" | "connected" | "error"
    pub protocol: String,
    pub public_url: String,
    pub last_error: String,
}

/// 探测本机已安装的 `cloudflared` 路径（绝不弹窗）。
pub fn detect_cloudflared_binary() -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        let bin_name = if cfg!(target_os = "windows") {
            "cloudflared.exe"
        } else {
            "cloudflared"
        };
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for p in [
            "/opt/homebrew/bin/cloudflared",
            "/usr/local/bin/cloudflared",
            "/opt/local/bin/cloudflared",
        ] {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                return Some(pb);
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for p in [
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
            r"C:\Program Files\cloudflared\cloudflared.exe",
        ] {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                return Some(pb);
            }
        }
    }

    None
}

/// 从 cloudflared stderr 文本中提取 trycloudflare.com 公网 URL。
pub fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let idx = line.find("https://")?;
    let rest = &line[idx..];
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | ':' | '/')))
        .unwrap_or(rest.len());
    let candidate = rest[..end].trim_end_matches('/');
    if candidate.to_ascii_lowercase().ends_with(".trycloudflare.com") {
        Some(candidate.to_string())
    } else {
        None
    }
}

struct TunnelInner {
    enabled: bool,
    status: String,
    protocol: String,
    public_url: String,
    last_error: String,
    child: Option<Child>,
    generation: u64,
}

#[derive(Clone)]
pub struct TunnelManager {
    inner: Arc<Mutex<TunnelInner>>,
}

impl TunnelManager {
    pub fn new(initial_protocol: String) -> Self {
        let protocol = normalize_protocol(&initial_protocol);
        Self {
            inner: Arc::new(Mutex::new(TunnelInner {
                enabled: false,
                status: "stopped".to_string(),
                protocol,
                public_url: String::new(),
                last_error: String::new(),
                child: None,
                generation: 0,
            })),
        }
    }

    pub fn snapshot(&self) -> TunnelStatusSnapshot {
        let bin = detect_cloudflared_binary();
        let inner = self.inner.lock().unwrap();
        TunnelStatusSnapshot {
            binary_found: bin.is_some(),
            binary_path: bin
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            enabled: inner.enabled,
            status: inner.status.clone(),
            protocol: inner.protocol.clone(),
            public_url: inner.public_url.clone(),
            last_error: inner.last_error.clone(),
        }
    }

    pub fn public_url(&self) -> String {
        self.inner.lock().unwrap().public_url.clone()
    }

    /// 静默拉起无黑框 cloudflared Quick Tunnel，并通过回调通知公网地址或状态变化。
    pub fn start<F>(
        &self,
        local_port: u16,
        protocol: &str,
        on_change: F,
    ) -> Result<TunnelStatusSnapshot, String>
    where
        F: Fn() + Send + Sync + 'static,
    {
        let bin = detect_cloudflared_binary().ok_or_else(|| {
            "本机未检测到 cloudflared（macOS 可执行 brew install cloudflared，Windows 可执行 winget install Cloudflare.cloudflared）。".to_string()
        })?;
        let proto = normalize_protocol(protocol);

        // 先停止旧进程，杜绝孤儿进程
        self.stop_sync();

        let mut cmd = Command::new(&bin);
        cmd.arg("tunnel")
            .arg("--no-autoupdate")
            .arg("--url")
            .arg(format!("http://127.0.0.1:{local_port}"))
            .arg("--protocol")
            .arg(&proto)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // Windows 严防闪现/弹出黑框：强制设置 CREATE_NO_WINDOW (0x08000000)
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("静默启动 cloudflared 失败: {e}"))?;
        let stderr = child.stderr.take();

        let gen = {
            let mut inner = self.inner.lock().unwrap();
            inner.generation = inner.generation.wrapping_add(1);
            inner.enabled = true;
            inner.status = "starting".to_string();
            inner.protocol = proto;
            inner.public_url.clear();
            inner.last_error.clear();
            inner.child = Some(child);
            inner.generation
        };

        let on_change = Arc::new(on_change);
        on_change();

        if let Some(stderr_pipe) = stderr {
            let manager = self.clone();
            let cb = on_change.clone();
            tauri::async_runtime::spawn(async move {
                let mut reader = BufReader::new(stderr_pipe).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut changed = false;
                    {
                        let mut inner = manager.inner.lock().unwrap();
                        if inner.generation != gen || !inner.enabled {
                            break;
                        }
                        if let Some(url) = extract_trycloudflare_url(&line) {
                            if inner.public_url != url {
                                inner.public_url = url;
                                inner.status = "connected".to_string();
                                inner.last_error.clear();
                                changed = true;
                            }
                        } else if line.contains("Registered tunnel connection")
                            || line.contains("Connection registered")
                        {
                            if !inner.public_url.is_empty() && inner.status != "connected" {
                                inner.status = "connected".to_string();
                                inner.last_error.clear();
                                changed = true;
                            }
                        } else if line.to_ascii_lowercase().contains("failed to request quick tunnel")
                            || line.to_ascii_lowercase().contains("unable to establish connection")
                            || line.to_ascii_lowercase().contains("too many requests")
                        {
                            inner.last_error = line.chars().take(180).collect();
                            changed = true;
                        }
                    }
                    if changed {
                        cb();
                    }
                }

                // 进程退出收尾：在锁外严格 kill + wait 回收 child，杜绝僵尸进程
                let (exited_unexpectedly, child_to_reap) = {
                    let mut inner = manager.inner.lock().unwrap();
                    if inner.generation == gen && inner.enabled {
                        let child_opt = inner.child.take();
                        inner.enabled = false;
                        inner.public_url.clear();
                        inner.status = "error".to_string();
                        if inner.last_error.is_empty() {
                            inner.last_error =
                                "cloudflared 隧道进程已退出，请检查网络或切换 http2 协议重试。".to_string();
                        }
                        (true, child_opt)
                    } else {
                        (false, None)
                    }
                };
                if let Some(mut c) = child_to_reap {
                    let _ = c.start_kill();
                    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), c.wait()).await;
                }
                if exited_unexpectedly {
                    cb();
                }
            });
        }

        Ok(self.snapshot())
    }

    /// 异步停止隧道并严格 kill + wait 回收子进程。
    pub async fn stop(&self) -> TunnelStatusSnapshot {
        let child_opt = {
            let mut inner = self.inner.lock().unwrap();
            inner.generation = inner.generation.wrapping_add(1);
            inner.enabled = false;
            inner.status = "stopped".to_string();
            inner.public_url.clear();
            inner.last_error.clear();
            inner.child.take()
        };
        if let Some(mut child) = child_opt {
            let _ = child.start_kill();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
        }
        self.snapshot()
    }

    /// 同步终止入口（用于桌面端退出钩子，严格杜绝孤儿进程）。
    pub fn stop_sync(&self) {
        let child_opt = {
            let mut inner = self.inner.lock().unwrap();
            inner.generation = inner.generation.wrapping_add(1);
            inner.enabled = false;
            inner.status = "stopped".to_string();
            inner.public_url.clear();
            inner.last_error.clear();
            inner.child.take()
        };
        if let Some(mut child) = child_opt {
            let _ = child.start_kill();
            for _ in 0..15 {
                if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
    }
}

pub fn normalize_protocol(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "http2" => "http2".to_string(),
        "quic" => "quic".to_string(),
        _ => "auto".to_string(),
    }
}
