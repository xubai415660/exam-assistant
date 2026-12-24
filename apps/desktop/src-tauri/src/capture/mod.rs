use crate::ocr::check_screen_permission;
use base64::Engine;
use chrono::Local;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageBuffer, Rgb};
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "windows", test))]
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use tauri::AppHandle;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhysicalRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorDescriptor {
    pub id: String,
    pub name: String,
    pub is_primary: bool,
    pub scale_factor: f64,
    pub logical_rect: LogicalRect,
    pub physical_rect: PhysicalRect,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub monitor_id: String,
    pub monitor_name: String,
    pub scale_factor: f64,
    pub logical_rect: LogicalRect,
    pub physical_rect: PhysicalRect,
}

#[derive(Debug, Clone)]
pub struct ProcessedCapture {
    pub raw_png_bytes: Vec<u8>,
    pub jpeg_bytes: Vec<u8>,
    pub image_data_url: String,
    pub screenshot_rel_path: String,
    pub thumb_rel_path: String,
    pub dhash: String,
    pub width: u32,
    pub height: u32,
}

/// 枚举当前所有可用显示器，统一记录物理像素与逻辑坐标双坐标系
pub fn list_monitors(app: &AppHandle) -> Result<Vec<MonitorDescriptor>, String> {
    let primary_pos = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y));

    let monitors = app
        .available_monitors()
        .map_err(|e| format!("枚举系统显示器失败: {e}"))?;

    let mut out = Vec::with_capacity(monitors.len());
    for (idx, m) in monitors.into_iter().enumerate() {
        let pos = m.position();
        let size = m.size();
        let scale = m.scale_factor().max(0.5);
        let name = m
            .name()
            .cloned()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("显示器 {}", idx + 1));
        let is_primary = primary_pos
            .map(|(px, py)| px == pos.x && py == pos.y)
            .unwrap_or(idx == 0);
        let id = format!("mon-{idx}-{}x{}-{}-{}", size.width, size.height, pos.x, pos.y);
        let logical_rect = LogicalRect {
            x: (pos.x as f64) / scale,
            y: (pos.y as f64) / scale,
            width: (size.width as f64) / scale,
            height: (size.height as f64) / scale,
        };
        let physical_rect = PhysicalRect {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        };
        out.push(MonitorDescriptor {
            id,
            name,
            is_primary,
            scale_factor: scale,
            logical_rect,
            physical_rect,
        });
    }
    Ok(out)
}

/// 依据实时显示器边界与 DPI 缩放比校正框选/监控区双坐标系，避免多屏混合缩放漂移
pub fn calibrate_region(
    region: &CaptureRegion,
    monitors: &[MonitorDescriptor],
) -> CaptureRegion {
    let target = monitors
        .iter()
        .find(|m| m.id == region.monitor_id)
        .or_else(|| monitors.iter().find(|m| m.name == region.monitor_name))
        .or_else(|| {
            // 按逻辑中心点回退匹配所属显示器
            let cx = region.logical_rect.x + region.logical_rect.width / 2.0;
            let cy = region.logical_rect.y + region.logical_rect.height / 2.0;
            monitors.iter().find(|m| {
                cx >= m.logical_rect.x
                    && cx <= m.logical_rect.x + m.logical_rect.width
                    && cy >= m.logical_rect.y
                    && cy <= m.logical_rect.y + m.logical_rect.height
            })
        })
        .or_else(|| monitors.iter().find(|m| m.is_primary))
        .or_else(|| monitors.first());

    let Some(mon) = target else {
        return region.clone();
    };

    let scale = mon.scale_factor.max(0.5);
    let min_x = mon.logical_rect.x;
    let min_y = mon.logical_rect.y;
    let max_x = mon.logical_rect.x + mon.logical_rect.width;
    let max_y = mon.logical_rect.y + mon.logical_rect.height;

    let lx = region.logical_rect.x.clamp(min_x, (max_x - 16.0).max(min_x));
    let ly = region.logical_rect.y.clamp(min_y, (max_y - 16.0).max(min_y));
    let lw = region
        .logical_rect
        .width
        .max(16.0)
        .min((max_x - lx).max(16.0));
    let lh = region
        .logical_rect
        .height
        .max(16.0)
        .min((max_y - ly).max(16.0));

    let rel_lx = lx - mon.logical_rect.x;
    let rel_ly = ly - mon.logical_rect.y;
    let px = mon.physical_rect.x + (rel_lx * scale).round() as i32;
    let py = mon.physical_rect.y + (rel_ly * scale).round() as i32;
    let pw = ((lw * scale).round() as u32)
        .max(16)
        .min(mon.physical_rect.width.max(16));
    let ph = ((lh * scale).round() as u32)
        .max(16)
        .min(mon.physical_rect.height.max(16));

    CaptureRegion {
        monitor_id: mon.id.clone(),
        monitor_name: mon.name.clone(),
        scale_factor: scale,
        logical_rect: LogicalRect {
            x: lx,
            y: ly,
            width: lw,
            height: lh,
        },
        physical_rect: PhysicalRect {
            x: px,
            y: py,
            width: pw,
            height: ph,
        },
    }
}

