import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
  moveByCopying,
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

  test("overwriting puts the replaced file in the Trash", async () => {
    const dstDir = join(root, "right");
    for (const [name, transfer] of [["moved.txt", moveEntries], ["copied.txt", copyEntries]] as const) {
      writeFileSync(join(root, "left", name), "new content");
      writeFileSync(join(dstDir, name), "old content");
      expect((await transfer([join(root, "left", name)], dstDir, "overwrite")).done).toBe(1);
      expect(readFileSync(join(dstDir, name), "utf8")).toBe("new content");
      expect(readFileSync(join(trashDir, name), "utf8")).toBe("old content");
    }
  });

  test("a move that fails puts the file it was replacing back", async () => {
    const locked = join(root, "left", "locked");
    mkdirSync(locked);
    writeFileSync(join(locked, "note.txt"), "new content");
    writeFileSync(join(root, "right", "note.txt"), "old content");
    chmodSync(locked, 0o500);
    try {
      await expect(moveEntries([join(locked, "note.txt")], join(root, "right"), "overwrite")).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(readFileSync(join(root, "right", "note.txt"), "utf8")).toBe("old content");
    expect(readFileSync(join(locked, "note.txt"), "utf8")).toBe("new content");
  });

  test("a file stays when it is moved over itself through a symlink to its folder", async () => {
    const left = join(root, "left");
    const alias = join(root, "alias");
    symlinkSync(left, alias);
    writeFileSync(join(left, "precious.txt"), "data");

    expect((await moveEntries([join(left, "precious.txt")], alias, "ask")).conflicts).toEqual([]);
    expect(await moveEntries([join(left, "precious.txt")], alias, "overwrite")).toMatchObject({ done: 0, skipped: 1 });
    expect(readFileSync(join(left, "precious.txt"), "utf8")).toBe("data");

    await copyEntries([join(left, "precious.txt")], alias, "overwrite");
    expect(readFileSync(join(left, "precious (2).txt"), "utf8")).toBe("data");
  });

  test("a folder can't be moved into itself through a symlink", async () => {
    const folder = join(root, "left", "nested");
    mkdirSync(join(folder, "child"), { recursive: true });
    symlinkSync(join(folder, "child"), join(root, "alias"));
    await expect(moveEntries([folder], join(root, "alias"), "overwrite")).rejects.toThrow(/into itself/);
    expect(existsSync(join(folder, "child"))).toBe(true);
  });

  test("a folder can't replace the folder of the same name it is in", async () => {
    const outer = join(root, "left", "photos");
    mkdirSync(join(outer, "photos"), { recursive: true });
    writeFileSync(join(outer, "photos", "a.jpg"), "a");
    await expect(moveEntries([join(outer, "photos")], join(root, "left"), "overwrite")).rejects.toThrow(/folder that "photos" is in/);
    expect(readFileSync(join(outer, "photos", "a.jpg"), "utf8")).toBe("a");
    expect((await moveEntries([join(outer, "photos")], join(root, "left"), "rename")).done).toBe(1);
    expect(readFileSync(join(root, "left", "photos (2)", "a.jpg"), "utf8")).toBe("a");
  });

  test("a folder can't replace the one a source is in, however its name is spelled", async () => {
    const outer = join(root, "left", "Photos");
    mkdirSync(join(outer, "photos"), { recursive: true });
    writeFileSync(join(outer, "photos", "a.jpg"), "a");
    const sameFolder = existsSync(join(root, "left", "photos"));
    const move = moveEntries([join(outer, "photos")], join(root, "left"), "overwrite");
    if (sameFolder) await expect(move).rejects.toThrow(/folder that "photos" is in/);
    else await move;
    expect(readdirSync(join(root, "left")).sort()).toEqual(sameFolder ? ["Photos"] : ["Photos", "photos"]);

    const other = join(root, "other", "album");
    mkdirSync(other, { recursive: true });
    mkdirSync(join(root, "right", "album"));
    writeFileSync(join(root, "right", "album", "kept.txt"), "kept");
    await expect(moveEntries([other, join(root, "right", "album", "kept.txt")], join(root, "right"), "overwrite")).rejects.toThrow(/folder that "kept.txt" is in/);
    expect(readFileSync(join(root, "right", "album", "kept.txt"), "utf8")).toBe("kept");
  });

  test("two sources of the same name are a conflict to ask about, not a silent overwrite", async () => {
    const sources = ["a", "b"].map((folder) => {
      mkdirSync(join(root, folder));
      writeFileSync(join(root, folder, "same.txt"), folder);
      return join(root, folder, "same.txt");
    });
    for (const transfer of [copyEntries, moveEntries]) {
      const { done, conflicts } = await transfer(sources, join(root, "right"), "ask");
      expect([done, conflicts.map(({ source }) => source)]).toEqual([0, [sources[1]!]]);
      expect(readdirSync(join(root, "right"))).toEqual([]);
    }
    await moveEntries(sources, join(root, "right"), "rename");
    expect(readFileSync(join(root, "right", "same.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(root, "right", "same (2).txt"), "utf8")).toBe("b");
  });

  test("copying a folder over a file puts the file in the Trash", async () => {
    mkdirSync(join(root, "left", "item"));
    writeFileSync(join(root, "left", "item", "a.txt"), "a");
    writeFileSync(join(root, "right", "item"), "old");
    const { conflicts } = await copyEntries([join(root, "left", "item")], join(root, "right"), "ask");
    expect(conflicts[0]).toMatchObject({ sourceIsDir: true, targetIsDir: false });
    await copyEntries([join(root, "left", "item")], join(root, "right"), "overwrite");
    expect(readFileSync(join(root, "right", "item", "a.txt"), "utf8")).toBe("a");
    expect(readFileSync(join(trashDir, "item"), "utf8")).toBe("old");
  });

  test("a move to another disk keeps relative symlinks, and keeps the copy when the original can't be removed", async () => {
    const source = join(root, "left", "project");
    mkdirSync(join(source, "bin"), { recursive: true });
    writeFileSync(join(source, "tool.js"), "tool");
    symlinkSync("../tool.js", join(source, "bin", "tool"));
    mkdirSync(join(source, "locked"));
    writeFileSync(join(source, "locked", "x.txt"), "x");
    chmodSync(join(source, "locked"), 0o500);
    const target = join(root, "right", "project");
    try {
      await expect(moveByCopying(source, target)).rejects.toThrow(/is now at .* original couldn't be removed/);
    } finally {
      chmodSync(join(source, "locked"), 0o700);
      chmodSync(join(target, "locked"), 0o700);
    }
    expect(readlinkSync(join(target, "bin", "tool"))).toBe("../tool.js");
    expect(readFileSync(join(target, "bin", "tool"), "utf8")).toBe("tool");
    expect(readFileSync(join(target, "locked", "x.txt"), "utf8")).toBe("x");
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
