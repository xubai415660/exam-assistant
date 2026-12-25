use serde::Serialize;
use std::net::{Ipv4Addr, UdpSocket};
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanInterfaceItem {
    pub name: String,
    pub ip: String,
    pub label: String,
    pub is_preferred: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDiscoveryResult {
    pub recommended_ip: String,
    pub interfaces: Vec<LanInterfaceItem>,
    pub skipped_virtual: Vec<String>,
}

/// 判断 IPv4 是否为可用于手机局域网直连的真实私有地址。
/// 严格过滤回环、链路本地、198.18.0.0/15（Clash FakeIP）与 100.64.0.0/10（CGNAT/Tailscale/代理 TUN）。
pub fn usable_lan_ip(value: &str) -> bool {
    let Ok(ip) = value.trim().parse::<Ipv4Addr>() else {
        return false;
    };
    if !ip.is_private() || ip.is_loopback() || ip.is_link_local() {
        return false;
    }
    let octets = ip.octets();
    // 198.18.0.0/15 (Clash / Mihomo FakeIP)
    if octets[0] == 198 && (octets[1] == 18 || octets[1] == 19) {
        return false;
    }
    // 100.64.0.0/10 (Carrier-Grade NAT / Tailscale / TUN)
    if octets[0] == 100 && (octets[1] & 0b1100_0000) == 64 {
        return false;
    }
    true
}

/// 判断网卡名称（macOS/Linux 或 Windows 适配器描述）是否属于虚拟/代理网卡。
pub fn is_virtual_interface_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    const UNIX_PREFIXES: &[&str] = &[
        "lo", "utun", "tun", "tap", "vmnet", "vboxnet", "virbr", "bridge", "docker", "awdl",
        "llw", "gif", "stf", "ipsec", "zt", "anpi", "veth", "br-", "wg", "tailscale",
    ];
    if UNIX_PREFIXES.iter().any(|p| lower.starts_with(p)) {
        return true;
    }
    const VIRTUAL_KEYWORDS: &[&str] = &[
        "vethernet",
        "wsl",
        "vmware",
        "virtualbox",
        "hyper-v",
        "clash",
        "mihomo",
        "meta",
        "wintun",
        "wireguard",
        "tailscale",
        "zerotier",
        "tap-",
        "loopback",
        "bluetooth",
        "teredo",
        "isatap",
        "vpn",
        "docker",
        "sangfor",
        "easyconnect",
    ];
    VIRTUAL_KEYWORDS.iter().any(|kw| lower.contains(kw))
}

/// 解析 macOS/BSD `ifconfig` 输出，提取物理网卡与被跳过的虚拟网卡。
pub fn parse_unix_ifconfig(output: &str) -> (Vec<LanInterfaceItem>, Vec<String>) {
    let mut interfaces: Vec<LanInterfaceItem> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut current_iface = String::new();
    let mut seen_ips = std::collections::HashSet::new();

    for line in output.lines() {
        if !line.is_empty() && !line.starts_with(char::is_whitespace) {
            if let Some((name, _)) = line.split_once(':') {
                current_iface = name.trim().to_string();
            }
            continue;
        }
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("inet ") {
            let ip = rest.split_whitespace().next().unwrap_or("");
            if ip.is_empty() || ip == "127.0.0.1" {
                continue;
            }
            if is_virtual_interface_name(&current_iface) || !usable_lan_ip(ip) {
                if !current_iface.is_empty()
                    && !current_iface.starts_with("lo")
                    && !skipped.iter().any(|s| s == &current_iface)
                {
                    skipped.push(current_iface.clone());
                }
                continue;
            }
            if seen_ips.insert(ip.to_string()) {
                let is_preferred = current_iface == "en0" || current_iface == "en1";
                let label = match current_iface.as_str() {
                    "en0" => format!("Wi-Fi / 以太网 (en0 · {ip})"),
                    "en1" => format!("局域网网卡 (en1 · {ip})"),
                    _ => format!("{current_iface} ({ip})"),
                };
                interfaces.push(LanInterfaceItem {
                    name: current_iface.clone(),
                    ip: ip.to_string(),
                    label,
                    is_preferred,
                });
            }
        }
    }

    interfaces.sort_by(|a, b| {
        b.is_preferred
            .cmp(&a.is_preferred)
            .then_with(|| a.name.cmp(&b.name))
    });
    (interfaces, skipped)
}

/// 解析 Windows `ipconfig` 输出，跳过虚拟网卡与代理适配器。
pub fn parse_windows_ipconfig(output: &str) -> (Vec<LanInterfaceItem>, Vec<String>) {
    let mut interfaces: Vec<LanInterfaceItem> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();
    let mut current_adapter = String::new();
    let mut seen_ips = std::collections::HashSet::new();

    for raw_line in output.lines() {
        let line = raw_line.trim_end();
        if line.is_empty() {
            continue;
        }
        if !line.starts_with(char::is_whitespace) && (line.ends_with(':') || line.ends_with('：')) {
            current_adapter = line
                .trim_end_matches([':', '：'])
                .trim()
                .to_string();
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if !lower.contains("ipv4") && !lower.contains("ip address") {
            continue;
        }
        let ip_candidate = line
            .rsplit_once(':')
            .or_else(|| line.rsplit_once('：'))
            .map(|(_, rhs)| {
                rhs.trim()
                    .trim_end_matches("(首选)")
                    .trim_end_matches("(Preferred)")
                    .trim()
            })
            .unwrap_or("");
        let ip = ip_candidate
            .split(|c: char| !(c.is_ascii_digit() || c == '.'))
            .find(|seg| seg.split('.').count() == 4)
            .unwrap_or("");
        if ip.is_empty() || ip == "127.0.0.1" {
            continue;
        }
        if is_virtual_interface_name(&current_adapter) || !usable_lan_ip(ip) {
            if !current_adapter.is_empty() && !skipped.iter().any(|s| s == &current_adapter) {
                skipped.push(current_adapter.clone());
            }
            continue;
        }
        if seen_ips.insert(ip.to_string()) {
            let adapter_lower = current_adapter.to_ascii_lowercase();
            let is_preferred = adapter_lower.contains("wi-fi")
                || adapter_lower.contains("wlan")
                || adapter_lower.contains("无线")
                || adapter_lower.contains("ethernet")
                || adapter_lower.contains("以太网");
            let label = if current_adapter.is_empty() {
                ip.to_string()
            } else {
                format!("{current_adapter} ({ip})")
            };
            interfaces.push(LanInterfaceItem {
                name: current_adapter.clone(),
                ip: ip.to_string(),
                label,
                is_preferred,
            });
        }
    }

    interfaces.sort_by_key(|a| std::cmp::Reverse(a.is_preferred));
    (interfaces, skipped)
}

fn udp_fallback_ip() -> Option<String> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("8.8.8.8:80").ok()?;
    let ip = sock.local_addr().ok()?.ip().to_string();
    if usable_lan_ip(&ip) {
        Some(ip)
    } else {
        None
    }
}

