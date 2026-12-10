import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  calculateDirSize,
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
  test("lists directories first, sorts by field, and filters dotfiles", () => {
    const left = join(root, "left");
    mkdirSync(join(left, "zeta-dir"));
    writeFileSync(join(left, "b.txt"), "bb");
    writeFileSync(join(left, "a.js"), "aaaa");
    writeFileSync(join(left, ".secret"), "hidden");

    const visible = readDirectory(left, false, "name", "asc");
    expect(visible.entries.map((e) => e.name)).toEqual(["zeta-dir", "a.js", "b.txt"]);

    const withHidden = readDirectory(left, true, "size", "desc");
    expect(withHidden.entries[0]!.name).toBe("zeta-dir");
    expect(withHidden.entries.slice(1).map((e) => e.name)).toEqual([".secret", "a.js", "b.txt"]);
  });

  test("copy handles conflicts with ask / overwrite / skip / rename", () => {
    const src = join(root, "left", "note.txt");
    const dstDir = join(root, "right");
    writeFileSync(src, "new content");
    writeFileSync(join(dstDir, "note.txt"), "old content");

    const askRes = copyEntries([src], dstDir, "ask");
    expect(askRes.conflicts).toHaveLength(1);
    expect(askRes.done).toBe(0);

    const skipRes = copyEntries([src], dstDir, "skip");
    expect(skipRes.skipped).toBe(1);
    expect(readFileSync(join(dstDir, "note.txt"), "utf8")).toBe("old content");

    const renameRes = copyEntries([src], dstDir, "rename");
    expect(renameRes.done).toBe(1);
    expect(existsSync(join(dstDir, "note (2).txt"))).toBe(true);

    const overwriteRes = copyEntries([src], dstDir, "overwrite");
    expect(overwriteRes.done).toBe(1);
    expect(readFileSync(join(dstDir, "note.txt"), "utf8")).toBe("new content");
  });

  test("refuses to copy or move a directory into itself", () => {
    const folder = join(root, "left", "nested");
    mkdirSync(join(folder, "child"), { recursive: true });
    expect(() => copyEntries([folder], join(folder, "child"), "overwrite")).toThrow(/into itself/);
    expect(() => moveEntries([folder], folder, "overwrite")).toThrow(/into itself/);
  });

  test("move, rename, mkdir, mkfile, delete to Trash + Undo, and permanent delete", () => {
    const left = join(root, "left");
    const right = join(root, "right");

    const madeDir = makeDirectory(left, "deep/sub");
    expect(existsSync(madeDir)).toBe(true);

    const madeFile = createFile(left, "hello.txt");
    writeFileSync(madeFile, "hi there");

    const renamed = renameEntry(madeFile, "greeting.txt");
    expect(existsSync(renamed.to)).toBe(true);

    const moved = moveEntries([renamed.to], right, "ask");
    expect(moved.done).toBe(1);
    const movedPath = join(right, "greeting.txt");
    expect(existsSync(movedPath)).toBe(true);

    const trashed = deleteEntries([movedPath], false);
    expect(trashed.deleted).toBe(1);
    expect(trashed.trashed).toHaveLength(1);
    expect(existsSync(movedPath)).toBe(false);

    const restored = restoreTrashed(trashed.trashed);
    expect(restored).toBe(1);
    expect(existsSync(movedPath)).toBe(true);

    const perm = deleteEntries([movedPath], true);
    expect(perm.permanent).toBe(true);
    expect(existsSync(movedPath)).toBe(false);
  });

  test("properties, recursive dir size, and chmod", () => {
    const folder = join(root, "left", "box");
    mkdirSync(join(folder, "inner"), { recursive: true });
    const f1 = join(folder, "a.txt");
    const f2 = join(folder, "inner", "b.txt");
    writeFileSync(f1, "12345");
    writeFileSync(f2, "67890");

    const totals = calculateDirSize(folder);
    expect(totals).toEqual({ size: 10, files: 2, folders: 1 });

    chmodEntry(f1, 0o755);
    const props = getEntryProperties(f1, false);
    expect(props.octalMode).toBe("755");
    expect(props.modeString).toBe("-rwxr-xr-x");
  });
});
