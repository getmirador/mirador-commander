import { describe, expect, test } from "bun:test";
import type { FileEntry } from "../commander/model.ts";
import { findQuickSearchMatches, resolveQuickSearch } from "../commander/quick-search.ts";

function entry(name: string): FileEntry {
  return {
    name,
    ext: "",
    path: `/prj/${name}`,
    isDir: true,
    isSymlink: false,
    isArchive: false,
    size: 0,
    mtimeMs: 0,
    mode: 0o755,
    hidden: false,
    readable: true,
  };
}

const entries = [
  entry("abevjava"),
  entry("claude-agent-acp"),
  entry("claude-notifier"),
  entry("mirador-commander"),
  entry("mirador-todo"),
  entry("visualized-claude-sessions"),
];

describe("quick-search", () => {
  test("prefers prefix matches over substring matches", () => {
    expect(findQuickSearchMatches(entries, "cla")).toEqual([1, 2]);
    expect(findQuickSearchMatches(entries, "MIR")).toEqual([3, 4]);
  });

  test("falls back to substring matches when no prefix matches", () => {
    expect(findQuickSearchMatches(entries, "todo")).toEqual([4]);
    expect(findQuickSearchMatches(entries, "sessions")).toEqual([5]);
  });

  test("cycles forward and backward with wrap-around", () => {
    const first = resolveQuickSearch(entries, "mir", 0, 0);
    expect(first?.entryIndex).toBe(3);
    expect(first?.matchOrdinal).toBe(0);

    const next = resolveQuickSearch(entries, "mir", 3, 1);
    expect(next?.entryIndex).toBe(4);
    expect(next?.matchOrdinal).toBe(1);

    const wrapped = resolveQuickSearch(entries, "mir", 4, 1);
    expect(wrapped?.entryIndex).toBe(3);
    expect(wrapped?.matchOrdinal).toBe(0);

    const prev = resolveQuickSearch(entries, "mir", 3, -1);
    expect(prev?.entryIndex).toBe(4);
    expect(prev?.matchOrdinal).toBe(1);
  });

  test("returns null when nothing matches", () => {
    expect(resolveQuickSearch(entries, "zzz", 0, 0)).toBeNull();
  });
});
