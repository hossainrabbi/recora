import React from "react";
import { FlipHorizontal2, FlipVertical2, Trash2 } from "lucide-react";
import { bridge } from "./bridge";
import { Check, Choice, ColorRow, IconButton, KeyControl, NumberBox, Section, SliderRow } from "./controls";
import { LOOKS } from "./grade";
import * as M from "./model";
import { cachedCube } from "./sources";
import type { Change } from "./useProject";

export const TRANSITIONS = [
  ["none", "None"],
  ["dissolve", "Cross dissolve"],
  ["fadeBlack", "Dip to background"],
  ["pushLeft", "Push left"],
  ["pushRight", "Push right"],
  ["slideLeft", "Slide left"],
  ["slideRight", "Slide right"],
  ["slideUp", "Slide up"],
  ["slideDown", "Slide down"],
  ["wipe", "Wipe"],
  ["zoomIn", "Zoom in"],
  ["zoomOut", "Zoom out"],
  ["spin", "Spin"],
].map(([value, label]) => ({ value, label }));

const ANIMATIONS = [
  ["none", "None"],
  ["fade", "Fade"],
  ["slideLeft", "Slide left"],
  ["slideRight", "Slide right"],
  ["slideUp", "Slide up"],
  ["slideDown", "Slide down"],
  ["zoomIn", "Zoom in"],
  ["zoomOut", "Zoom out"],
  ["spin", "Spin"],
  ["wipe", "Wipe"],
].map(([value, label]) => ({ value, label }));

const BLENDS = [
  ["normal", "Normal"],
  ["multiply", "Multiply"],
  ["screen", "Screen"],
  ["overlay", "Overlay"],
  ["softLight", "Soft light"],
  ["hardLight", "Hard light"],
  ["add", "Add"],
  ["darken", "Darken"],
  ["lighten", "Lighten"],
  ["difference", "Difference"],
  ["colorDodge", "Color dodge"],
  ["colorBurn", "Color burn"],
].map(([value, label]) => ({ value, label }));

export const FONTS = [
  "Segoe UI", "Nirmala UI", "Arial", "Arial Black", "Bahnschrift", "Calibri", "Cambria", "Comic Sans MS", "Consolas",
  "Courier New", "Franklin Gothic Medium", "Gabriola", "Georgia", "Impact", "Ink Free", "Lucida Console", "Palatino Linotype",
  "Segoe Print", "Segoe Script", "Tahoma", "Times New Roman", "Trebuchet MS", "Verdana",
];

const SIZES: [string, number, number][] = [
  ["16:9 Full HD", 1920, 1080],
  ["16:9 4K", 3840, 2160],
  ["16:9 HD", 1280, 720],
  ["9:16 Shorts / Reels", 1080, 1920],
  ["1:1 Square", 1080, 1080],
  ["4:5 Portrait", 1080, 1350],
  ["21:9 Cinema", 2560, 1080],
];

const EASES: { value: M.Ease; label: string }[] = [
  { value: "linear", label: "Linear" },
  { value: "easeIn", label: "Ease in" },
  { value: "easeOut", label: "Ease out" },
  { value: "easeInOut", label: "Ease in-out" },
  { value: "hold", label: "Hold" },
];

interface Props {
  project: M.Project;
  selected: Set<string>;
  time: number;
  change: Change;
  onSeek: (t: number) => void;
  onNotice: (type: "success" | "error", text: string) => void;
}

