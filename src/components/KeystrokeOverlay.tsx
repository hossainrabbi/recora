import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Keyboard, MousePointerClick, X } from "lucide-react";
import { api } from "../api";

export const KeystrokeOverlay: React.FC = () => {
  const [label, setLabel] = useState<string>("Ready");
  const [isClick, setIsClick] = useState<boolean>(false);
  const [active, setActive] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    let timer: number | null = null;
    let disposed = false;
    const unlistenFns: Array<() => void> = [];

    const flash = (text: string, click: boolean) => {
      setLabel(text);
      setIsClick(click);
      setActive(true);
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setActive(false), 1400);
    };

    listen<string>("keystroke-event", (ev) => flash(ev.payload, false))
      .then((fn) => (disposed ? fn() : unlistenFns.push(fn)))
      .catch(() => {});

    listen<{ button: string }>("mouse-click-event", (ev) =>
      flash(ev.payload.button === "right" ? "Right Click" : "Left Click", true)
    )
      .then((fn) => (disposed ? fn() : unlistenFns.push(fn)))
      .catch(() => {});

    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      unlistenFns.forEach((fn) => fn());
    };
  }, []);

  const handleDrag = async () => {
    try {
      await getCurrentWindow().startDragging();
    } catch (_) {}
  };

  return (
    <div
      onMouseDown={handleDrag}
      className={`group w-screen h-screen rounded-xl border px-3 flex items-center justify-between gap-2 select-none cursor-grab active:cursor-grabbing transition-all duration-150 ${
        active
          ? isClick
            ? "bg-sky-950/90 border-sky-400/60 text-white shadow-xl"
            : "bg-[#19191f]/95 border-white/30 text-white shadow-xl"
          : "bg-[#131316]/85 border-[#2a2a32] text-zinc-400"
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {isClick && active ? (
          <MousePointerClick className="w-4 h-4 text-sky-400 shrink-0" />
        ) : (
          <Keyboard className="w-4 h-4 text-zinc-400 shrink-0" />
        )}
        <span className="font-mono font-semibold text-sm truncate">
          {label}
        </span>
      </div>
      <button
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => api.toggleKeystrokeOverlay(false).catch(() => {})}
        className="p-1 rounded-md opacity-0 group-hover:opacity-100 hover:bg-rose-600/80 text-white transition"
        title="Close keystroke overlay"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
