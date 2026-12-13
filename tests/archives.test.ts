import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hasUnsafeArchivePath,
  isWithinDir,
  listArchiveDirectory,
  packArchive,
  readArchiveFileBytes,
  unpackArchive,
} from "../commander/archives.ts";
import { calculateDirSize, copyEntries } from "../commander/fs-ops.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-archive-test-"));
  mkdirSync(join(root, "src", "nested"), { recursive: true });
  writeFileSync(join(root, "src", "hello world.txt"), "hello archive");
  writeFileSync(join(root, "src", "nested", "deep.txt"), "deep value");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("archives", () => {
  for (const format of ["zip", "tar.gz"] as const) {
    test(`packs, browses, previews, extracts subtree, and unpacks ${format}`, async () => {
      const archivePath = join(root, `bundle.${format}`);
      const packed = await packArchive([join(root, "src", "hello world.txt"), join(root, "src", "nested")], archivePath, format);
      expect(packed.count).toBe(2);
      expect(existsSync(archivePath)).toBe(true);

      const top = await listArchiveDirectory(archivePath, "", true, "name", "asc");
      expect(top.error).toBeUndefined();
      expect(top.entries.map((e) => e.name)).toEqual(["nested", "hello world.txt"]);

      const sub = await listArchiveDirectory(archivePath, "nested", true, "name", "asc");
      expect(sub.entries.map((e) => e.name)).toEqual(["deep.txt"]);

      const nestedSize = await calculateDirSize(`${archivePath}::nested`);
      expect(nestedSize).toEqual({ size: "deep value".length, files: 1, folders: 0 });
      const rootSize = await calculateDirSize(`${archivePath}::`);
      expect(rootSize).toEqual({ size: "hello archive".length + "deep value".length, files: 2, folders: 1 });

      const bytes = await readArchiveFileBytes(archivePath, "nested/deep.txt");
      expect(new TextDecoder().decode(bytes)).toBe("deep value");

      // F5 copy out of archive extracts clean basename into target dir directly
      const extractOneDir = join(root, `one-${format}`);
      const copied = await copyEntries([`${archivePath}::nested/deep.txt`], extractOneDir, "overwrite");
      expect(copied.done).toBe(1);
      expect(readFileSync(join(extractOneDir, "deep.txt"), "utf8")).toBe("deep value");

      // Alt+F9 unpack full archive
      const unpackDir = join(root, `all-${format}`);
      const unpacked = await unpackArchive(archivePath, unpackDir);
      expect(unpacked.extractedCount).toBeGreaterThanOrEqual(2);
      expect(readFileSync(join(unpackDir, "hello world.txt"), "utf8")).toBe("hello archive");
      expect(readFileSync(join(unpackDir, "nested", "deep.txt"), "utf8")).toBe("deep value");
    });

    test(`handles filenames with "..", leading "-", and brackets safely in ${format}`, async () => {
      const trickyDir = join(root, `tricky-${format}`);
      mkdirSync(trickyDir, { recursive: true });
      const fDots = join(trickyDir, "v1..v2.patch");
      const fDash = join(trickyDir, "-dash.txt");
      const fBracket = join(trickyDir, "item[1].txt");
      writeFileSync(fDots, "patch body");
      writeFileSync(fDash, "dash body");
      writeFileSync(fBracket, "bracket body");

      const archivePath = join(root, `tricky.${format}`);
      await packArchive([fDots, fDash, fBracket], archivePath, format);

      const listing = await listArchiveDirectory(archivePath, "", true, "name", "asc");
      expect(listing.entries.map((e) => e.name).sort()).toEqual(["-dash.txt", "item[1].txt", "v1..v2.patch"]);

      expect(new TextDecoder().decode(await readArchiveFileBytes(archivePath, "v1..v2.patch"))).toBe("patch body");
      expect(new TextDecoder().decode(await readArchiveFileBytes(archivePath, "-dash.txt"))).toBe("dash body");
      expect(new TextDecoder().decode(await readArchiveFileBytes(archivePath, "item[1].txt"))).toBe("bracket body");
    });
  }

  test("rejects path traversal helpers and escaping symlinks during unpack", async () => {
    expect(hasUnsafeArchivePath("../escape.txt")).toBe(true);
    expect(hasUnsafeArchivePath("a/../../escape.txt")).toBe(true);
    expect(hasUnsafeArchivePath("/etc/passwd")).toBe(true);
    expect(hasUnsafeArchivePath("v1..v2.patch")).toBe(false);
    expect(hasUnsafeArchivePath("nested/foo..bar.txt")).toBe(false);

    expect(isWithinDir("/tmp/out", "/tmp/out/file.txt")).toBe(true);
    expect(isWithinDir("/tmp/out", "/tmp/out-evil/file.txt")).toBe(false);

    // Build a tar archive containing a symlink pointing outside the destination.
    const evilSrc = join(root, "evil-src");
    mkdirSync(evilSrc, { recursive: true });
    symlinkSync("/etc/passwd", join(evilSrc, "escape-link"));
    const evilTar = join(root, "evil.tar.gz");
    execFileSync("tar", ["-czf", evilTar, "-C", evilSrc, "escape-link"]);

    const dest = join(root, "evil-dest");
    await expect(unpackArchive(evilTar, dest)).rejects.toThrow(/symlink escaping destination/i);
    expect(existsSync(join(dest, "escape-link"))).toBe(false);
  });
});