pub fn monitor_to_full_region(mon: &MonitorDescriptor) -> CaptureRegion {
    CaptureRegion {
        monitor_id: mon.id.clone(),
        monitor_name: mon.name.clone(),
        scale_factor: mon.scale_factor,
        logical_rect: mon.logical_rect.clone(),
        physical_rect: mon.physical_rect.clone(),
    }
}

/// 跨平台区域截屏，返回原始 PNG 字节流
pub fn capture_region_png(region: &CaptureRegion) -> Result<Vec<u8>, String> {
    let perm = check_screen_permission();
    if !perm.granted {
        return Err("尚未授予屏幕录制权限，请先在系统设置中勾选「知微 · Lucid」并重启应用。".into());
    }

    #[cfg(target_os = "macos")]
    {
        let x = region.logical_rect.x.round() as i32;
        let y = region.logical_rect.y.round() as i32;
        let w = (region.logical_rect.width.round() as i32).max(16);
        let h = (region.logical_rect.height.round() as i32).max(16);
        let rect_arg = format!("{x},{y},{w},{h}");
        let tmp_path =
            std::env::temp_dir().join(format!("lucid_reg_{}.png", uuid::Uuid::new_v4()));

        let status = std::process::Command::new("/usr/sbin/screencapture")
            .args(["-x", "-t", "png", "-R", &rect_arg])
            .arg(&tmp_path)
            .status()
            .map_err(|e| format!("调用 macOS screencapture 失败: {e}"))?;

        if !status.success() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("系统区域截屏失败（exit={status}）"));
        }
        let bytes = std::fs::read(&tmp_path)
            .map_err(|e| format!("读取截屏临时文件失败: {e}"))?;
        let _ = std::fs::remove_file(&tmp_path);
        if bytes.is_empty() {
            return Err("截屏结果为空，请确认已开启屏幕录制权限".into());
        }
        Ok(bytes)
    }

    #[cfg(target_os = "windows")]
    {
        capture_windows_gdi(region)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = region;
        Err("当前操作系统暂不支持桌面区域截屏".into())
    }
}

