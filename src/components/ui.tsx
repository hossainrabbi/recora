import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  color?: "accent" | "emerald" | "blue";
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  color = "accent",
}) => {
  const activeStyle =
    checked && color === "accent"
      ? { backgroundColor: "var(--recora-accent, #e11d48)" }
      : undefined;

  const activeClass = checked
    ? color === "emerald"
      ? "bg-emerald-500"
      : color === "blue"
      ? "bg-sky-500"
      : ""
    : "bg-[#2a2a33]";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      style={activeStyle}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-white/10 transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-white/20 disabled:opacity-40 disabled:cursor-not-allowed ${activeClass}`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? "translate-x-[18px]" : "translate-x-[3px]"
        }`}
      />
    </button>
  );
};

interface SettingRowProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  disabled?: boolean;
}

export const SettingRow: React.FC<SettingRowProps> = ({
  title,
  description,
  children,
  disabled = false,
}) => (
  <div
    className={`flex items-center justify-between gap-4 py-2.5 ${
      disabled ? "opacity-50" : ""
    }`}
  >
    <div className="min-w-0">
      <div className="text-xs font-medium text-zinc-100 leading-tight">{title}</div>
      {description && (
        <div className="text-[11px] text-zinc-500 mt-0.5 leading-snug">
          {description}
        </div>
      )}
    </div>
    <div className="shrink-0 flex items-center">{children}</div>
  </div>
);

interface SegmentedOption<T extends string | number> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string | number> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  size?: "sm" | "xs";
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  disabled = false,
  size = "xs",
}: SegmentedControlProps<T>) {
  return (
    <div
      className={`inline-flex items-center gap-0.5 rounded-lg bg-[#0d0d10] p-0.5 border border-[#24242b] ${
        disabled ? "opacity-50 pointer-events-none" : ""
      }`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={String(opt.value)}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={`rounded-md font-medium transition-all duration-150 ${
              size === "sm" ? "px-3 py-1.5 text-xs" : "px-2 py-1 text-[11px]"
            } ${
              active
                ? "bg-[#262630] text-white shadow-sm ring-1 ring-white/10"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

interface CustomSliderProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  accent?: "emerald" | "blue" | "accent";
  onChange: (value: number) => void;
}

export const CustomSlider: React.FC<CustomSliderProps> = ({
  value,
  min,
  max,
  step = 0.05,
  disabled = false,
  accent = "accent",
  onChange,
}) => {
  const pct = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  const fill =
    accent === "emerald"
      ? "#10b981"
      : accent === "blue"
      ? "#38bdf8"
      : "var(--recora-accent, #e11d48)";

  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{
        background: `linear-gradient(to right, ${fill} 0%, ${fill} ${pct}%, #272730 ${pct}%, #272730 100%)`,
      }}
      className="recora-slider w-full disabled:opacity-40"
    />
  );
};

interface SelectOption<T extends string | number> {
  value: T;
  label: string;
  sublabel?: string;
  disabled?: boolean;
}

interface CustomSelectProps<T extends string | number> {
  options: SelectOption<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  placement?: "down" | "up";
  onOpen?: () => void;
}

export function CustomSelect<T extends string | number>({
  options,
  value,
  onChange,
  disabled = false,
  placeholder = "Select...",
  className = "",
  placement = "down",
  onOpen,
}: CustomSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const selected = options.find((o) => o.value === value);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (!open && onOpen) onOpen();
          setOpen((v) => !v);
        }}
        className="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#19191e] hover:bg-[#212128] border border-[#2c2c35] text-xs text-zinc-100 transition disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <span className="truncate">{selected ? selected.label : placeholder}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          className={`absolute left-0 right-0 z-40 max-h-56 overflow-y-auto rounded-xl bg-[#16161b] border border-[#2e2e38] shadow-2xl p-1 animate-fade-in ${
            placement === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
        >
          {options.map((opt) => {
            const isActive = opt.value === value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                disabled={opt.disabled}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  isActive
                    ? "bg-[#252530] text-white"
                    : "text-zinc-300 hover:bg-[#1f1f27] hover:text-white"
                }`}
              >
                <div className="min-w-0">
                  <div className="truncate">{opt.label}</div>
                  {opt.sublabel && (
                    <div className="text-[10px] text-zinc-500 truncate">
                      {opt.sublabel}
                    </div>
                  )}
                </div>
                {isActive && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export const Kbd: React.FC<{ children: React.ReactNode; className?: string }> = ({
  children,
  className = "",
}) => (
  <kbd
    className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded-[5px] bg-[#1e1e24] border border-[#32323d] border-b-2 text-[10px] font-mono font-semibold text-zinc-200 leading-none ${className}`}
  >
    {children}
  </kbd>
);

export const AudioMeterBars: React.FC<{
  level: number;
  color: "emerald" | "blue";
}> = ({ level, color }) => {
  const weights = [0.55, 0.9, 1.0, 0.78, 0.45];
  const barColor = color === "emerald" ? "bg-emerald-400" : "bg-sky-400";
  const clamped = Math.min(1, Math.max(0, level));

  return (
    <div className="inline-flex items-end gap-[2px] h-3.5 px-0.5" aria-hidden="true">
      {weights.map((w, i) => {
        const h = Math.max(18, Math.round(clamped * w * 100));
        return (
          <span
            key={i}
            className={`w-[2.5px] rounded-full transition-all duration-100 ${barColor}`}
            style={{ height: `${h}%`, opacity: clamped > 0.03 ? 1 : 0.35 }}
          />
        );
      })}
    </div>
  );
};
