import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Diamond, RotateCcw } from "lucide-react";
import { clamp } from "./model";

export const formatTime = (t: number, fps: number): string => {
  const frames = Math.round(t * fps);
  const whole = Math.round(fps);
  const s = Math.floor(frames / whole);
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(s / 3600);
  return `${hours ? `${pad(hours)}:` : ""}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(frames % whole)}`;
};

export const IconButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean; label: string }
> = ({ active, label, className = "", children, ...rest }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    {...rest}
    className={`h-7 min-w-7 px-1.5 inline-flex items-center justify-center gap-1 rounded-md text-[11px] transition disabled:opacity-30 disabled:pointer-events-none ${
      active ? "bg-sky-500/20 text-sky-300" : "text-zinc-300 hover:bg-[#26262e] hover:text-white"
    } ${className}`}
  >
    {children}
  </button>
);

export const Section: React.FC<{ title: string; open?: boolean; children: React.ReactNode }> = ({
  title,
  open = true,
  children,
}) => {
  const [shown, setShown] = useState(open);
  return (
    <div className="border-b border-[#222228]">
      <button
        type="button"
        onClick={() => setShown(!shown)}
        className="w-full flex items-center gap-1.5 px-3 py-2 text-[11px] font-semibold text-zinc-200 hover:bg-[#1a1a1f]"
      >
        {shown ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        {title}
      </button>
      {shown && <div className="px-3 pb-3 space-y-2">{children}</div>}
    </div>
  );
};

/** Number box that only applies complete values, so typing "1." or "-" is possible. */
export const NumberBox: React.FC<{
  value: number;
  min: number;
  max: number;
  digits?: number;
  onChange: (v: number) => void;
  label: string;
  className?: string;
}> = ({ value, min, max, digits = 0, onChange, label, className = "w-14" }) => {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    const v = parseFloat((text ?? "").replace(",", "."));
    if (text !== null && Number.isFinite(v)) onChange(clamp(v, min, max));
    setText(null);
  };
  return (
    <input
      aria-label={label}
      value={text ?? value.toFixed(digits)}
      onChange={(e) => setText(e.target.value)}
      onFocus={(e) => e.target.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setText(null);
      }}
      className={`control-input ${className} rounded px-1.5 py-0.5 text-[11px] font-mono text-right`}
    />
  );
};

export interface KeyControl {
  /** Whether the property is animated, and whether a keyframe sits at the playhead. */
  animated: boolean;
  here: boolean;
  toggle: () => void;
}

export const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  digits?: number;
  /** Shown value = value * factor, e.g. 100 for percent. */
  factor?: number;
  unit?: string;
  reset?: number;
  /** Lets the number box go further than the slider. */
  limit?: [number, number];
  keys?: KeyControl;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step = 0.01, digits = 0, factor = 1, unit, reset, limit, keys, onChange }) => {
  const [lo, hi] = limit ?? [min, max];
  const pct = clamp(((value - min) / (max - min)) * 100, 0, 100);
  return (
    <div>
      <div className="flex items-center gap-1 text-[11px] text-zinc-400 mb-1">
        <span className="truncate flex-1">{label}</span>
        {reset !== undefined && Math.abs(value - reset) > 1e-6 && (
          <button type="button" title={`Reset ${label}`} aria-label={`Reset ${label}`} onClick={() => onChange(reset)} className="p-0.5 text-zinc-500 hover:text-white">
            <RotateCcw className="w-3 h-3" />
          </button>
        )}
        <NumberBox label={label} value={value * factor} min={lo * factor} max={hi * factor} digits={digits} onChange={(v) => onChange(v / factor)} />
        {unit && <span className="w-3 text-[10px] text-zinc-600">{unit}</span>}
        {keys && (
          <button
            type="button"
            title={keys.here ? `Remove ${label} keyframe` : `Add ${label} keyframe here`}
            aria-label={`${label} keyframe`}
            onClick={keys.toggle}
            className={`p-0.5 ${keys.animated ? "text-amber-400" : "text-zinc-600 hover:text-zinc-300"}`}
          >
            <Diamond className="w-3 h-3" fill={keys.here ? "currentColor" : "none"} />
          </button>
        )}
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={clamp(value, min, max)}
        onChange={(e) => onChange(+e.target.value)}
        style={{ background: `linear-gradient(to right, #38bdf8 ${pct}%, #272730 ${pct}%)` }}
        className="recora-slider w-full block"
      />
    </div>
  );
};

export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
      <span className="shrink-0">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className="control-input rounded px-1.5 py-1 text-[11px] min-w-0 w-36"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-[#19191e]">
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export const Check: React.FC<{ label: string; value: boolean; onChange: (v: boolean) => void }> = ({
  label,
  value,
  onChange,
}) => (
  <label className="flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
    <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="accent-sky-500" />
    {label}
  </label>
);

export const ColorRow: React.FC<{ label: string; value: string; onChange: (v: string) => void }> = ({
  label,
  value,
  onChange,
}) => (
  <label className="flex items-center justify-between text-[11px] text-zinc-400">
    {label}
    <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="w-9 h-6 rounded bg-transparent cursor-pointer" />
  </label>
);

/** Follows an element's size. */
export function useSize(ref: React.RefObject<HTMLElement>): [number, number] {
  const [size, setSize] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([e]) => setSize([e.contentRect.width, e.contentRect.height]));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Tracks a pointer from press to release, wherever it goes. */
export function drag(
  e: React.PointerEvent,
  onMove: (dx: number, dy: number, ev: PointerEvent) => void,
  onEnd?: (moved: boolean, ev: PointerEvent) => void
): void {
  const [x, y] = [e.clientX, e.clientY];
  let moved = false;
  const move = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - x, ev.clientY - y) < 3) return;
    moved = true;
    onMove(ev.clientX - x, ev.clientY - y, ev);
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    onEnd?.(moved, ev);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}
