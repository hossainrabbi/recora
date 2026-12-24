import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { RegionSelectorOverlay } from "./components/RegionSelectorOverlay";
import { RecordingIndicatorOverlay } from "./components/RecordingIndicatorOverlay";
import { WebcamOverlay } from "./components/WebcamOverlay";
import { ScreenDrawOverlay } from "./components/ScreenDrawOverlay";
import { KeystrokeOverlay } from "./components/KeystrokeOverlay";

const params = new URLSearchParams(window.location.search);
const windowType = params.get("window");

// These windows are transparent; the page's own background would paint over the desktop.
if (["webcam-overlay", "screen-draw", "keystroke-overlay"].includes(windowType ?? "")) {
  document.body.style.background = "transparent";
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {windowType === "region-selector" ? (
      <RegionSelectorOverlay />
    ) : windowType === "recording-indicator" ? (
      <RecordingIndicatorOverlay />
    ) : windowType === "webcam-overlay" ? (
      <WebcamOverlay />
    ) : windowType === "screen-draw" ? (
      <ScreenDrawOverlay />
    ) : windowType === "keystroke-overlay" ? (
      <KeystrokeOverlay />
    ) : (
      <App />
    )}
  </React.StrictMode>
);
