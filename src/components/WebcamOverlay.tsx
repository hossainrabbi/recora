import React, { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Circle, Square, FlipHorizontal2, X, CameraOff } from "lucide-react";
import { api } from "../api";

export const WebcamOverlay: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isCircle, setIsCircle] = useState<boolean>(true);
  const [mirrored, setMirrored] = useState<boolean>(true);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let active = true;

    navigator.mediaDevices
      .getUserMedia({ video: { width: 640, height: 640 }, audio: false })
      .then((s) => {
        if (!active) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (videoRef.current) {
          videoRef.current.srcObject = s;
        }
      })
      .catch((err) => {
        if (active) setError(String(err?.message || "Camera unavailable"));
      });

    return () => {
      active = false;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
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
      className={`group relative w-screen h-screen overflow-hidden bg-[#111114] border-2 border-white/20 shadow-2xl cursor-grab active:cursor-grabbing select-none ${
        isCircle ? "rounded-full" : "rounded-2xl"
      }`}
    >
      {error ? (
        <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-zinc-400 gap-2">
          <CameraOff className="w-7 h-7 text-zinc-500" />
          <span className="text-[11px] leading-snug">{error}</span>
        </div>
      ) : (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover pointer-events-none ${
            mirrored ? "-scale-x-100" : ""
          }`}
        />
      )}

      {/* Hover Quick Controls */}
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="absolute bottom-2.5 left-1/2 -translate-x-1/2 flex items-center gap-1 px-2 py-1 rounded-full bg-black/75 border border-white/15 opacity-0 group-hover:opacity-100 transition"
      >
        <button
          onClick={() => setIsCircle((v) => !v)}
          className="p-1 rounded-full hover:bg-white/15 text-white"
          title={isCircle ? "Switch to rounded square" : "Switch to circle"}
        >
          {isCircle ? <Square className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
        </button>
        <button
          onClick={() => setMirrored((v) => !v)}
          className="p-1 rounded-full hover:bg-white/15 text-white"
          title="Flip horizontally"
        >
          <FlipHorizontal2 className="w-3 h-3" />
        </button>
        <button
          onClick={() => api.toggleWebcamOverlay(false).catch(() => {})}
          className="p-1 rounded-full hover:bg-rose-500/80 text-white"
          title="Close webcam"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