const ProjectSettings: React.FC<Pick<Props, "project" | "change">> = ({ project, change }) => {
  const patch = (v: Partial<M.Project>) => change((p) => ({ ...p, ...v }), "project");
  const size = SIZES.find(([, w, h]) => w === project.width && h === project.height)?.[0] ?? "custom";
  return (
    <Section title="Project">
      <Choice
        label="Frame"
        value={size}
        options={[...SIZES.map(([n, w, h]) => ({ value: n, label: `${n} (${w}×${h})` })), { value: "custom", label: "Custom" }]}
        onChange={(v) => {
          const s = SIZES.find(([n]) => n === v);
          if (s) patch({ width: s[1], height: s[2] });
        }}
      />
      <div className="flex items-center justify-between text-[11px] text-zinc-400">
        Size
        <span className="flex items-center gap-1">
          <NumberBox label="Width" value={project.width} min={16} max={7680} onChange={(v) => patch({ width: Math.round(v / 2) * 2 })} />×
          <NumberBox label="Height" value={project.height} min={16} max={7680} onChange={(v) => patch({ height: Math.round(v / 2) * 2 })} />
        </span>
      </div>
      <Choice
        label="Frame rate"
        value={String(project.fps)}
        options={[...new Set([24, 25, 30, 50, 60, project.fps])].sort((a, b) => a - b).map((f) => ({ value: String(f), label: `${f} fps` }))}
        onChange={(v) => patch({ fps: +v })}
      />
      <ColorRow label="Background" value={project.background} onChange={(background) => patch({ background })} />
      <SliderRow label="Master volume" value={project.masterVolume} min={0} max={2} factor={100} unit="%" reset={1} onChange={(masterVolume) => patch({ masterVolume })} />
      <p className="text-[11px] text-zinc-500 pt-1 leading-relaxed">
        Select a clip to see its settings. Right-click a clip for more actions.
      </p>
    </Section>
  );
};