/// 探测本机所有真实物理局域网 IPv4 网卡（跨 macOS / Windows，全程无黑框）。
pub fn discover_lan_interfaces() -> LanDiscoveryResult {
    let (mut interfaces, skipped_virtual) = {
        #[cfg(target_os = "macos")]
        {
            match Command::new("ifconfig").output() {
                Ok(out) if out.status.success() => {
                    parse_unix_ifconfig(&String::from_utf8_lossy(&out.stdout))
                }
                _ => (Vec::new(), Vec::new()),
            }
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            // 通过 chcp 65001 切换 UTF-8 输出，避免中文 Windows GBK/CP936 导致适配器名乱码
            match Command::new("cmd")
                .args(["/C", "chcp 65001 >nul && ipconfig"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
            {
                Ok(out) if out.status.success() => {
                    parse_windows_ipconfig(&String::from_utf8_lossy(&out.stdout))
                }
                _ => (Vec::new(), Vec::new()),
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            (Vec::new(), Vec::new())
        }
    };

    if interfaces.is_empty() {
        if let Some(ip) = udp_fallback_ip() {
            interfaces.push(LanInterfaceItem {
                name: "default".to_string(),
                ip: ip.clone(),
                label: format!("默认局域网 ({ip})"),
                is_preferred: true,
            });
        }
    }

    let recommended_ip = interfaces
        .first()
        .map(|i| i.ip.clone())
        .unwrap_or_default();

    LanDiscoveryResult {
        recommended_ip,
        interfaces,
        skipped_virtual,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_virtual_networks_and_virtual_adapters() {
        assert!(usable_lan_ip("192.168.1.25"));
        assert!(usable_lan_ip("10.0.0.18"));
        assert!(usable_lan_ip("172.16.10.2"));

        // 过滤回环、链路本地、Clash FakeIP、CGNAT/Tailscale 与公网地址
        assert!(!usable_lan_ip("127.0.0.1"));
        assert!(!usable_lan_ip("169.254.12.34"));
        assert!(!usable_lan_ip("198.18.0.1"));
        assert!(!usable_lan_ip("198.19.255.254"));
        assert!(!usable_lan_ip("100.64.0.1"));
        assert!(!usable_lan_ip("100.100.1.2"));
        assert!(!usable_lan_ip("8.8.8.8"));

        // 过滤虚拟网卡名称
        assert!(is_virtual_interface_name("utun3"));
        assert!(is_virtual_interface_name("docker0"));
        assert!(is_virtual_interface_name("bridge100"));
        assert!(is_virtual_interface_name("vEthernet (WSL)"));
        assert!(is_virtual_interface_name("Clash Meta Tunnel"));
        assert!(is_virtual_interface_name("VMware Network Adapter VMnet8"));
        assert!(!is_virtual_interface_name("en0"));
        assert!(!is_virtual_interface_name("Wireless LAN adapter Wi-Fi"));
    }

    #[test]
    fn parses_ifconfig_and_ipconfig_preferring_physical_nics() {
        let mac_sample = r#"
lo0: flags=8049<UP,LOOPBACK,RUNNING,MULTICAST> mtu 16384
	inet 127.0.0.1 netmask 0xff000000
utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1500
	inet 198.18.0.1 --> 198.18.0.1 netmask 0xffff0000
en0: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet 192.168.31.88 netmask 0xffffff00 broadcast 192.168.31.255
bridge100: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet 192.168.64.1 netmask 0xffffff00 broadcast 192.168.64.255
"#;
        let (nics, skipped) = parse_unix_ifconfig(mac_sample);
        assert_eq!(nics.len(), 1);
        assert_eq!(nics[0].ip, "192.168.31.88");
        assert!(skipped.iter().any(|s| s == "utun4"));
        assert!(skipped.iter().any(|s| s == "bridge100"));

        let win_sample = r#"
Ethernet adapter vEthernet (WSL):
   IPv4 Address. . . . . . . . . . . : 172.24.160.1

Wireless LAN adapter Wi-Fi:
   IPv4 Address. . . . . . . . . . . : 192.168.1.42(Preferred)
"#;
        let (wnics, wskipped) = parse_windows_ipconfig(win_sample);
        assert_eq!(wnics.len(), 1);
        assert_eq!(wnics[0].ip, "192.168.1.42");
        assert!(wskipped.iter().any(|s| s.contains("WSL")));
    }
}
