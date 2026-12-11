import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareDirectories } from "../commander/compare.ts";
import { DEFAULT_MULTI_RENAME } from "../commander/model.ts";
import { applyMultiRename, previewMultiRename, revertRenamePairs } from "../commander/multi-rename.ts";
import { searchFiles } from "../commander/search.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-tools-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("searchFiles", () => {
  test("searches recursively by glob and file content while skipping ignored dirs", async () => {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "src", "alpha.ts"), "const needle = 42;\nexport default needle;\n");
    writeFileSync(join(root, "src", "beta.ts"), "const other = 1;\n");
    writeFileSync(join(root, "node_modules", "pkg", "ignored.ts"), "const needle = 99;\n");

    const res = await searchFiles({
      rootPath: root,
      namePattern: "*.ts",
      contentPattern: "needle",
      regex: false,
      caseSensitive: false,
      includeHidden: false,
      skipIgnoredDirs: true,
    });
    expect(res.entries).toHaveLength(1);
    expect(res.entries[0]!.name).toBe("alpha.ts");
    expect(res.entries[0]!.matchLine?.line).toBe(1);
    expect(res.entries[0]!.matchLine?.text).toContain("needle");
  });
});

describe("multi-rename", () => {
  test("expands [N], [C], [E], search/replace, case, and applies with cycle-safe swap + undo", async () => {
    const f1 = join(root, "Photo A.JPG");
    const f2 = join(root, "Photo B.JPG");
    writeFileSync(f1, "1");
    writeFileSync(f2, "2");

    const cfg = {
      ...DEFAULT_MULTI_RENAME,
      nameMask: "img_[C]_[N]",
      extMask: "[E]",
      search: " ",
      replace: "_",
      caseTransform: "lower" as const,
      counterStart: 1,
      counterStep: 1,
      counterDigits: 2,
    };

    const preview = await previewMultiRename([f1, f2], cfg);
    expect(preview.map((r) => r.newName)).toEqual(["img_01_photo_a.jpg", "img_02_photo_b.jpg"]);
    expect(preview.every((r) => r.conflict === null)).toBe(true);

    const applied = await applyMultiRename([f1, f2], cfg);
    expect(applied.renamed).toBe(2);

    const reverted = await revertRenamePairs(applied.pairs);
    expect(reverted).toBe(2);

    // Duplicate target collision detection
    const dupPreview = await previewMultiRename([f1, f2], { ...DEFAULT_MULTI_RENAME, nameMask: "same" });
    expect(dupPreview.every((r) => r.conflict === "Duplicate target name")).toBe(true);

    // Case-insensitive duplicate detection on macOS/Windows
    if (process.platform === "darwin" || process.platform === "win32") {
      const a = join(root, "a_one.txt");
      const b = join(root, "A_two.txt");
      writeFileSync(a, "1");
      writeFileSync(b, "2");
      const caseDup = await previewMultiRename([a, b], { ...DEFAULT_MULTI_RENAME, nameMask: "[N1-1]" });
      expect(caseDup.every((r) => r.conflict === "Duplicate target name")).toBe(true);
    }
  });
});

describe("compareDirectories", () => {
  test("marks unique and newer files in left and right directories", async () => {
    const left = join(root, "left");
    const right = join(root, "right");
    mkdirSync(left);
    mkdirSync(right);

    writeFileSync(join(left, "same.txt"), "equal");
    writeFileSync(join(right, "same.txt"), "equal");
    writeFileSync(join(left, "only-left.txt"), "L");
    writeFileSync(join(right, "only-right.txt"), "R");
    writeFileSync(join(left, "diff-size.txt"), "short");
    writeFileSync(join(right, "diff-size.txt"), "much longer content");

    const cmp = await compareDirectories(left, right, false);
    expect(cmp.leftMark.sort()).toEqual([join(left, "diff-size.txt"), join(left, "only-left.txt")].sort());
    expect(cmp.rightMark.sort()).toEqual([join(right, "diff-size.txt"), join(right, "only-right.txt")].sort());
  });
});