#[cfg(target_os = "windows")]
fn capture_windows_gdi(region: &CaptureRegion) -> Result<Vec<u8>, String> {
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        SRCCOPY,
    };

    let x = region.physical_rect.x;
    let y = region.physical_rect.y;
    let w = region.physical_rect.width.max(16) as i32;
    let h = region.physical_rect.height.max(16) as i32;

    unsafe {
        let hdc_screen = GetDC(None);
        if hdc_screen.is_invalid() {
            return Err("获取桌面 DC 失败".into());
        }
        let hdc_mem = CreateCompatibleDC(hdc_screen);
        let hbm = CreateCompatibleBitmap(hdc_screen, w, h);
        let old = SelectObject(hdc_mem, hbm);
        let ok = BitBlt(hdc_mem, 0, 0, w, h, hdc_screen, x, y, SRCCOPY).is_ok();

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (w as usize) * (h as usize) * 4];
        if ok {
            let _ = GetDIBits(
                hdc_mem,
                hbm,
                0,
                h as u32,
                Some(bgra.as_mut_ptr() as *mut _),
                &mut bmi,
                DIB_RGB_COLORS,
            );
        }

        SelectObject(hdc_mem, old);
        let _ = DeleteObject(hbm);
        let _ = DeleteDC(hdc_mem);
        ReleaseDC(None, hdc_screen);

        if !ok {
            return Err("Windows BitBlt 截屏失败".into());
        }

        let mut rgba = Vec::with_capacity(bgra.len());
        for chunk in bgra.as_chunks::<4>().0 {
            rgba.push(chunk[2]);
            rgba.push(chunk[1]);
            rgba.push(chunk[0]);
            rgba.push(255);
        }
        let img = ImageBuffer::<image::Rgba<u8>, _>::from_raw(w as u32, h as u32, rgba)
            .ok_or_else(|| "构造截屏图像缓冲失败".to_string())?;
        let dyn_img = DynamicImage::ImageRgba8(img);
        let mut png_buf = Cursor::new(Vec::new());
        dyn_img
            .write_to(&mut png_buf, image::ImageFormat::Png)
            .map_err(|e| format!("编码 PNG 失败: {e}"))?;
        Ok(png_buf.into_inner())
    }
}

/// 按 PRD 4.2 规格返回目标最大边/宽与 JPEG 质量
pub fn compression_spec(mode: &str, image_detail: &str) -> (u32, u8) {
    match image_detail.trim().to_ascii_lowercase().as_str() {
        "low" => (960, 70),
        "high" => (1920, 90),
        _ => match mode {
            "fullscreen" => (1280, 76),
            _ => (1360, 84),
        },
    }
}

/// 将任意图像以纯白底合成 RGB，消除透明通道避免深色/透明文字失真
fn composite_white_rgb(img: &DynamicImage) -> ImageBuffer<Rgb<u8>, Vec<u8>> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = ImageBuffer::new(w, h);
    for (x, y, px) in rgba.enumerate_pixels() {
        let a = (px[3] as f32) / 255.0;
        let inv = 1.0 - a;
        let r = ((px[0] as f32) * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        let g = ((px[1] as f32) * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        let b = ((px[2] as f32) * a + 255.0 * inv).round().clamp(0.0, 255.0) as u8;
        rgb.put_pixel(x, y, Rgb([r, g, b]));
    }
    rgb
}

fn encode_jpeg(rgb: &ImageBuffer<Rgb<u8>, Vec<u8>>, quality: u8) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode(
        rgb.as_raw(),
        rgb.width(),
        rgb.height(),
        image::ExtendedColorType::Rgb8,
    )
    .map_err(|e| format!("编码 JPEG 失败: {e}"))?;
    Ok(buf)
}

/// 9x8 灰度降采样计算 64-bit dHash（16位十六进制字符串），用于自动监测与去重
pub fn compute_dhash(img: &DynamicImage) -> String {
    let gray = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut bits: u64 = 0;
    for y in 0..8 {
        for x in 0..8 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            if left > right {
                bits |= 1u64 << (y * 8 + x);
            }
        }
    }
    format!("{bits:016x}")
}

pub fn dhash_distance(a: &str, b: &str) -> u32 {
    let Ok(va) = u64::from_str_radix(a.trim(), 16) else {
        return 64;
    };
    let Ok(vb) = u64::from_str_radix(b.trim(), 16) else {
        return 64;
    };
    (va ^ vb).count_ones()
}

pub fn compute_dhash_from_bytes(bytes: &[u8]) -> Result<String, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("解码图像计算 dHash 失败: {e}"))?;
    Ok(compute_dhash(&img))
}

