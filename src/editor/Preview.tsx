import React, { useRef } from "react";
import { drag, useSize } from "./controls";
import type { Engine } from "./engine";
import * as M from "./model";
import type { Change } from "./useProject";

interface Props {
  project: M.Project;
  engine: Engine | null;
  time: number;
  playing: boolean;
  selected: Set<string>;
  onSelect: (ids: Set<string>) => void;
  change: Change;
  children: React.ReactNode;
}

const hasBox = (i: M.Item) => i.kind === "region" || i.kind === "solid" || i.kind === "adjust";

/** The picture with handles to move, resize and turn the selected item. */
export const Preview: React.FC<Props> = ({ project, engine, time, playing, selected, onSelect, change, children }) => {
  const outer = useRef<HTMLDivElement>(null);
  const [w, h] = useSize(outer);
  const fit = Math.min(w / project.width, h / project.height) || 0;
  const [pw, ph] = [project.width * fit, project.height * fit];

  const visual = project.items.filter((i) => selected.has(i.id) && M.isVisual(i));
  const item = visual.length === 1 && !playing ? visual[0] : null;
  const onScreen = item && time >= item.start && time < M.end(item) ? item : null;
  const locked = !!onScreen && M.isLocked(project, onScreen);
  const t = onScreen ? time - onScreen.start : 0;
  const at = (prop: M.Prop) => (onScreen ? M.valueAt(onScreen, prop, t) : 0);
  const [bw, bh] = onScreen && engine ? engine.baseSize(onScreen) : [0, 0];
  const pose = { x: at("x"), y: at("y"), scale: at("scale"), rotation: at("rotation") };
  const left = (project.width / 2 + pose.x) * fit;
  const top = (project.height / 2 + pose.y) * fit;

  const set = (id: string, values: Partial<Record<M.Prop, number>>, tag: string) =>
    change(
      (p) =>
        M.patchItems(p, [id], (i) =>
          Object.entries(values).reduce<Partial<M.Item>>(
            (acc, [prop, v]) => {
              const now = { ...i, ...acc } as M.Item;
              return { ...acc, ...M.setValue(now, prop as M.Prop, v!, time) };
            },
            {}
          )
        ),
      tag
    );

  const press = (e: React.PointerEvent) => {
    if (e.button !== 0 || !engine || playing) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const px = (e.clientX - rect.left) / fit - project.width / 2;
    const py = (e.clientY - rect.top) / fit - project.height / 2;
    const hits = engine
      .visible()
      .reverse()
      .filter(({ item: i, pose: o }) => {
        const [iw, ih] = engine.baseSize(i);
        const a = (-o.rotation * Math.PI) / 180;
        const [dx, dy] = [px - o.x, py - o.y];
        const u = dx * Math.cos(a) - dy * Math.sin(a);
        const v = dx * Math.sin(a) + dy * Math.cos(a);
        return Math.abs(u) <= (iw * o.scale) / 2 && Math.abs(v) <= (ih * o.scale) / 2 && !M.isLocked(project, i);
      })
      .map((x) => x.item);
    // Keep the current selection when it is under the pointer, even behind something else.
    const target = hits.find((i) => selected.has(i.id)) ?? hits[0];
    if (!target) return onSelect(new Set());
    if (!selected.has(target.id)) onSelect(M.withLinks(project, [target.id]));
    const lt = time - target.start;
    const [x0, y0] = [M.valueAt(target, "x", lt), M.valueAt(target, "y", lt)];
    const tag = `drag:${M.uid()}`;
    drag(e, (dx, dy, ev) => {
      let [x, y] = [x0 + dx / fit, y0 + dy / fit];
      if (ev.shiftKey) Math.abs(dx) > Math.abs(dy) ? (y = y0) : (x = x0);
      if (!ev.ctrlKey) {
        if (Math.abs(x) * fit < 7) x = 0;
        if (Math.abs(y) * fit < 7) y = 0;
      }
      set(target.id, { x: Math.round(x), y: Math.round(y) }, tag);
    });
  };

  const centre = () => {
    const r = outer.current!.querySelector("[data-stage]")!.getBoundingClientRect();
    return [r.left + left, r.top + top];
  };

  const resize = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!onScreen) return;
    const [cx, cy] = centre();
    const start = Math.hypot(e.clientX - cx, e.clientY - cy);
    const tag = `drag:${M.uid()}`;
    const { id } = onScreen;
    const boxed = hasBox(onScreen);
    const a = (-pose.rotation * Math.PI) / 180;
    drag(e, (_x, _y, ev) => {
      const [dx, dy] = [ev.clientX - cx, ev.clientY - cy];
      if (boxed) {
        const u = Math.abs(dx * Math.cos(a) - dy * Math.sin(a));
        const v = Math.abs(dx * Math.sin(a) + dy * Math.cos(a));
        const k = 2 / (fit * pose.scale);
        change((p) => M.patchItems(p, [id], () => ({ boxW: Math.max(8, Math.round(u * k)), boxH: Math.max(8, Math.round(v * k)) })), tag);
      } else {
        set(id, { scale: M.clamp((pose.scale * Math.hypot(dx, dy)) / Math.max(4, start), 0.02, 20) }, tag);
      }
    });
  };

  const turn = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!onScreen) return;
    const [cx, cy] = centre();
    const tag = `drag:${M.uid()}`;
    const { id } = onScreen;
    drag(e, (_x, _y, ev) => {
      let angle = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      if (angle > 180) angle -= 360;
      const right = Math.round(angle / 45) * 45;
      if (Math.abs(angle - right) < 4) angle = right;
      set(id, { rotation: Math.round(angle) }, tag);
    });
  };

  const handle = "absolute w-3 h-3 bg-white border border-sky-600 rounded-sm pointer-events-auto";
  return (
    <div className="flex-1 min-h-0 bg-[#08080a] p-3">
      <div ref={outer} className="w-full h-full relative">
        <div data-stage className="absolute" style={{ width: pw, height: ph, left: (w - pw) / 2, top: (h - ph) / 2 }} onPointerDown={press}>
          {children}
          {onScreen && !locked && bw > 0 && (
            <div className="absolute inset-0 pointer-events-none">
              {pose.x === 0 && <div className="absolute inset-y-0 left-1/2 w-px bg-rose-400/40" />}
              {pose.y === 0 && <div className="absolute inset-x-0 top-1/2 h-px bg-rose-400/40" />}
              <div
                className="absolute border border-sky-400"
                style={{
                  left,
                  top,
                  width: bw * pose.scale * fit,
                  height: bh * pose.scale * fit,
                  transform: `translate(-50%, -50%) rotate(${pose.rotation}deg)`,
                }}
              >
                {["-top-1.5 -left-1.5 cursor-nwse-resize", "-top-1.5 -right-1.5 cursor-nesw-resize", "-bottom-1.5 -left-1.5 cursor-nesw-resize", "-bottom-1.5 -right-1.5 cursor-nwse-resize"].map((c) => (
                  <div key={c} data-handle="resize" className={`${handle} ${c}`} onPointerDown={resize} />
                ))}
                <div title="Drag to rotate" data-handle="rotate" onPointerDown={turn} className={`${handle} rounded-full left-1/2 -ml-1.5 top-3 cursor-grab`} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
