import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateDirSize, cancelDirSize } from "../commander/fs-ops.ts";
import { dirSizeCalcId, dirSizeRunToast, emptyDirSizeRunOutcome } from "../view/dir-size-run.ts";

const outcome = (changes: Partial<ReturnType<typeof emptyDirSizeRunOutcome>>) => ({ ...emptyDirSizeRunOutcome(), ...changes });

describe("dirSizeRunToast", () => {
  test("reports the measured folders and their total", () => {
    expect(dirSizeRunToast(outcome({ measured: 3, totalBytes: 230 }))).toEqual({
      text: "Calculated 3 folder sizes (230 B)",
      failed: false,
    });
    expect(dirSizeRunToast(outcome({ measured: 1, totalBytes: 65 }))?.text).toBe("Calculated 1 folder size (65 B)");
  });

  test("counts folders that couldn't be measured alongside the measured ones", () => {
    expect(dirSizeRunToast(outcome({ measured: 2, totalBytes: 2048, failed: 1, cancelledByHost: 1 }))).toEqual({
      text: "Calculated 2 folder sizes (2.00 KB), 2 couldn't be measured",
      failed: false,
    });
  });

  test("says why when no folder could be measured", () => {
    expect(dirSizeRunToast(outcome({ failed: 3, firstFailure: "EACCES: permission denied" }))).toEqual({
      text: "Couldn't measure folder sizes: EACCES: permission denied",
      failed: true,
    });
    expect(dirSizeRunToast(outcome({ failed: 1 }))).toEqual({ text: "Couldn't measure folder sizes", failed: true });
    expect(dirSizeRunToast(outcome({ cancelledByHost: 3 }))).toEqual({ text: "Folder size calculation was cancelled", failed: true });
  });

  test("stays quiet when there was nothing to measure", () => {
    expect(dirSizeRunToast(emptyDirSizeRunOutcome())).toBeNull();
  });
});

describe("dirSizeCalcId", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "commander-dir-size-run-"));
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "notes.txt"), "Initial notes.\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("a view loaded again isn't caught by the previous load's cancelled calculation", async () => {
    cancelDirSize(dirSizeCalcId("view-first-load", "left", 1));
    const totals = await calculateDirSize(join(root, "docs"), dirSizeCalcId("view-second-load", "left", 1));
    expect(totals).toEqual({ size: 15, files: 1, folders: 0 });
  });
});