/// 预处理图像（缩放 + 白底 JPEG 压缩 + 240px 缩略图 + dHash）并持久化到 captures/YYYY-MM/
pub fn preprocess_and_save_capture(
    app_data_dir: &Path,
    raw_bytes: &[u8],
    mode: &str,
    image_detail: &str,
) -> Result<ProcessedCapture, String> {
    let decoded =
        image::load_from_memory(raw_bytes).map_err(|e| format!("解码截屏图像失败: {e}"))?;
    let dhash = compute_dhash(&decoded);

    let (max_dim, quality) = compression_spec(mode, image_detail);
    let (orig_w, orig_h) = decoded.dimensions();
    let resized = if image_detail.eq_ignore_ascii_case("low")
        || image_detail.eq_ignore_ascii_case("high")
    {
        if orig_w > max_dim || orig_h > max_dim {
            decoded.resize(max_dim, max_dim, FilterType::Triangle)
        } else {
            decoded.clone()
        }
    } else if orig_w > max_dim {
        let new_h = (((orig_h as f64) * (max_dim as f64)) / (orig_w as f64))
            .round()
            .max(1.0) as u32;
        decoded.resize_exact(max_dim, new_h, FilterType::Triangle)
    } else {
        decoded.clone()
    };

    let main_rgb = composite_white_rgb(&resized);
    let width = main_rgb.width();
    let height = main_rgb.height();
    let jpeg_bytes = encode_jpeg(&main_rgb, quality)?;

    // 生成 240px 宽缩略图
    let thumb_img = if orig_w > 240 {
        let th = (((orig_h as f64) * 240.0) / (orig_w as f64))
            .round()
            .max(1.0) as u32;
        decoded.resize_exact(240, th, FilterType::Triangle)
    } else {
        decoded
    };
    let thumb_rgb = composite_white_rgb(&thumb_img);
    let thumb_bytes = encode_jpeg(&thumb_rgb, 72)?;

    let month_dir = Local::now().format("%Y-%m").to_string();
    let file_stem = uuid::Uuid::new_v4().to_string();
    let rel_main = format!("captures/{month_dir}/{file_stem}.jpg");
    let rel_thumb = format!("captures/{month_dir}/{file_stem}_thumb.jpg");

    let abs_dir = app_data_dir.join("captures").join(&month_dir);
    std::fs::create_dir_all(&abs_dir).map_err(|e| format!("创建截图目录失败: {e}"))?;
    std::fs::write(app_data_dir.join(&rel_main), &jpeg_bytes)
        .map_err(|e| format!("保存原图失败: {e}"))?;
    std::fs::write(app_data_dir.join(&rel_thumb), &thumb_bytes)
        .map_err(|e| format!("保存缩略图失败: {e}"))?;

    let image_data_url = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&jpeg_bytes)
    );

    Ok(ProcessedCapture {
        raw_png_bytes: raw_bytes.to_vec(),
        jpeg_bytes,
        image_data_url,
        screenshot_rel_path: rel_main,
        thumb_rel_path: rel_thumb,
        dhash,
        width,
        height,
    })
}

/// 严格校验相对路径位于 captures/ 下，防止路径穿越
pub fn resolve_safe_capture_path(app_data_dir: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let trimmed = rel_path.trim().replace('\\', "/");
    if !trimmed.starts_with("captures/") {
        return Err("非法截图路径".into());
    }
    let path = Path::new(&trimmed);
    for comp in path.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err("非法路径遍历".into());
        }
    }
    Ok(app_data_dir.join(path))
}

