use keyring::Entry;
use serde::Serialize;

const SERVICE_NAME: &str = "com.lucid.desktop";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultRoundtripResult {
    pub ok: bool,
    pub backend: String,
    pub masked_preview: String,
    pub cleaned_up: bool,
    pub error: Option<String>,
}

pub fn mask_secret(secret: &str) -> String {
    let trimmed = secret.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    if chars.len() <= 8 {
        return "••••••••".to_string();
    }
    let prefix: String = chars.iter().take(4).collect();
    let suffix: String = chars.iter().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{prefix}••••{suffix}")
}

pub fn set_secret(account: &str, secret: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account).map_err(|e| format!("初始化钥匙串句柄失败: {e}"))?;
    entry
        .set_password(secret)
        .map_err(|e| format!("写入系统钥匙串失败: {e}"))
}

pub fn get_secret(account: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(SERVICE_NAME, account).map_err(|e| format!("初始化钥匙串句柄失败: {e}"))?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("读取系统钥匙串失败: {e}")),
    }
}

pub fn delete_secret(account: &str) -> Result<(), String> {
    let entry = Entry::new(SERVICE_NAME, account).map_err(|e| format!("初始化钥匙串句柄失败: {e}"))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("删除系统钥匙串失败: {e}")),
    }
}

pub fn run_roundtrip_probe(sample_secret: Option<String>) -> VaultRoundtripResult {
    let backend = if cfg!(target_os = "macos") {
        "macOS Keychain (apple-native)"
    } else if cfg!(target_os = "windows") {
        "Windows Credential Manager"
    } else {
        "System Keyring"
    }
    .to_string();

    let account = format!("__lucid_m1_probe_{}", uuid::Uuid::new_v4());
    let secret = sample_secret
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "sk-lucid-probe-2026-verify".to_string());

    if let Err(err) = set_secret(&account, &secret) {
        return VaultRoundtripResult {
            ok: false,
            backend,
            masked_preview: String::new(),
            cleaned_up: false,
            error: Some(err),
        };
    }

    let read_back = match get_secret(&account) {
        Ok(Some(v)) => v,
        Ok(None) => {
            let _ = delete_secret(&account);
            return VaultRoundtripResult {
                ok: false,
                backend,
                masked_preview: String::new(),
                cleaned_up: true,
                error: Some("写入后未读回密钥".into()),
            };
        }
        Err(err) => {
            let _ = delete_secret(&account);
            return VaultRoundtripResult {
                ok: false,
                backend,
                masked_preview: String::new(),
                cleaned_up: true,
                error: Some(err),
            };
        }
    };

    let cleaned = delete_secret(&account).is_ok();
    VaultRoundtripResult {
        ok: read_back == secret && cleaned,
        backend,
        masked_preview: mask_secret(&read_back),
        cleaned_up: cleaned,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_masking_never_exposes_middle() {
        assert_eq!(mask_secret("sk-1234567890abcdef"), "sk-1••••cdef");
        assert_eq!(mask_secret("short"), "••••••••");
    }
}
