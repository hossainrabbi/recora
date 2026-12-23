import React, { useEffect, useRef, useState } from "react";
import { PenTool, Highlighter, Square, Eraser, Undo2, X } from "lucide-react";
import { api } from "../api";

type Tool = "pen" | "highlighter" | "rect";

const COLORS = ["#ef4444", "#facc15", "#22c55e", "#38bdf8", "#ffffff"];

export const ScreenDrawOverlay: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>("#ef4444");
  const drawingRef = useRef<boolean>(false);
  const startRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const historyRef = useRef<ImageData[]>([]);
  const snapshotRef = useRef<ImageData | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener("resize", resize);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        api.toggleDrawOverlay(false).catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const getCtx = () => canvasRef.current?.getContext("2d") || null;

  const pushHistory = () => {
    const canvas = canvasRef.current;
    const ctx = getCtx();
    if (!canvas || !ctx) return;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    historyRef.current.push(data);
    if (historyRef.current.length > 25) historyRef.current.shift();
  };

  const handleDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const ctx = getCtx();
    if (!canvas || !ctx) return;
    pushHistory();
    snapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    drawingRef.current = true;
    startRef.current = { x: e.clientX, y: e.clientY };

    if (tool !== "rect") {
      ctx.beginPath();
      ctx.moveTo(e.clientX, e.clientY);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = tool === "highlighter" ? `${color}66` : color;
      ctx.lineWidth = tool === "highlighter" ? 18 : 4;
    }
  };

  const handleMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const ctx = getCtx();
    if (!ctx) return;

    if (tool === "rect") {
      if (snapshotRef.current) {
        ctx.putImageData(snapshotRef.current, 0, 0);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = 3.5;
      ctx.strokeRect(
        startRef.current.x,
        startRef.current.y,
        e.clientX - startRef.current.x,
        e.clientY - startRef.current.y
      );
    } else {
      ctx.lineTo(e.clientX, e.clientY);
      ctx.stroke();
    }
  };

  const handleUp = () => {
    drawingRef.current = false;
    snapshotRef.current = null;
  };

  const handleUndo = () => {
    const ctx = getCtx();
    const prev = historyRef.current.pop();
    if (ctx && prev) {
      ctx.putImageData(prev, 0, 0);
    }
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = getCtx();
    if (!canvas || !ctx) return;
    pushHistory();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };

  return (
    <div className="fixed inset-0 w-screen h-screen bg-transparent overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        onPointerLeave={handleUp}
        className="w-full h-full cursor-crosshair block"
      />

      {/* Floating Annotation Toolbar */}
      <div className="fixed top-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#131316]/95 border border-[#2c2c34] shadow-2xl text-zinc-200">
        <button
          onClick={() => setTool("pen")}
          className={`p-1.5 rounded-lg transition ${tool === "pen" ? "bg-[#2a2a33] text-white" : "hover:bg-[#1f1f26]"}`}
          title="Pen"
        >
          <PenTool className="w-4 h-4" />
        </button>
        <button
          onClick={() => setTool("highlighter")}
          className={`p-1.5 rounded-lg transition ${tool === "highlighter" ? "bg-[#2a2a33] text-white" : "hover:bg-[#1f1f26]"}`}
          title="Highlighter"
        >
          <Highlighter className="w-4 h-4" />
        </button>
        <button
          onClick={() => setTool("rect")}
          className={`p-1.5 rounded-lg transition ${tool === "rect" ? "bg-[#2a2a33] text-white" : "hover:bg-[#1f1f26]"}`}
          title="Rectangle"
        >
          <Square className="w-4 h-4" />
        </button>

        <div className="w-px h-5 bg-[#2a2a33] mx-1" />

        <div className="flex items-center gap-1">
          {COLORS.map((c) => (
            <button
              key={c}
              onClick={() => setColor(c)}
              className={`w-4 h-4 rounded-full border transition ${
                color === c ? "scale-110 border-white" : "border-white/25"
              }`}
              style={{ backgroundColor: c }}
              title={c}
            />
          ))}
        </div>

        <div className="w-px h-5 bg-[#2a2a33] mx-1" />

        <button
          onClick={handleUndo}
          className="p-1.5 rounded-lg hover:bg-[#1f1f26]"
          title="Undo"
        >
          <Undo2 className="w-4 h-4" />
        </button>
        <button
          onClick={handleClear}
          className="p-1.5 rounded-lg hover:bg-[#1f1f26]"
          title="Clear All"
        >
          <Eraser className="w-4 h-4" />
        </button>
        <button
          onClick={() => api.toggleDrawOverlay(false).catch(() => {})}
          className="p-1.5 rounded-lg hover:bg-rose-600/80 text-white ml-1"
          title="Close Drawing (Esc)"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
