import React, { useEffect, useState, useRef } from "react";
import {
  Check,
  X,
  Move,
  Maximize2,
  Crosshair,
  Lock,
  Unlock,
} from "lucide-react";
import { api } from "../api";
import { MonitorInfo, RegionRect } from "../types";

type AspectPreset = "free" | "16:9" | "16:10" | "4:3" | "1:1" | "9:16";

export interface RegionSelectorOverlayProps {
  onClose?: () => void;
}

export const RegionSelectorOverlay: React.FC<RegionSelectorOverlayProps> = ({ onClose }) => {
  const [monitors, setMonitors] = useState<MonitorInfo[]>([]);
  const [activeMonitor, setActiveMonitor] = useState<MonitorInfo | null>(null);
  const [bgSnapshot, setBgSnapshot] = useState<string | null>(null);

  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number }>({
    x: 160,
    y: 120,
    w: 1280,
    h: 720,
  });
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>("free");
  const [interaction, setInteraction] = useState<{
    type: "draw" | "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null;
    startX: number;
    startY: number;
    origRect: { x: number; y: number; w: number; h: number };
  }>({
    type: null,
    startX: 0,
    startY: 0,
    origRect: { x: 160, y: 120, w: 1280, h: 720 },
  });

  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const [mons] = await api.refreshCaptureSources();
        setMonitors(mons);
        const primary = mons[0] || {
          id: "0",
          handle: 0,
          name: "Primary Display",
          device_name: "DISPLAY1",
          x: 0,
          y: 0,
          width: window.screen.width * (window.devicePixelRatio || 1),
          height: window.screen.height * (window.devicePixelRatio || 1),
          refresh_rate: 60,
          scale_factor: window.devicePixelRatio || 1,
          is_primary: true,
        };
        setActiveMonitor(primary);

        const defaultW = Math.min(1280, Math.floor(primary.width * 0.7) & ~1);
        const defaultH = Math.min(720, Math.floor(primary.height * 0.7) & ~1);
        setRect({
          x: Math.floor((primary.width - defaultW) / 2),
          y: Math.floor((primary.height - defaultH) / 2),
          w: defaultW,
          h: defaultH,
        });

        const snap = await api.getSourcePreview("display", primary.handle, null, null);
        setBgSnapshot(snap);
      } catch (e) {
        console.error("Failed loading monitor info for region overlay:", e);
      }
    };
    load();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        api.closeRegionSelectorOverlay().catch(() => {});
        onClose?.();
      } else if (e.key === "Enter") {
        handleConfirm();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const scaleFactor = activeMonitor?.scale_factor || window.devicePixelRatio || 1;
  const maxW = activeMonitor?.width || Math.round(window.innerWidth * scaleFactor);
  const maxH = activeMonitor?.height || Math.round(window.innerHeight * scaleFactor);

  const getAspectRatioValue = (preset: AspectPreset): number | null => {
    switch (preset) {
      case "16:9":
        return 16 / 9;
      case "16:10":
        return 16 / 10;
      case "4:3":
        return 4 / 3;
      case "1:1":
        return 1;
      case "9:16":
        return 9 / 16;
      default:
        return null;
    }
  };

  const toPhysicalCoords = (clientX: number, clientY: number) => {
    const bounds = containerRef.current?.getBoundingClientRect();
    const viewW = bounds?.width || window.innerWidth || 1;
    const viewH = bounds?.height || window.innerHeight || 1;
    const relX = bounds ? clientX - bounds.left : clientX;
    const relY = bounds ? clientY - bounds.top : clientY;
    const px = Math.round((relX / viewW) * maxW);
    const py = Math.round((relY / viewH) * maxH);
    return { px, py };
  };

  const handleMouseDown = (
    e: React.MouseEvent,
    type: "draw" | "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w"
  ) => {
    e.stopPropagation();
    const { px, py } = toPhysicalCoords(e.clientX, e.clientY);
    if (type === "draw") {
      const startRect = { x: px, y: py, w: 64, h: 64 };
      setRect(startRect);
      setInteraction({ type: "draw", startX: px, startY: py, origRect: startRect });
    } else {
      setInteraction({
        type,
        startX: px,
        startY: py,
        origRect: { ...rect },
      });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!interaction.type) return;
    const { px, py } = toPhysicalCoords(e.clientX, e.clientY);
    const dx = px - interaction.startX;
    const dy = py - interaction.startY;
    const orig = interaction.origRect;
    const ratio = getAspectRatioValue(aspectPreset);

    let nx = orig.x;
    let ny = orig.y;
    let nw = orig.w;
    let nh = orig.h;

    if (interaction.type === "move") {
      nx = Math.max(0, Math.min(maxW - nw, orig.x + dx));
      ny = Math.max(0, Math.min(maxH - nh, orig.y + dy));
    } else if (interaction.type === "draw") {
      nx = Math.min(interaction.startX, px);
      ny = Math.min(interaction.startY, py);
      nw = Math.max(64, Math.abs(px - interaction.startX));
      nh = Math.max(64, Math.abs(py - interaction.startY));
      if (ratio) {
        nh = Math.round(nw / ratio);
      }
    } else {
      if (interaction.type.includes("e")) nw = Math.max(64, orig.w + dx);
      if (interaction.type.includes("s")) nh = Math.max(64, orig.h + dy);
      if (interaction.type.includes("w")) {
        const possibleW = orig.w - dx;
        if (possibleW >= 64) {
          nw = possibleW;
          nx = orig.x + dx;
        }
      }
      if (interaction.type.includes("n")) {
        const possibleH = orig.h - dy;
        if (possibleH >= 64) {
          nh = possibleH;
          ny = orig.y + dy;
        }
      }
      if (ratio) {
        nh = Math.max(64, Math.round(nw / ratio));
      }
    }

    // Clamp to physical monitor bounds and even dimensions for H.264/H.265
    nx = Math.max(0, Math.min(maxW - 64, nx));
    ny = Math.max(0, Math.min(maxH - 64, ny));
    nw = Math.min(maxW - nx, nw) & ~1;
    nh = Math.min(maxH - ny, nh) & ~1;

    setRect({ x: nx, y: ny, w: Math.max(64, nw), h: Math.max(64, nh) });
  };

  const handleMouseUp = () => {
    if (interaction.type) {
      setInteraction({ ...interaction, type: null });
    }
  };

  const applyAspectPreset = (preset: AspectPreset) => {
    setAspectPreset(preset);
    const ratio = getAspectRatioValue(preset);
    if (ratio) {
      let nw = rect.w;
      let nh = Math.round(nw / ratio) & ~1;
      if (rect.y + nh > maxH) {
        nh = (maxH - rect.y) & ~1;
        nw = Math.round(nh * ratio) & ~1;
      }
      setRect({ ...rect, w: Math.max(64, nw), h: Math.max(64, nh) });
    }
  };

  const applyFixedResolution = (w: number, h: number) => {
    setAspectPreset("free");
    const clampedW = Math.min(w, maxW) & ~1;
    const clampedH = Math.min(h, maxH) & ~1;
    const cx = Math.max(0, Math.floor((maxW - clampedW) / 2));
    const cy = Math.max(0, Math.floor((maxH - clampedH) / 2));
    setRect({ x: cx, y: cy, w: clampedW, h: clampedH });
  };

  const handleConfirm = async () => {
    const monX = activeMonitor?.x || 0;
    const monY = activeMonitor?.y || 0;
    const regionPayload: RegionRect = {
      x: monX + rect.x,
      y: monY + rect.y,
      width: rect.w & ~1,
      height: rect.h & ~1,
      monitor_id: activeMonitor?.handle ?? null,
    };
    await api.confirmRegionSelection(regionPayload);
    onClose?.();
  };

  // Convert physical pixels back to CSS percentages for DPI-exact rendering
  const leftPct = (rect.x / maxW) * 100;
  const topPct = (rect.y / maxH) * 100;
  const widthPct = (rect.w / maxW) * 100;
  const heightPct = (rect.h / maxH) * 100;

  return (
    <div
      ref={containerRef}
      onMouseDown={(e) => handleMouseDown(e, "draw")}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      className="fixed inset-0 z-50 w-screen h-screen overflow-hidden cursor-crosshair select-none bg-black"
    >
      {/* Frozen crisp desktop background snapshot */}
      {bgSnapshot && (
        <img
          src={bgSnapshot}
          alt="Desktop Preview"
          className="absolute inset-0 w-full h-full object-fill pointer-events-none opacity-85"
        />
      )}

      {/* Dimmed backdrop outside selection */}
      <div className="absolute inset-0 bg-black/55 pointer-events-none" />

      {/* Top instruction & quick preset bar */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute top-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-surface-900/95 border border-slate-700/80 shadow-2xl backdrop-blur-md text-xs"
      >
        <div className="flex items-center gap-2 pr-3 border-r border-slate-700">
          <Crosshair className="w-4 h-4 text-blue-400" />
          <span className="font-semibold text-slate-100">Region Selector</span>
          <span className="text-slate-400">
            ({activeMonitor?.name || "Primary Display"} • DPI {Math.round(scaleFactor * 100)}%)
          </span>
        </div>

        {/* Aspect Ratio Presets */}
        <div className="flex items-center gap-1 pr-3 border-r border-slate-700">
          <span className="text-slate-400 mr-1">Aspect:</span>
          {(["free", "16:9", "16:10", "4:3", "1:1", "9:16"] as AspectPreset[]).map((p) => (
            <button
              key={p}
              onClick={() => applyAspectPreset(p)}
              className={`px-2 py-1 rounded font-medium transition ${
                aspectPreset === p
                  ? "bg-blue-600 text-white"
                  : "bg-surface-800 text-slate-300 hover:bg-surface-700"
              }`}
            >
              {p === "free" ? "Free" : p}
            </button>
          ))}
        </div>

        {/* Standard Size Presets */}
        <div className="flex items-center gap-1.5 pr-3 border-r border-slate-700">
          <button
            onClick={() => applyFixedResolution(1920, 1080)}
            className="px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 text-slate-300"
          >
            1080p
          </button>
          <button
            onClick={() => applyFixedResolution(1280, 720)}
            className="px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 text-slate-300"
          >
            720p
          </button>
          <button
            onClick={() => applyFixedResolution(854, 480)}
            className="px-2 py-1 rounded bg-surface-800 hover:bg-surface-700 text-slate-300"
          >
            480p
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleConfirm}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold shadow"
          >
            <Check className="w-3.5 h-3.5" />
            Apply Region ({rect.w}×{rect.h})
          </button>
          <button
            onClick={() => {
              api.closeRegionSelectorOverlay().catch(() => {});
              onClose?.();
            }}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-800 hover:bg-red-500/20 hover:text-red-300 text-slate-300 border border-slate-700"
          >
            <X className="w-3.5 h-3.5" />
            Cancel (Esc)
          </button>
        </div>
      </div>

      {/* Active Selection Rectangle */}
      <div
        onMouseDown={(e) => handleMouseDown(e, "move")}
        style={{
          left: `${leftPct}%`,
          top: `${topPct}%`,
          width: `${widthPct}%`,
          height: `${heightPct}%`,
        }}
        className="absolute z-20 border-2 border-blue-400 bg-blue-500/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)] cursor-move group"
      >
        {/* Rule of thirds subtle alignment grid */}
        <div className="absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none opacity-35">
          <div className="border-r border-b border-blue-300/40" />
          <div className="border-r border-b border-blue-300/40" />
          <div className="border-b border-blue-300/40" />
          <div className="border-r border-b border-blue-300/40" />
          <div className="border-r border-b border-blue-300/40" />
          <div className="border-b border-blue-300/40" />
          <div className="border-r border-blue-300/40" />
          <div className="border-r border-blue-300/40" />
          <div />
        </div>

        {/* Pixel Dimension HUD Pill */}
        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="absolute -bottom-10 left-0 flex items-center gap-2.5 px-3 py-1.5 rounded-lg bg-surface-900/95 border border-blue-500/50 text-xs font-mono text-slate-100 shadow-xl whitespace-nowrap"
        >
          <span className="text-blue-400 font-bold">
            {rect.w} × {rect.h} px
          </span>
          <span className="text-slate-500">|</span>
          <span className="text-slate-400">
            X: {rect.x}, Y: {rect.y}
          </span>
          {aspectPreset !== "free" && (
            <>
              <span className="text-slate-500">|</span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <Lock className="w-3 h-3" /> {aspectPreset}
              </span>
            </>
          )}
        </div>

        {/* 8 Resize Handles */}
        <div
          onMouseDown={(e) => handleMouseDown(e, "nw")}
          className="absolute -top-1.5 -left-1.5 w-3.5 h-3.5 bg-blue-500 border border-white rounded-sm cursor-nwse-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "ne")}
          className="absolute -top-1.5 -right-1.5 w-3.5 h-3.5 bg-blue-500 border border-white rounded-sm cursor-nesw-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "sw")}
          className="absolute -bottom-1.5 -left-1.5 w-3.5 h-3.5 bg-blue-500 border border-white rounded-sm cursor-nesw-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "se")}
          className="absolute -bottom-1.5 -right-1.5 w-3.5 h-3.5 bg-blue-500 border border-white rounded-sm cursor-nwse-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "n")}
          className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-6 h-2.5 bg-blue-500 border border-white rounded-sm cursor-ns-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "s")}
          className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-6 h-2.5 bg-blue-500 border border-white rounded-sm cursor-ns-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "w")}
          className="absolute top-1/2 -translate-y-1/2 -left-1.5 w-2.5 h-6 bg-blue-500 border border-white rounded-sm cursor-ew-resize"
        />
        <div
          onMouseDown={(e) => handleMouseDown(e, "e")}
          className="absolute top-1/2 -translate-y-1/2 -right-1.5 w-2.5 h-6 bg-blue-500 border border-white rounded-sm cursor-ew-resize"
        />
      </div>
    </div>
  );
};
