import { describe, expect, it } from "vitest";
import * as M from "./model";

const media = (over: Partial<M.Media> = {}): M.Media => ({
  id: M.uid(),
  path: "C:\\v.mp4",
  name: "v.mp4",
  kind: "video",
  duration: 10,
  width: 1280,
  height: 720,
  fps: 30,
  codec: "h264",
  colorSpace: "bt709",
  audioStreams: [{ index: 0, title: "Audio 1", channels: 2, codec: "aac" }],
  needsProxy: false,
  ...over,
});

const withClip = () => {
  const { project, ids } = M.addMedia(M.newProject(), media(), 0);
  return { project, video: ids[0], audio: ids[1] };
};
const get = (p: M.Project, id: string) => p.items.find((i) => i.id === id)!;
const on = (p: M.Project, kind: M.ItemKind) =>
  p.items.filter((i) => i.kind === kind).sort((a, b) => a.start - b.start);
const times = (items: M.Item[]) => items.map((i) => [+i.start.toFixed(3), +M.end(i).toFixed(3), +i.inPoint.toFixed(3)]);
const noOverlap = (p: M.Project) => {
  for (const t of p.tracks) {
    const list = p.items.filter((i) => i.trackId === t.id).sort((a, b) => a.start - b.start);
    for (let i = 1; i < list.length; i++) expect(list[i].start).toBeGreaterThanOrEqual(M.end(list[i - 1]) - 1e-5);
  }
};

describe("adding media", () => {
  it("adapts the frame to the first clip and splits picture and sound", () => {
    const { project } = M.addMedia(M.newProject(), media({ width: 1080, height: 1920, fps: 59.94 }), 0);
    expect([project.width, project.height, project.fps]).toEqual([1080, 1920, 60]);
    expect(project.items.map((i) => i.kind)).toEqual(["video", "audio"]);
    expect(project.items[0].linkId).toBe(project.items[1].linkId);
    expect(project.items[0].linkId).not.toBe("");
  });

  it("puts system sound and microphone on separate tracks", () => {
    const streams = ["System Audio", "Microphone"].map((title, index) => ({ index, title, channels: 2, codec: "aac" }));
    const { project } = M.addMedia(M.newProject(), media({ audioStreams: streams }), 0);
    const audio = on(project, "audio");
    expect(audio.map((a) => a.streamIndex)).toEqual([0, 1]);
    expect(audio[0].trackId).not.toBe(audio[1].trackId);
  });

  it("never overlaps existing clips", () => {
    let p = withClip().project;
    for (let i = 0; i < 4; i++) p = M.addMedia(p, media(), 2 + i).project;
    noOverlap(p);
  });
});

