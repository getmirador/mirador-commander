import { describe, expect, test } from "bun:test";
import type { FileEntry } from "../commander/model.ts";
import { sortEntries } from "../commander/sort.ts";

function makeEntry(name: string, isDir: boolean, size: number): FileEntry {
  return {
    name,
    ext: isDir ? "" : (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""),
    path: `/tmp/${name}`,
    isDir,
    isSymlink: false,
    isArchive: false,
    size,
    mtimeMs: 1_700_000_000_000,
    mode: isDir ? 0o755 : 0o644,
    hidden: false,
    readable: true,
  };
}

describe("sortEntries", () => {
  test("sorts directories by calculated dirSizes asc/desc while keeping folders before files", () => {
    const entries = [
      makeEntry("alpha", true, 64),
      makeEntry("beta", true, 128),
      makeEntry("gamma", true, 96),
      makeEntry("small.txt", false, 10),
      makeEntry("big.txt", false, 500),
    ];
    const dirSizes = {
      "/tmp/alpha": { size: 300, files: 3, folders: 0 },
      "/tmp/beta": { size: 50, files: 1, folders: 0 },
      "/tmp/gamma": { size: 1200, files: 10, folders: 2 },
    };

    const asc = sortEntries(entries, "size", "asc", dirSizes);
    expect(asc.map((e) => e.name)).toEqual(["beta", "alpha", "gamma", "small.txt", "big.txt"]);

    const desc = sortEntries(entries, "size", "desc", dirSizes);
    expect(desc.map((e) => e.name)).toEqual(["gamma", "alpha", "beta", "big.txt", "small.txt"]);
  });

  test("places measured directories ahead of unmeasured directories and falls back to name order", () => {
    const entries = [
      makeEntry("zeta", true, 4096),
      makeEntry("alpha", true, 64),
      makeEntry("mid", true, 128),
    ];

    const unmeasured = sortEntries(entries, "size", "desc");
    expect(unmeasured.map((e) => e.name)).toEqual(["alpha", "mid", "zeta"]);

    const partial = sortEntries(entries, "size", "desc", { "/tmp/mid": 42 });
    expect(partial.map((e) => e.name)).toEqual(["mid", "alpha", "zeta"]);

    const partialAsc = sortEntries(entries, "size", "asc", { "/tmp/zeta": 0 });
    expect(partialAsc.map((e) => e.name)).toEqual(["zeta", "alpha", "mid"]);
  });
});
