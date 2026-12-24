import { useCallback, useRef, useState } from "react";
import { newProject, Project } from "./model";

interface State {
  past: Project[];
  present: Project;
  future: Project[];
  /** Consecutive changes with the same tag become one undo step. */
  tag: string;
  at: number;
}

type Action =
  | { type: "change"; fn: (p: Project) => Project; tag: string }
  | { type: "load"; project: Project }
  | { type: "undo" }
  | { type: "redo" };

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "load":
      return { past: [], present: a.project, future: [], tag: "", at: 0 };
    case "undo": {
      const previous = s.past[s.past.length - 1];
      return previous
        ? { past: s.past.slice(0, -1), present: previous, future: [s.present, ...s.future], tag: "", at: 0 }
        : s;
    }
    case "redo": {
      const [next, ...rest] = s.future;
      return next ? { past: [...s.past, s.present], present: next, future: rest, tag: "", at: 0 } : s;
    }
    case "change": {
      const present = a.fn(s.present);
      if (present === s.present) return s;
      const now = Date.now();
      const merge = !!a.tag && a.tag === s.tag && (a.tag.startsWith("drag:") || now - s.at < 900);
      return {
        past: merge ? s.past : [...s.past.slice(-199), s.present],
        present,
        future: [],
        tag: a.tag,
        at: now,
      };
    }
  }
}

export type Change = (fn: (p: Project) => Project, tag?: string) => void;

export function useProject() {
  const [state, setState] = useState<State>(() => ({ past: [], present: newProject(), future: [], tag: "", at: 0 }));
  const latest = useRef(state);
  // Runs each change once, right away. React may run reducers later and twice, and changes read
  // the selection and playhead of the moment and make new ids.
  const dispatch = useCallback((action: Action) => {
    latest.current = reducer(latest.current, action);
    setState(latest.current);
  }, []);
  const change: Change = useCallback((fn, tag = "") => dispatch({ type: "change", fn, tag }), [dispatch]);
  return {
    project: state.present,
    change,
    load: useCallback((project: Project) => dispatch({ type: "load", project }), [dispatch]),
    undo: useCallback(() => dispatch({ type: "undo" }), [dispatch]),
    redo: useCallback(() => dispatch({ type: "redo" }), [dispatch]),
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}