describe("cutting", () => {
  it("cuts picture and sound together, and only the sound when unlinked", () => {
    const { project, video, audio } = withClip();
    const both = M.split(project, 4, M.withLinks(project, [video]));
    expect(times(on(both, "video"))).toEqual([[0, 4, 0], [4, 10, 4]]);
    expect(times(on(both, "audio"))).toEqual([[0, 4, 0], [4, 10, 4]]);
    const [, v2] = on(both, "video");
    const [, a2] = on(both, "audio");
    expect(v2.linkId).toBe(a2.linkId);
    expect(v2.linkId).not.toBe(get(both, video).linkId);

    // Only the sound is selected: the picture stays whole, and all parts still move together.
    const cut = M.split(project, 4, new Set([audio]));
    expect(on(cut, "video")).toHaveLength(1);
    expect(on(cut, "audio")).toHaveLength(2);
    expect(M.withLinks(cut, [video]).size).toBe(3);
    const gone = M.remove(cut, [on(cut, "audio")[1].id], false);
    expect(gone.items).toHaveLength(2);
    const trimmed = M.trim(project, audio, "end", -3, false, new Set([audio]));
    expect([get(trimmed, audio).duration, get(trimmed, video).duration]).toEqual([7, 10]);
  });

  it("keeps animation curves unchanged across a cut", () => {
    const { project, video } = withClip();
    const keys: M.Keyframe[] = [
      { t: 1, v: 0, ease: "easeInOut" },
      { t: 7, v: 100, ease: "linear" },
    ];
    const p = M.patchItems(project, [video], () => ({ keys: { x: keys } }));
    const before = [2, 3.9, 4.1, 6].map((t) => M.poseAt(p, get(p, video), t)!.x);
    const cut = M.split(p, 4, null);
    const after = [2, 3.9, 4.1, 6].map((t) => on(cut, "video").map((i) => M.poseAt(cut, i, t)).find(Boolean)!.x);
    after.forEach((v, i) => expect(v).toBeCloseTo(before[i], 6));
  });

  it("splits reversed clips so each half shows the same pictures", () => {
    const { project, video } = withClip();
    const p = M.patchItems(project, [video], () => ({ reversed: true }));
    const cut = M.split(p, 3, null);
    for (const t of [1, 2.5, 3.5, 9]) {
      const i = on(cut, "video").find((x) => t >= x.start && t < M.end(x))!;
      expect(M.sourceTime(i, t)).toBeCloseTo(M.sourceTime(get(p, video), t), 6);
    }
  });

  it("ripple delete closes the gap on every track", () => {
    let p = withClip().project;
    p = M.split(M.split(p, 3, null), 5, null);
    p = M.remove(p, M.withLinks(p, [on(p, "video")[1].id]), true);
    expect(times(on(p, "video"))).toEqual([[0, 3, 0], [3, 8, 5]]);
    expect(times(on(p, "audio"))).toEqual([[0, 3, 0], [3, 8, 5]]);
  });

  it("ripple delete never pushes other tracks into each other", () => {
    let p = withClip().project;
    p = M.split(M.split(p, 3, null), 5, null);
    const music = media({ kind: "audio", duration: 20 });
    p = M.addMedia(p, music, 0).project;
    p = M.remove(p, [on(p, "video")[1].id], true);
    noOverlap(p);
    // The music still plays through the hole, so time cannot be closed there.
    expect(on(p, "video")[1].start).toBe(5);
  });

  it("removes silent stretches from all tracks at once", () => {
    let p = withClip().project;
    p = M.cutRanges(p, [[1, 2], [6, 8]]);
    expect(times(on(p, "video"))).toEqual([[0, 1, 0], [1, 5, 2], [5, 7, 8]]);
    expect(times(on(p, "audio"))).toEqual(times(on(p, "video")));
    noOverlap(p);
  });

  it("respects locked tracks", () => {
    const { project, video } = withClip();
    const p = { ...project, tracks: project.tracks.map((t) => ({ ...t, locked: true })) };
    expect(M.split(p, 4, null)).toBe(p);
    expect(M.remove(p, [video], false)).toBe(p);
    expect(M.move(p, new Set([video]), 1, video, null)).toBeNull();
  });
});