pub fn read_capture_as_data_url(app_data_dir: &Path, rel_path: &str) -> Result<String, String> {
    let abs = resolve_safe_capture_path(app_data_dir, rel_path)?;
    let bytes = std::fs::read(&abs).map_err(|e| format!("读取截图文件失败: {e}"))?;
    let mime = if rel_path.ends_with(".png") {
        "image/png"
    } else {
        "image/jpeg"
    };
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_synthetic_rgba_png(w: u32, h: u32, stripe: u8) -> Vec<u8> {
        let mut img = ImageBuffer::new(w, h);
        for (x, y, px) in img.enumerate_pixels_mut() {
            let v = if ((x / 32) + (y / 32)) % 2 == 0 {
                stripe
            } else {
                240
            };
            *px = image::Rgba([v, v, v, 200]);
        }
        let dyn_img = DynamicImage::ImageRgba8(img);
        let mut buf = Cursor::new(Vec::new());
        dyn_img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        buf.into_inner()
    }

    #[test]
    fn compression_specs_and_capture_archive_match_prd() {
        assert_eq!(compression_spec("crop", "auto"), (1360, 84));
        assert_eq!(compression_spec("fullscreen", "auto"), (1280, 76));
        assert_eq!(compression_spec("crop", "low"), (960, 70));
        assert_eq!(compression_spec("crop", "high"), (1920, 90));

        let tmp = std::env::temp_dir().join(format!("lucid_cap_test_{}", uuid::Uuid::new_v4()));
        let big_png = make_synthetic_rgba_png(2200, 1100, 40);

        let crop_res = preprocess_and_save_capture(&tmp, &big_png, "crop", "auto").unwrap();
        assert_eq!(crop_res.width, 1360);
        assert_eq!(crop_res.height, 680);
        assert!(crop_res.screenshot_rel_path.starts_with("captures/"));
        assert!(tmp.join(&crop_res.screenshot_rel_path).exists());
        assert!(tmp.join(&crop_res.thumb_rel_path).exists());
        assert_eq!(crop_res.dhash.len(), 16);

        let low_res = preprocess_and_save_capture(&tmp, &big_png, "crop", "low").unwrap();
        assert!(low_res.width <= 960 && low_res.height <= 960);

        let full_res = preprocess_and_save_capture(&tmp, &big_png, "fullscreen", "auto").unwrap();
        assert_eq!(full_res.width, 1280);

        // 相同图像 dHash 距离为 0
        assert_eq!(dhash_distance(&crop_res.dhash, &low_res.dhash), 0);

        // 安全路径校验阻止目录穿越
        assert!(resolve_safe_capture_path(&tmp, "../lucid.db").is_err());
        assert!(read_capture_as_data_url(&tmp, &crop_res.screenshot_rel_path)
            .unwrap()
            .starts_with("data:image/jpeg;base64,"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn dpi_calibration_clamps_and_recomputes_physical_coords() {
        let monitors = vec![
            MonitorDescriptor {
                id: "mon-0".into(),
                name: "Built-in Retina".into(),
                is_primary: true,
                scale_factor: 2.0,
                logical_rect: LogicalRect {
                    x: 0.0,
                    y: 0.0,
                    width: 1512.0,
                    height: 982.0,
                },
                physical_rect: PhysicalRect {
                    x: 0,
                    y: 0,
                    width: 3024,
                    height: 1964,
                },
            },
            MonitorDescriptor {
                id: "mon-1".into(),
                name: "External 4K".into(),
                is_primary: false,
                scale_factor: 1.5,
                logical_rect: LogicalRect {
                    x: 1512.0,
                    y: 0.0,
                    width: 2560.0,
                    height: 1440.0,
                },
                physical_rect: PhysicalRect {
                    x: 3024,
                    y: 0,
                    width: 3840,
                    height: 2160,
                },
            },
        ];

        let raw = CaptureRegion {
            monitor_id: "mon-1".into(),
            monitor_name: "External 4K".into(),
            scale_factor: 1.0, // 旧缩放比
            logical_rect: LogicalRect {
                x: 1612.0,
                y: 100.0,
                width: 400.0,
                height: 200.0,
            },
            physical_rect: PhysicalRect {
                x: 0,
                y: 0,
                width: 400,
                height: 200,
            },
        };
        let calibrated = calibrate_region(&raw, &monitors);
        assert_eq!(calibrated.scale_factor, 1.5);
        assert_eq!(calibrated.physical_rect.x, 3024 + 150);
        assert_eq!(calibrated.physical_rect.y, 150);
        assert_eq!(calibrated.physical_rect.width, 600);
        assert_eq!(calibrated.physical_rect.height, 300);
    }
}
