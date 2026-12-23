import React from "react";
import ReactDOM from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { RegionSelectorOverlay } from "./components/RegionSelectorOverlay";
import { RecordingIndicatorOverlay } from "./components/RecordingIndicatorOverlay";
import { WebcamOverlay } from "./components/WebcamOverlay";
import { ScreenDrawOverlay } from "./components/ScreenDrawOverlay";

const params = new URLSearchParams(window.location.search);
const windowType = params.get("window");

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
    ) : (
      <App />
    )}
  </React.StrictMode>
);