describe("trimming and moving", () => {
  it("trims the start with its sound and stops at the source's edges", () => {
    const { project, video } = withClip();
    let p = M.trim(project, video, "start", 2, false);
    expect(times(on(p, "video"))).toEqual([[2, 10, 2]]);
    expect(times(on(p, "audio"))).toEqual([[2, 10, 2]]);
    p = M.trim(p, video, "start", -50, false);
    expect(times(on(p, "video"))).toEqual([[0, 10, 0]]);
    expect(M.trim(p, video, "end", 5, false)).toBe(p);
  });

  it("ripple trim moves what follows", () => {
    const { project, video } = withClip();
    const cut = M.split(project, 5, null);
    const p = M.trim(cut, video, "end", -2, true);
    expect(times(on(p, "video"))).toEqual([[0, 3, 0], [3, 8, 5]]);
    const q = M.trim(cut, video, "start", 2, true);
    expect(times(on(q, "video"))).toEqual([[0, 3, 2], [3, 8, 5]]);
  });

  it("dropping a clip in the middle of another cuts a hole", () => {
    const { project, video } = withClip();
    const added = M.addMedia(project, media({ duration: 2, audioStreams: [] }), 20);
    const id = added.ids[0];
    const p = M.move(added.project, new Set([id]), -16, id, get(project, video).trackId)!;
    expect(times(on(p, "video"))).toEqual([[0, 4, 0], [4, 6, 0], [6, 10, 6]]);
    noOverlap(p);
    expect(new Set(p.items.map((i) => i.id)).size).toBe(p.items.length);
  });

  it("moves linked sound along but keeps it on its own track", () => {
    const { project, video, audio } = withClip();
    const v2 = project.tracks[0].id;
    const p = M.move(project, M.withLinks(project, [video]), 3, video, v2)!;
    expect(get(p, video).trackId).toBe(v2);
    expect([get(p, video).start, get(p, audio).start]).toEqual([3, 3]);
    expect(get(p, audio).trackId).toBe(get(project, audio).trackId);
  });

  it("changes speed without touching the content", () => {
    const { project, video } = withClip();
    const p = M.setSpeed(project, [video], 2);
    expect(on(p, "video")[0].duration).toBe(5);
    expect(on(p, "audio")[0].duration).toBe(5);
    expect(M.sourceTime(get(p, video), 5)).toBeCloseTo(10);
  });
});

describe("animation", () => {
  it("keeps the first clip under a transition and fades the second in", () => {
    const { project, video } = withClip();
    let p = M.split(project, 5, null);
    const second = on(p, "video")[1];
    p = M.setTransition(p, second.id, "dissolve", 1);
    expect(M.poseAt(p, get(p, video), 5.5)!.opacity).toBe(1);
    expect(M.poseAt(p, get(p, second.id), 5.5)!.opacity).toBeCloseTo(0.5);
    expect(M.poseAt(p, get(p, video), 6.1)).toBeNull();
    const [a, b] = on(p, "audio");
    const power = M.gainAt(p, a, 5.3) ** 2 + M.gainAt(p, b, 5.3) ** 2;
    expect(power).toBeCloseTo(1);
  });

  it("adds keyframes only for animated properties", () => {
    const item = M.newItem({ kind: "image", trackId: "t", start: 2, duration: 5 });
    expect(M.setValue(item, "x", 40, 3)).toEqual({ x: 40 });
    const animated = { ...item, keys: M.setKey(item, "x", 0, 10) };
    const patched = { ...animated, ...M.setValue(animated, "x", 50, 4) };
    expect(patched.keys.x!.map((k) => [k.t, k.v])).toEqual([[0, 10], [2, 50]]);
    const one = { ...patched, ...M.removeKey(patched, "x", 0) };
    expect(M.removeKey(one, "x", 0)).toEqual({ keys: {}, x: 50 });
  });
});

describe("subtitles", () => {
  it("reads and writes SRT", () => {
    const srt = "\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n<i>আমার</i> লেখা\r\nline two\r\n\r\n2\r\n01:00:00,000 --> 01:00:01,250\r\nEnd\r\n";
    const list = M.parseSrt(srt);
    expect(list).toEqual([
      { start: 1.5, end: 3, text: "আমার লেখা\nline two" },
      { start: 3600, end: 3601.25, text: "End" },
    ]);
    expect(M.parseSrt(M.formatSrt(list))).toEqual(list);
  });

  it("follows a clip's cut and speed", () => {
    const item = M.newItem({ kind: "audio", trackId: "t", start: 10, duration: 2, inPoint: 4, speed: 2 });
    const list = M.captionsForItem(item, [{ start: 0, end: 3, text: "cut" }, { start: 6, end: 9, text: "kept" }]);
    expect(list).toEqual([{ start: 11, end: 12, text: "kept" }]);
  });

  it("maps silences and leaves room around speech", () => {
    const item = M.newItem({ kind: "audio", trackId: "t", start: 5, duration: 10 });
    expect(M.silencesOnTimeline(item, [[0, 1], [3, 3.2], [4, 6]], 0.1)).toEqual([[5, 5.9], [9.1, 10.9]]);
  });
});
