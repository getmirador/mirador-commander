import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listArchiveDirectory, packArchive, readArchiveFileBytes, unpackArchive } from "../commander/archives.ts";
import { copyEntries } from "../commander/fs-ops.ts";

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
    test(`packs, browses, previews, extracts subtree, and unpacks ${format}`, () => {
      const archivePath = join(root, `bundle.${format}`);
      const packed = packArchive([join(root, "src", "hello world.txt"), join(root, "src", "nested")], archivePath, format);
      expect(packed.count).toBe(2);
      expect(existsSync(archivePath)).toBe(true);

      const top = listArchiveDirectory(archivePath, "", true, "name", "asc");
      expect(top.error).toBeUndefined();
      expect(top.entries.map((e) => e.name)).toEqual(["nested", "hello world.txt"]);

      const sub = listArchiveDirectory(archivePath, "nested", true, "name", "asc");
      expect(sub.entries.map((e) => e.name)).toEqual(["deep.txt"]);

      const bytes = readArchiveFileBytes(archivePath, "nested/deep.txt");
      expect(new TextDecoder().decode(bytes)).toBe("deep value");

      // F5 copy out of archive extracts clean basename into target dir
      const extractOneDir = join(root, `one-${format}`);
      const copied = copyEntries([`${archivePath}::nested/deep.txt`], extractOneDir, "overwrite");
      expect(copied.done).toBe(1);
      expect(readFileSync(join(extractOneDir, "deep.txt"), "utf8")).toBe("deep value");

      // Alt+F9 unpack full archive
      const unpackDir = join(root, `all-${format}`);
      const unpacked = unpackArchive(archivePath, unpackDir);
      expect(unpacked.extractedCount).toBeGreaterThanOrEqual(2);
      expect(readFileSync(join(unpackDir, "hello world.txt"), "utf8")).toBe("hello archive");
      expect(readFileSync(join(unpackDir, "nested", "deep.txt"), "utf8")).toBe("deep value");
    });
  }
});