export const Inspector: React.FC<Props> = ({ project, selected, time, change, onSeek, onNotice }) => {
  const items = project.items.filter((i) => selected.has(i.id));
  if (!items.length) return <ProjectSettings project={project} change={change} />;
  const visuals = items.filter(M.isVisual);
  const audios = items.filter((i) => !M.isVisual(i));

  /** Changes every selected item of the same family, so a multi-selection edits together. */
  const edit = (list: M.Item[], tag: string, fn: (i: M.Item) => Partial<M.Item>) =>
    change((p) => M.patchItems(p, list.map((i) => i.id), fn), `${tag}:${list[0].id}`);

  const keyControl = (list: M.Item[], prop: M.Prop): KeyControl => {
    const i = list[0];
    const t = M.clamp(time - i.start, 0, i.duration);
    const keys = i.keys[prop] ?? [];
    const here = keys.findIndex((k) => Math.abs(k.t - t) < 0.5 / project.fps);
    return {
      animated: keys.length > 0,
      here: here >= 0,
      toggle: () =>
        change((p) =>
          M.patchItems(p, [i.id], (x) =>
            here >= 0 ? M.removeKey(x, prop, here) : { keys: M.setKey(x, prop, t, M.valueAt(x, prop, t)) }
          )
        ),
    };
  };

  const animatable = (
    list: M.Item[],
    prop: M.Prop,
    label: string,
    min: number,
    max: number,
    extra: Partial<React.ComponentProps<typeof SliderRow>> = {}
  ) => (
    <SliderRow
      label={label}
      min={min}
      max={max}
      value={M.valueAt(list[0], prop, time - list[0].start)}
      reset={prop === "scale" || prop === "opacity" || prop === "volume" ? 1 : 0}
      keys={keyControl(list, prop)}
      onChange={(v) => edit(list, prop, (i) => M.setValue(i, prop, v, time))}
      {...extra}
    />
  );

  const keyList = (i: M.Item) => {
    const rows = (Object.entries(i.keys) as [M.Prop, M.Keyframe[]][]).flatMap(([prop, list]) =>
      list.map((k, n) => ({ prop, k, n })).filter(({ k }) => k.t > -1e-6 && k.t <= i.duration)
    );
    if (!rows.length) return null;
    return (
      <Section title={`Keyframes (${rows.length})`} open={false}>
        {rows.map(({ prop, k, n }) => (
          <div key={`${prop}${n}`} className="flex items-center gap-1 text-[10px] text-zinc-400">
            <button type="button" className="flex-1 text-left hover:text-white font-mono" onClick={() => onSeek(i.start + k.t)}>
              {prop} {k.t.toFixed(2)}s = {k.v.toFixed(2)}
            </button>
            <select
              aria-label="Easing"
              value={k.ease}
              onChange={(e) =>
                edit([i], "ease", (x) => ({
                  keys: { ...x.keys, [prop]: x.keys[prop]!.map((f, m) => (m === n ? { ...f, ease: e.target.value as M.Ease } : f)) },
                }))
              }
              className="control-input rounded px-1 text-[10px]"
            >
              {EASES.map((e) => <option key={e.value} value={e.value} className="bg-[#19191e]">{e.label}</option>)}
            </select>
            <button type="button" aria-label="Delete keyframe" onClick={() => edit([i], "delkey", (x) => M.removeKey(x, prop, n))} className="hover:text-rose-400">
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}
      </Section>
    );
  };

  const speedSection = (list: M.Item[]) => {
    const i = list[0];
    if (i.kind !== "video" && i.kind !== "audio") return null;
    const ids = list.map((x) => x.id);
    return (
      <Section title="Speed" open={i.speed !== 1 || i.reversed}>
        <SliderRow label="Speed" value={i.speed} min={0.25} max={4} limit={[0.1, 10]} step={0.05} digits={2} unit="x" reset={1} onChange={(v) => change((p) => M.setSpeed(p, ids, v), `speed:${i.id}`)} />
        <div className="flex gap-1">
          {[0.5, 1, 1.5, 2, 4].map((s) => (
            <button key={s} type="button" onClick={() => change((p) => M.setSpeed(p, ids, s))} className="btn-ghost flex-1 rounded text-[10px] py-1">{s}x</button>
          ))}
        </div>
        <Check label="Play backwards" value={i.reversed} onChange={(reversed) => change((p) => M.patchItems(p, M.withLinks(p, ids), (x) => (x.kind === "video" || x.kind === "audio" ? { reversed } : {})))} />
        {i.reversed && <p className="text-[10px] text-zinc-500">Reversed clips preview without sound; the export has it.</p>}
      </Section>
    );
  };

  const v = visuals[0];
  const a = audios[0];
  const text = (patch: Partial<M.TextStyle>) => edit(visuals.filter((i) => i.kind === "text"), "text", (i) => ({ text: { ...i.text, ...patch } }));
  const grade = (patch: Partial<M.Grade>) => edit(visuals, "grade", (i) => ({ grade: { ...i.grade, ...patch } }));
  const fx = (patch: Partial<M.Effects>) => edit(visuals, "fx", (i) => ({ fx: { ...i.fx, ...patch } }));
  const mask = (patch: Partial<M.Mask>) => edit(visuals, "mask", (i) => ({ mask: { ...i.mask, ...patch } }));
  const crop = (patch: Partial<M.Item["crop"]>) => edit(visuals, "crop", (i) => ({ crop: { ...i.crop, ...patch } }));
  const pixels = v && (v.kind === "video" || v.kind === "image");

  const fill = () =>
    edit(visuals, "fill", (i) => {
      const m = M.mediaOf(project, i);
      if (!m) return {};
      const [w, h] = M.fittedSize(project, m.width, m.height);
      return { x: 0, y: 0, scale: Math.max(project.width / w, project.height / h), keys: M.withoutKeys(i.keys, "x", "y", "scale") };
    });

  /** Smooth push-in towards the middle of the frame, starting at the playhead. */
  const addZoom = (to: number) =>
    edit([v], "zoom", (i) => {
      const t = M.clamp(time - i.start, 0, Math.max(0, i.duration - 0.6));
      const now = M.valueAt(i, "scale", t);
      const first = { ...i, keys: M.setKey(i, "scale", t, now) };
      return { keys: M.setKey(first, "scale", t + 0.6, to) };
    });

  const loadLut = async () => {
    try {
      const [path] = await bridge.pickFiles("lut");
      if (!path) return;
      await cachedCube(path);
      grade({ lutPath: path });
    } catch (e) {
      onNotice("error", String(e));
    }
  };

  const level = async () => {
    try {
      const gains = new Map<string, number>();
      for (const i of audios) {
        const m = M.mediaOf(project, i);
        if (!m) continue;
        const loud = await bridge.loudness(m.path, i.streamIndex, i.inPoint, i.duration * i.speed);
        gains.set(i.id, M.clamp(Math.pow(10, (-16 - loud) / 20), 0.05, 4));
      }
      change((p) => M.patchItems(p, gains.keys(), (i) => ({ volume: gains.get(i.id)!, keys: M.withoutKeys(i.keys, "volume") })));
      onNotice("success", "Volume levelled to -16 LUFS.");
    } catch (e) {
      onNotice("error", String(e));
    }
  };

  return (
    <div>
      <div className="px-3 py-2 border-b border-[#222228] flex items-center gap-2">
        <span className="text-xs text-white truncate flex-1">{items.length > 1 && !(items.length === 2 && items[0].linkId) ? `${items.length} clips selected` : (v ?? a).name || (v ?? a).kind}</span>
        <Check label="On" value={!(v ?? a).disabled} onChange={(on) => edit(items, "disabled", () => ({ disabled: !on }))} />
      </div>

      {v?.kind === "text" && (
        <Section title="Text">
          <textarea aria-label="Text" value={v.text.content} rows={3} onChange={(e) => text({ content: e.target.value })} className="control-input w-full rounded px-2 py-1.5 text-xs resize-y" />
          <label className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            Font
            <input list="editor-fonts" defaultValue={v.text.font} key={v.id + v.text.font} onBlur={(e) => e.target.value.trim() && e.target.value !== v.text.font && text({ font: e.target.value.trim() })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="control-input rounded px-1.5 py-1 w-36 text-[11px]" />
            <datalist id="editor-fonts">{FONTS.map((f) => <option key={f} value={f} />)}</datalist>
          </label>
          <SliderRow label="Size" value={v.text.size} min={10} max={400} step={1} limit={[4, 1000]} onChange={(size) => text({ size })} />
          <div className="flex items-center gap-1">
            <IconButton label="Bold" active={v.text.bold} onClick={() => text({ bold: !v.text.bold })}><b>B</b></IconButton>
            <IconButton label="Italic" active={v.text.italic} onClick={() => text({ italic: !v.text.italic })}><i>I</i></IconButton>
            {(["left", "center", "right"] as const).map((al) => (
              <IconButton key={al} label={`Align ${al}`} active={v.text.align === al} onClick={() => text({ align: al })}>{al[0].toUpperCase() + al.slice(1)}</IconButton>
            ))}
          </div>
          <ColorRow label="Colour" value={v.color} onChange={(color) => edit(visuals, "color", () => ({ color }))} />
          <SliderRow label="Outline" value={v.text.strokeWidth} min={0} max={30} step={0.5} reset={0} onChange={(strokeWidth) => text({ strokeWidth })} />
          {v.text.strokeWidth > 0 && <ColorRow label="Outline colour" value={v.text.strokeColor} onChange={(strokeColor) => text({ strokeColor })} />}
          <SliderRow label="Shadow" value={v.text.shadow} min={0} max={40} step={1} reset={0} onChange={(shadow) => text({ shadow })} />
          <SliderRow label="Background" value={v.text.backgroundOpacity} min={0} max={1} factor={100} unit="%" reset={0} onChange={(backgroundOpacity) => text({ backgroundOpacity })} />
          {v.text.backgroundOpacity > 0 && <ColorRow label="Background colour" value={v.text.background} onChange={(background) => text({ background })} />}
          <SliderRow label="Letter spacing" value={v.text.spacing} min={-5} max={40} step={0.5} digits={1} reset={0} onChange={(spacing) => text({ spacing })} />
          <SliderRow label="Line height" value={v.text.lineHeight} min={0.7} max={2.5} digits={2} reset={1.2} onChange={(lineHeight) => text({ lineHeight })} />
          <SliderRow label="Wrap width (0 = off)" value={v.text.maxWidth} min={0} max={project.width} step={10} reset={0} onChange={(maxWidth) => text({ maxWidth })} />
        </Section>
      )}

      {v?.kind === "region" && (
        <Section title="Area effect">
          <Choice label="Effect" value={v.region} options={[{ value: "blur", label: "Blur" }, { value: "pixelate", label: "Pixelate" }, { value: "spotlight", label: "Spotlight" }]} onChange={(region) => edit(visuals, "region", () => ({ region }))} />
          <SliderRow label={v.region === "spotlight" ? "Darkness" : "Strength"} value={v.strength} min={1} max={100} step={1} onChange={(strength) => edit(visuals, "strength", () => ({ strength }))} />
        </Section>
      )}

      {v?.kind === "solid" && (
        <Section title="Shape">
          <ColorRow label="Colour" value={v.color} onChange={(color) => edit(visuals, "color", () => ({ color }))} />
        </Section>
      )}

      {v && (
        <Section title="Transform">
          {animatable(visuals, "x", "Position X", -project.width, project.width, { step: 1, limit: [-20000, 20000] })}
          {animatable(visuals, "y", "Position Y", -project.height, project.height, { step: 1, limit: [-20000, 20000] })}
          {animatable(visuals, "scale", "Scale", 0, 4, { factor: 100, unit: "%", limit: [0.01, 20] })}
          {animatable(visuals, "rotation", "Rotation", -180, 180, { step: 1, unit: "°", limit: [-3600, 3600] })}
          {animatable(visuals, "opacity", "Opacity", 0, 1, { factor: 100, unit: "%" })}
          {v.boxW > 0 && (
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              Size
              <span className="flex items-center gap-1">
                <NumberBox label="Box width" value={v.boxW} min={2} max={20000} onChange={(boxW) => edit(visuals, "box", () => ({ boxW }))} />×
                <NumberBox label="Box height" value={v.boxH} min={2} max={20000} onChange={(boxH) => edit(visuals, "box", () => ({ boxH }))} />
              </span>
            </div>
          )}
          <div className="flex flex-wrap gap-1">
            {pixels && (
              <>
                <button type="button" className="btn-ghost rounded text-[10px] px-2 py-1" onClick={() => edit(visuals, "fit", (i) => ({ x: 0, y: 0, scale: 1, rotation: 0, keys: M.withoutKeys(i.keys, "x", "y", "scale", "rotation") }))}>Fit</button>
                <button type="button" className="btn-ghost rounded text-[10px] px-2 py-1" onClick={fill}>Fill</button>
                <button type="button" title="Adds a smooth zoom at the playhead" className="btn-ghost rounded text-[10px] px-2 py-1" onClick={() => addZoom(1.6)}>Zoom in here</button>
                <button type="button" title="Adds a smooth zoom back at the playhead" className="btn-ghost rounded text-[10px] px-2 py-1" onClick={() => addZoom(1)}>Zoom out here</button>
              </>
            )}
            <IconButton label="Flip horizontally" active={v.flipH} onClick={() => edit(visuals, "flip", (i) => ({ flipH: !i.flipH }))}><FlipHorizontal2 className="w-3.5 h-3.5" /></IconButton>
            <IconButton label="Flip vertically" active={v.flipV} onClick={() => edit(visuals, "flip", (i) => ({ flipV: !i.flipV }))}><FlipVertical2 className="w-3.5 h-3.5" /></IconButton>
          </div>
          {v.kind !== "region" && v.kind !== "adjust" && (
            <Choice label="Blend" value={v.blend} options={BLENDS} onChange={(blend) => edit(visuals, "blend", () => ({ blend }))} />
          )}
        </Section>
      )}

      {v && (
        <Section title="Animation & transition">
          {M.previousItem(project, v) ? (
            <>
              <Choice label="Transition from previous" value={v.transition.type} options={TRANSITIONS} onChange={(type) => change((p) => M.setTransition(p, v.id, type, v.transition.duration))} />
              {v.transition.type !== "none" && (
                <SliderRow label="Transition length" value={v.transition.duration} min={0.1} max={3} step={0.05} digits={2} unit="s" onChange={(d) => change((p) => M.setTransition(p, v.id, v.transition.type, d), `transition:${v.id}`)} />
              )}
            </>
          ) : (
            <p className="text-[10px] text-zinc-500">Place this clip directly after another one to add a transition.</p>
          )}
          {(["animIn", "animOut"] as const).map((key) => (
            <React.Fragment key={key}>
              <Choice label={key === "animIn" ? "In" : "Out"} value={v[key].type} options={ANIMATIONS} onChange={(type) => edit(visuals, key, (i) => ({ [key]: { ...i[key], type } }))} />
              {v[key].type !== "none" && (
                <SliderRow label={key === "animIn" ? "In length" : "Out length"} value={v[key].duration} min={0.1} max={3} step={0.05} digits={2} unit="s" onChange={(duration) => edit(visuals, key, (i) => ({ [key]: { ...i[key], duration } }))} />
              )}
            </React.Fragment>
          ))}
        </Section>
      )}

      {v && v.kind !== "region" && v.kind !== "solid" && (
        <Section title="Colour" open={v.kind === "adjust"}>
          <div className="grid grid-cols-3 gap-1">
            {LOOKS.map((l) => (
              <button key={l.id} type="button" onClick={() => grade({ preset: l.id })} className={`rounded px-1 py-1.5 text-[10px] truncate ${v.grade.preset === l.id ? "bg-sky-500/25 text-sky-200 ring-1 ring-sky-500" : "btn-ghost"}`}>{l.name}</button>
            ))}
          </div>
          <SliderRow label="Exposure" value={v.grade.exposure} min={-2} max={2} digits={2} reset={0} onChange={(exposure) => grade({ exposure })} />
          {(["contrast", "saturation", "temperature", "tint", "shadows", "highlights"] as const).map((k) => (
            <SliderRow key={k} label={k[0].toUpperCase() + k.slice(1)} value={v.grade[k]} min={-1} max={1} factor={100} reset={0} onChange={(x) => grade({ [k]: x })} />
          ))}
          <SliderRow label="Gamma" value={v.grade.gamma} min={0.4} max={2.5} digits={2} reset={1} onChange={(gamma) => grade({ gamma })} />
          <SliderRow label="Hue" value={v.grade.hue} min={-180} max={180} step={1} unit="°" reset={0} onChange={(hue) => grade({ hue })} />
          <div className="flex items-center gap-1 text-[11px] text-zinc-400">
            <button type="button" onClick={loadLut} className="btn-ghost rounded px-2 py-1 text-[10px]">Load .cube LUT</button>
            <span className="truncate flex-1">{v.grade.lutPath.split(/[\\/]/).pop()}</span>
            {v.grade.lutPath && <button type="button" onClick={() => grade({ lutPath: "" })} className="hover:text-white">✕</button>}
          </div>
          {v.grade.lutPath && <SliderRow label="LUT strength" value={v.grade.lutAmount} min={0} max={1} factor={100} unit="%" reset={1} onChange={(lutAmount) => grade({ lutAmount })} />}
          <button type="button" onClick={() => grade(M.DEFAULT_GRADE)} className="text-[10px] text-zinc-500 hover:text-white">Reset colour</button>
        </Section>
      )}

      {v && v.kind !== "region" && v.kind !== "solid" && (
        <Section title="Effects" open={false}>
          <SliderRow label="Blur" value={v.fx.blur} min={0} max={60} step={0.5} digits={1} reset={0} onChange={(blur) => fx({ blur })} />
          <SliderRow label="Sharpen" value={v.fx.sharpen} min={0} max={1} factor={100} reset={0} onChange={(sharpen) => fx({ sharpen })} />
          <SliderRow label="Vignette" value={v.fx.vignette} min={0} max={1} factor={100} reset={0} onChange={(vignette) => fx({ vignette })} />
          <SliderRow label="Film grain" value={v.fx.grain} min={0} max={1} factor={100} reset={0} onChange={(grain) => fx({ grain })} />
          {pixels && (
            <>
              <Check label="Remove background colour (green screen)" value={v.fx.chroma} onChange={(chroma) => fx({ chroma })} />
              {v.fx.chroma && (
                <>
                  <ColorRow label="Key colour" value={v.fx.chromaColor} onChange={(chromaColor) => fx({ chromaColor })} />
                  <SliderRow label="Similarity" value={v.fx.chromaSimilarity} min={0} max={0.7} factor={100} reset={0.3} onChange={(chromaSimilarity) => fx({ chromaSimilarity })} />
                  <SliderRow label="Edge softness" value={v.fx.chromaSmooth} min={0} max={0.4} factor={100} reset={0.1} onChange={(chromaSmooth) => fx({ chromaSmooth })} />
                  <SliderRow label="Spill removal" value={v.fx.chromaSpill} min={0} max={1} factor={100} reset={0.5} onChange={(chromaSpill) => fx({ chromaSpill })} />
                </>
              )}
            </>
          )}
        </Section>
      )}

      {v && (
        <Section title="Crop & mask" open={v.mask.shape !== "none"}>
          {pixels &&
            ([["l", "Crop left"], ["r", "Crop right"], ["t", "Crop top"], ["b", "Crop bottom"]] as const).map(([k, label]) => (
              <SliderRow key={k} label={label} value={v.crop[k]} min={0} max={0.95} factor={100} unit="%" reset={0} onChange={(x) => crop({ [k]: x })} />
            ))}
          <Choice label="Mask" value={v.mask.shape} options={[{ value: "none", label: "None" }, { value: "rect", label: "Rectangle" }, { value: "ellipse", label: "Circle / ellipse" }]} onChange={(shape) => mask({ shape })} />
          {v.mask.shape !== "none" && (
            <>
              <SliderRow label="Mask X" value={v.mask.x} min={0} max={1} factor={100} unit="%" reset={0.5} onChange={(x) => mask({ x })} />
              <SliderRow label="Mask Y" value={v.mask.y} min={0} max={1} factor={100} unit="%" reset={0.5} onChange={(y) => mask({ y })} />
              <SliderRow label="Mask width" value={v.mask.w} min={0.02} max={2} factor={100} unit="%" onChange={(w) => mask({ w })} />
              <SliderRow label="Mask height" value={v.mask.h} min={0.02} max={2} factor={100} unit="%" onChange={(h) => mask({ h })} />
              {v.mask.shape === "rect" && <SliderRow label="Round corners" value={v.mask.radius} min={0} max={1} factor={100} unit="%" reset={0} onChange={(radius) => mask({ radius })} />}
              <SliderRow label="Feather" value={v.mask.feather} min={0} max={300} step={1} reset={0} onChange={(feather) => mask({ feather })} />
              <Check label="Invert mask" value={v.mask.invert} onChange={(invert) => mask({ invert })} />
            </>
          )}
        </Section>
      )}

      {a && (
        <Section title="Audio">
          {animatable(audios, "volume", "Volume", 0, 2, { factor: 100, unit: "%", limit: [0, 4] })}
          <SliderRow label="Fade in" value={a.fadeIn} min={0} max={Math.max(0.1, Math.min(10, a.duration))} step={0.05} digits={2} unit="s" reset={0} onChange={(x) => edit(audios, "fadeIn", (i) => ({ fadeIn: Math.min(x, i.duration) }))} />
          <SliderRow label="Fade out" value={a.fadeOut} min={0} max={Math.max(0.1, Math.min(10, a.duration))} step={0.05} digits={2} unit="s" reset={0} onChange={(x) => edit(audios, "fadeOut", (i) => ({ fadeOut: Math.min(x, i.duration) }))} />
          <SliderRow label="Bass" value={a.audioFx.bass} min={-15} max={15} step={0.5} digits={1} unit="dB" reset={0} onChange={(bass) => edit(audios, "eq", (i) => ({ audioFx: { ...i.audioFx, bass } }))} />
          <SliderRow label="Treble" value={a.audioFx.treble} min={-15} max={15} step={0.5} digits={1} unit="dB" reset={0} onChange={(treble) => edit(audios, "eq", (i) => ({ audioFx: { ...i.audioFx, treble } }))} />
          <Check label="Reduce background noise (heard in the export)" value={a.audioFx.denoise} onChange={(denoise) => edit(audios, "denoise", (i) => ({ audioFx: { ...i.audioFx, denoise } }))} />
          <button type="button" onClick={level} className="btn-ghost rounded px-2 py-1 text-[10px]">Level the volume</button>
        </Section>
      )}

      {speedSection(items)}
      {v && keyList(v)}
      {a && keyList(a)}
    </div>
  );
};
