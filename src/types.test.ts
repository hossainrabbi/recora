import { describe, it, expect } from "vitest";
import {
  formatBytes,
  formatDuration,
  formatYouTubeChapters,
  isNewerVersion,
  UI_LABELS,
} from "./types";

describe("Recora Formatting & Localization Utilities", () => {
  it("formats byte sizes accurately", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024 * 1024 * 5.5)).toBe("5.5 MB");
  });

  it("formats recording duration timers accurately", () => {
    expect(formatDuration(0)).toBe("00:00.0");
    expect(formatDuration(65.4)).toBe("01:05.4");
    expect(formatDuration(3661)).toBe("01:01:01");
  });

  it("provides localized UI labels for English, Spanish, and German", () => {
    expect(UI_LABELS.en.startRecording).toBe("Start Recording");
    expect(UI_LABELS.es.startRecording).toBe("Iniciar Grabación");
    expect(UI_LABELS.de.startRecording).toBe("Aufnahme starten");
  });

  it("compares semantic release tags accurately", () => {
    expect(isNewerVersion("v1.16.0", "1.15.0")).toBe(true);
    expect(isNewerVersion("v2.0.0", "1.9.9")).toBe(true);
    expect(isNewerVersion("v1.15.0", "1.15.0")).toBe(false);
    expect(isNewerVersion("v1.14.9", "1.15.0")).toBe(false);
  });

  it("formats timestamped chapter markers for YouTube", () => {
    expect(formatYouTubeChapters([])).toBe("");
    expect(formatYouTubeChapters([84, 12, 12])).toBe(
      "00:00 Start\n00:12 Chapter 1\n01:24 Chapter 2"
    );
    expect(formatYouTubeChapters([0, 3665])).toBe(
      "00:00 Chapter 1\n01:01:05 Chapter 2"
    );
  });
});
