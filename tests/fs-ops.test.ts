import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  calculateDirSize,
  cancelDirSize,
  chmodEntry,
  copyEntries,
  createFile,
  deleteEntries,
  getEntryProperties,
  makeDirectory,
  moveEntries,
  readDirectory,
  renameEntry,
  restoreTrashed,
} from "../commander/fs-ops.ts";

let root: string;
let trashDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-fs-test-"));
  trashDir = join(root, ".test-trash");
  process.env.COMMANDER_TRASH_DIR = trashDir;
  mkdirSync(join(root, "left"), { recursive: true });
  mkdirSync(join(root, "right"), { recursive: true });
});

afterEach(() => {
  delete process.env.COMMANDER_TRASH_DIR;
  rmSync(root, { recursive: true, force: true });
});

describe("fs-ops", () => {
  test("lists directories first, sorts by field, and filters dotfiles", async () => {
    const left = join(root, "left");
    mkdirSync(join(left, "zeta-dir"));
    writeFileSync(join(left, "b.txt"), "bb");
    writeFileSync(join(left, "a.js"), "aaaa");
    writeFileSync(join(left, ".secret"), "hidden");

    const visible = await readDirectory(left, false, "name", "asc");
    expect(visible.entries.map((e) => e.name)).toEqual(["zeta-dir", "a.js", "b.txt"]);

    const withHidden = await readDirectory(left, true, "size", "desc");
    expect(withHidden.entries[0]!.name).toBe("zeta-dir");
    expect(withHidden.entries.slice(1).map((e) => e.name)).toEqual([".secret", "a.js", "b.txt"]);
  });

  test("copy handles conflicts with ask / overwrite / skip / rename", async () => {
    const src = join(root, "left", "note.txt");
    const dstDir = join(root, "right");
    writeFileSync(src, "new content");
    writeFileSync(join(dstDir, "note.txt"), "old content");

    const askRes = await copyEntries([src], dstDir, "ask");
    expect(askRes.conflicts).toHaveLength(1);
    expect(askRes.done).toBe(0);

    const skipRes = await copyEntries([src], dstDir, "skip");
    expect(skipRes.skipped).toBe(1);
    expect(readFileSync(join(dstDir, "note.txt"), "utf8")).toBe("old content");

    const renameRes = await copyEntries([src], dstDir, "rename");
    expect(renameRes.done).toBe(1);
    expect(existsSync(join(dstDir, "note (2).txt"))).toBe(true);

    const overwriteRes = await copyEntries([src], dstDir, "overwrite");
    expect(overwriteRes.done).toBe(1);
    expect(readFileSync(join(dstDir, "note.txt"), "utf8")).toBe("new content");
  });

  test("refuses to copy or move a directory into itself", async () => {
    const folder = join(root, "left", "nested");
    mkdirSync(join(folder, "child"), { recursive: true });
    await expect(copyEntries([folder], join(folder, "child"), "overwrite")).rejects.toThrow(/into itself/);
    await expect(moveEntries([folder], folder, "overwrite")).rejects.toThrow(/into itself/);
  });

  test("move, rename (including case-only rename), mkdir, mkfile, delete to Trash + Undo, and permanent delete", async () => {
    const left = join(root, "left");
    const right = join(root, "right");

    const madeDir = await makeDirectory(left, "deep/sub");
    expect(existsSync(madeDir)).toBe(true);

    const madeFile = await createFile(left, "hello.txt");
    writeFileSync(madeFile, "hi there");

    // Case-only rename must succeed even on case-insensitive APFS.
    const caseRenamed = await renameEntry(madeFile, "Hello.txt");
    expect(readdirSync(left)).toContain("Hello.txt");

    const renamed = await renameEntry(caseRenamed.to, "greeting.txt");
    expect(existsSync(renamed.to)).toBe(true);

    const moved = await moveEntries([renamed.to], right, "ask");
    expect(moved.done).toBe(1);
    const movedPath = join(right, "greeting.txt");
    expect(existsSync(movedPath)).toBe(true);

    const trashed = await deleteEntries([movedPath], false);
    expect(trashed.deleted).toBe(1);
    expect(trashed.trashed).toHaveLength(1);
    expect(existsSync(movedPath)).toBe(false);

    const restored = await restoreTrashed(trashed.trashed);
    expect(restored).toBe(1);
    expect(existsSync(movedPath)).toBe(true);

    const perm = await deleteEntries([movedPath], true);
    expect(perm.permanent).toBe(true);
    expect(existsSync(movedPath)).toBe(false);
  });

  test("properties, recursive dir size, and chmod", async () => {
    const folder = join(root, "left", "box");
    mkdirSync(join(folder, "inner"), { recursive: true });
    const f1 = join(folder, "a.txt");
    const f2 = join(folder, "inner", "b.txt");
    writeFileSync(f1, "12345");
    writeFileSync(f2, "67890");

    const totals = await calculateDirSize(folder);
    expect(totals).toEqual({ size: 10, files: 2, folders: 1 });

    await chmodEntry(f1, 0o755);
    const props = await getEntryProperties(f1, false);
    expect(props.octalMode).toBe("755");
    expect(props.modeString).toBe("-rwxr-xr-x");
  });

  test("calculateDirSize deduplicates hardlinks, ignores symlink loops, and supports cancellation", async () => {
    const folder = join(root, "left", "links");
    mkdirSync(join(folder, "sub"), { recursive: true });
    const orig = join(folder, "orig.bin");
    writeFileSync(orig, "0123456789");
    linkSync(orig, join(folder, "hardlink.bin"));
    // Nested symlink pointing back to parent directory must not loop infinitely.
    symlinkSync(folder, join(folder, "sub", "loop"));

    const totals = await calculateDirSize(folder);
    expect(totals.size).toBeGreaterThanOrEqual(10);
    // Hardlinked file is counted only once (plus the small symlink itself, which is not descended into).
    expect(totals.files).toBe(2);
    expect(totals.folders).toBe(1);

    // Pre-cancelled calcId aborts immediately without scanning.
    const calcId = `cancel-test-${Date.now()}`;
    expect(cancelDirSize(calcId)).toBe(false);
    const aborted = await calculateDirSize(folder, calcId);
    expect(aborted.cancelled).toBe(true);
    expect(aborted.size).toBe(0);
  });
});
