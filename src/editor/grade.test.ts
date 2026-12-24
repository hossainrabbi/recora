import { describe, expect, it } from "vitest";
import { gradeColor, gradeTable, LUT_SIZE, parseCube } from "./grade";
import { DEFAULT_GRADE } from "./model";

const swap = () => {
  const lines = ["# comment", 'TITLE "swap"', "LUT_3D_SIZE 2"];
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) lines.push(`${b} ${g} ${r}`);
  return lines.join("\n");
};

describe("colour", () => {
  it("does nothing by default", () => {
    expect(gradeTable(DEFAULT_GRADE, null)).toBeNull();
    gradeColor([0.2, 0.5, 0.8], DEFAULT_GRADE, null).forEach((v, i) => expect(v).toBeCloseTo([0.2, 0.5, 0.8][i], 6));
  });

  it("applies saturation, exposure and .cube files", () => {
    const [r, g, b] = gradeColor([0.9, 0.2, 0.1], { ...DEFAULT_GRADE, saturation: -1 }, null);
    expect(r).toBeCloseTo(g);
    expect(g).toBeCloseTo(b);
    expect(gradeColor([0.2, 0.2, 0.2], { ...DEFAULT_GRADE, exposure: 1 }, null)[0]).toBeCloseTo(0.4);
    const cube = parseCube(swap());
    const out = gradeColor([0.9, 0.5, 0.1], { ...DEFAULT_GRADE, lutPath: "x" }, cube);
    [0.1, 0.5, 0.9].forEach((v, i) => expect(out[i]).toBeCloseTo(v));
  });

  it("writes tables with red changing fastest and rejects broken files", () => {
    const table = gradeTable({ ...DEFAULT_GRADE, exposure: 0.0001 }, null)!;
    expect(table).toHaveLength(LUT_SIZE ** 3 * 3);
    expect([table[3], table[4], table[5]].map((v) => v > 1000)).toEqual([true, false, false]);
    expect(() => parseCube("LUT_3D_SIZE 4\n0 0 0")).toThrow();
  });
});
