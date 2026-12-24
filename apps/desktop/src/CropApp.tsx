import { invoke } from "@tauri-apps/api/core";
import { Crosshair, Pin, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

interface CropMeta {
  monitorId: string;
  monitorName: string;
  scaleFactor: number;
  monLogicalX: number;
  monLogicalY: number;
  monPhysicalX: number;
  monPhysicalY: number;
  purpose: "solve" | "watch_region";
  forceModel: boolean;
}

function readCropMeta(): CropMeta {
  const params = new URLSearchParams(window.location.search);
  return {
    monitorId: params.get("monitorId") || "mon-0",
    monitorName: params.get("monitorName") || "主显示器",
    scaleFactor: Math.max(0.5, Number(params.get("scale") || window.devicePixelRatio || 1)),
    monLogicalX: Number(params.get("lx") || 0),
    monLogicalY: Number(params.get("ly") || 0),
    monPhysicalX: Number(params.get("px") || 0),
    monPhysicalY: Number(params.get("py") || 0),
    purpose: params.get("purpose") === "watch_region" ? "watch_region" : "solve",
    forceModel: params.get("forceModel") === "1"
  };
}

export default function CropApp() {
  const meta = useMemo(() => readCropMeta(), []);
  const [saveAsWatch, setSaveAsWatch] = useState(meta.purpose === "watch_region");
  const [dragging, setDragging] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [currPt, setCurrPt] = useState<{ x: number; y: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const saveAsWatchRef = useRef(saveAsWatch);
  saveAsWatchRef.current = saveAsWatch;

  const cancelCrop = () => {
    void invoke("crop_cancel").catch(() => {});
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelCrop();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        setSaveAsWatch((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const rect = useMemo(() => {
    if (!startPt || !currPt) return null;
    const x = Math.min(startPt.x, currPt.x);
    const y = Math.min(startPt.y, currPt.y);
    const width = Math.abs(currPt.x - startPt.x);
    const height = Math.abs(currPt.y - startPt.y);
    return { x, y, width, height };
  }, [startPt, currPt]);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button === 2) {
      e.preventDefault();
      cancelCrop();
      return;
    }
    if (e.button !== 0 || submitting) return;
    setDragging(true);
    setStartPt({ x: e.clientX, y: e.clientY });
    setCurrPt({ x: e.clientX, y: e.clientY });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragging) return;
    setCurrPt({ x: e.clientX, y: e.clientY });
  };

  const handleMouseUp = async () => {
    if (!dragging || !rect) {
      setDragging(false);
      return;
    }
    setDragging(false);
    if (rect.width < 24 || rect.height < 24) {
      setStartPt(null);
      setCurrPt(null);
      return;
    }

    setSubmitting(true);
    const scale = meta.scaleFactor;
    const logicalX = meta.monLogicalX + rect.x;
    const logicalY = meta.monLogicalY + rect.y;
    const physicalX = meta.monPhysicalX + Math.round(rect.x * scale);
    const physicalY = meta.monPhysicalY + Math.round(rect.y * scale);
    const physicalW = Math.max(16, Math.round(rect.width * scale));
    const physicalH = Math.max(16, Math.round(rect.height * scale));

    try {
      await invoke("crop_submit_selection", {
        region: {
          monitorId: meta.monitorId,
          monitorName: meta.monitorName,
          scaleFactor: scale,
          logicalRect: {
            x: logicalX,
            y: logicalY,
            width: rect.width,
            height: rect.height
          },
          physicalRect: {
            x: physicalX,
            y: physicalY,
            width: physicalW,
            height: physicalH
          }
        },
        saveAsWatchRegion: saveAsWatchRef.current,
        triggerSolve: meta.purpose === "solve",
        forceModel: meta.forceModel
      });
    } catch {
      cancelCrop();
    }
  };

  const physW = rect ? Math.round(rect.width * meta.scaleFactor) : 0;
  const physH = rect ? Math.round(rect.height * meta.scaleFactor) : 0;

  return (
    <div
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={() => void handleMouseUp()}
      onContextMenu={(e) => {
        e.preventDefault();
        cancelCrop();
      }}
      className="relative h-screen w-screen overflow-hidden"
      style={{
        cursor: "crosshair",
        background: rect ? "transparent" : "rgba(10, 14, 24, 0.36)"
      }}
    >
      {/* 顶部 Liquid Glass 引导条（阻止冒泡以免触发框选） */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        onMouseUp={(e) => e.stopPropagation()}
        className="fixed left-1/2 top-5 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border px-4 py-2 text-[12px] text-white shadow-xl"
        style={{
          background: "rgba(17, 20, 28, 0.84)",
          backdropFilter: "blur(20px) saturate(160%)",
          borderColor: "rgba(255, 255, 255, 0.18)",
          cursor: "default"
        }}
      >
        <span className="flex items-center gap-1.5 font-semibold text-blue-300">
          <Crosshair size={14} />
          <span>{meta.purpose === "watch_region" ? "框选固定监控区" : "框选题目区域"}</span>
        </span>
        <span className="font-mono-num text-[11px] text-slate-300">
          {meta.monitorName} · {meta.scaleFactor.toFixed(1)}×
        </span>
        <span className="text-slate-400">拖拽松手即确认 · Esc/右键取消</span>

        {meta.purpose === "solve" && (
          <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[11.5px] text-slate-100">
            <input
              type="checkbox"
              checked={saveAsWatch}
              onChange={(e) => setSaveAsWatch(e.target.checked)}
            />
            <Pin size={11} />
            <span>记住为固定监控区 (R)</span>
          </label>
        )}

        <button
          type="button"
          onClick={cancelCrop}
          className="flex h-6 w-6 items-center justify-center rounded-full bg-white/10 text-slate-200 hover:bg-white/20"
          title="取消 (Esc)"
        >
          <X size={13} />
        </button>
      </div>

      {/* 框选镂空选区与实时尺寸/坐标标尺 */}
      {rect && rect.width > 2 && rect.height > 2 && (
        <>
          <div
            className="pointer-events-none fixed rounded-[4px]"
            style={{
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
              border: "2px solid #5b7cfa",
              boxShadow: "0 0 0 9999px rgba(10, 14, 24, 0.42), inset 0 0 0 1px rgba(255,255,255,0.45)"
            }}
          />

          <div
            className="pointer-events-none fixed z-20 flex items-center gap-2 rounded-lg border px-2.5 py-1 font-mono-num text-[11px] text-white shadow-lg"
            style={{
              left: `${Math.max(12, Math.min(window.innerWidth - 260, rect.x))}px`,
              top: `${rect.y > 42 ? rect.y - 34 : rect.y + rect.height + 8}px`,
              background: "rgba(15, 20, 32, 0.88)",
              borderColor: "rgba(91, 124, 250, 0.65)"
            }}
          >
            <span>
              {Math.round(rect.width)} × {Math.round(rect.height)} pt
            </span>
            <span className="text-slate-400">|</span>
            <span className="text-blue-300">
              {physW} × {physH} px
            </span>
            <span className="text-slate-400">|</span>
            <span className="text-slate-300">
              ({Math.round(meta.monLogicalX + rect.x)}, {Math.round(meta.monLogicalY + rect.y)})
            </span>
          </div>
        </>
      )}
    </div>
  );
}
