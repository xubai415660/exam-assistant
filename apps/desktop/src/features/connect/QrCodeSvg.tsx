import QRCode from "qrcode";
import { useEffect, useState } from "react";

interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
}

/**
 * 纯本地矢量 SVG 二维码组件（零外网接口，始终高对比白底黑码确保各种手机相机一扫即过）
 */
export function QrCodeSvg({ value, size = 188, label = "二维码" }: QrCodeSvgProps) {
  const [svgMarkup, setSvgMarkup] = useState<string>("");
  const [err, setErr] = useState<string>("");

  useEffect(() => {
    let alive = true;
    if (!value) {
      setSvgMarkup("");
      setErr("");
      return;
    }
    void QRCode.toString(value, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      color: {
        dark: "#0F172A",
        light: "#FFFFFF"
      }
    })
      .then((svg) => {
        if (!alive) return;
        setSvgMarkup(svg);
        setErr("");
      })
      .catch((e) => {
        if (!alive) return;
        setErr(String(e));
      });
    return () => {
      alive = false;
    };
  }, [value]);

  if (!value) {
    return (
      <div
        className="flex items-center justify-center rounded-2xl border border-dashed text-center text-[11.5px]"
        style={{
          width: size,
          height: size,
          background: "var(--bg-surface-elevated)",
          borderColor: "var(--border-strong)",
          color: "var(--text-muted)"
        }}
      >
        暂无可用局域网或公网地址
      </div>
    );
  }

  if (err) {
    return (
      <div
        className="flex items-center justify-center rounded-2xl border p-3 text-center text-[11px]"
        style={{
          width: size,
          height: size,
          background: "var(--semantic-danger-soft)",
          borderColor: "var(--semantic-danger)",
          color: "var(--semantic-danger)"
        }}
      >
        二维码生成失败
      </div>
    );
  }

  return (
    <div
      role="img"
      aria-label={label}
      className="flex items-center justify-center overflow-hidden rounded-2xl border bg-white p-2 shadow-sm"
      style={{
        width: size,
        height: size,
        borderColor: "var(--border-subtle)"
      }}
      dangerouslySetInnerHTML={{ __html: svgMarkup }}
    />
  );
}
