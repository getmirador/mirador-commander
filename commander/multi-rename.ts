import { existsSync, lstatSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expandPath } from "./fs-ops.ts";
import type { CaseTransform, MultiRenameApplyResult, MultiRenameConfig, MultiRenamePreviewRow } from "./model.ts";

function splitNameAndExt(filename: string, isDir: boolean): { stem: string; ext: string } {
  if (isDir) return { stem: filename, ext: "" };
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return { stem: filename, ext: "" };
  return { stem: filename.slice(0, dot), ext: filename.slice(dot + 1) };
}

function applySlice(value: string, startSpec: string | undefined, endSpec: string | undefined): string {
  if (!startSpec) return value;
  const startIdx = Math.max(0, Number(startSpec) - 1);
  if (!endSpec) return value.slice(startIdx, startIdx + 1);
  const endIdx = Number(endSpec);
  return value.slice(startIdx, endIdx);
}

function expandMask(
  mask: string,
  info: { stem: string; ext: string; parent: string; counter: string; mtime: Date },
): string {
  return mask.replace(/\[([NECPYMD])(?:(\d+)(?:-(\d+))?)?\]/gi, (_match, tokenRaw: string, s?: string, e?: string) => {
    const token = tokenRaw.toUpperCase();
    switch (token) {
      case "N":
        return applySlice(info.stem, s, e);
      case "E":
        return applySlice(info.ext, s, e);
      case "P":
        return applySlice(info.parent, s, e);
      case "C":
        return info.counter;
      case "Y":
        return String(info.mtime.getFullYear());
      case "M":
        return String(info.mtime.getMonth() + 1).padStart(2, "0");
      case "D":
        return String(info.mtime.getDate()).padStart(2, "0");
      default:
        return _match;
    }
  });
}

function applySearchReplace(value: string, config: MultiRenameConfig): string {
  if (!config.search) return value;
  if (config.regex) {
    const flags = config.caseSensitive ? "g" : "gi";
    return value.replace(new RegExp(config.search, flags), config.replace);
  }
  const escaped = config.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const flags = config.caseSensitive ? "g" : "gi";
  return value.replace(new RegExp(escaped, flags), () => config.replace);
}

function applyCaseTransform(value: string, mode: CaseTransform): string {
  switch (mode) {
    case "none":
      return value;
    case "lower":
      return value.toLowerCase();
    case "upper":
      return value.toUpperCase();
    case "title":
      return value.replace(/\b\w/g, (ch) => ch.toUpperCase());
    case "first":
      return value ? value[0]!.toUpperCase() + value.slice(1).toLowerCase() : value;
  }
}

export function previewMultiRename(rawPaths: string[], config: MultiRenameConfig): MultiRenamePreviewRow[] {
  // Validate regex upfront so invalid syntax surfaces cleanly.
  if (config.regex && config.search) new RegExp(config.search, config.caseSensitive ? "g" : "gi");

  const resolved = rawPaths.map((p) => expandPath(p));
  const sourceSet = new Set(resolved);

  const rows: MultiRenamePreviewRow[] = resolved.map((fullPath, index) => {
    const dir = dirname(fullPath);
    const oldName = basename(fullPath);
    let isDir = false;
    let mtime = new Date();
    try {
      const st = lstatSync(fullPath);
      isDir = st.isDirectory();
      mtime = new Date(st.mtimeMs);
    } catch {
      // Fallback for dry-run previews.
    }

    const { stem, ext } = splitNameAndExt(oldName, isDir);
    const counterNum = config.counterStart + index * config.counterStep;
    const counter = String(Math.max(0, counterNum)).padStart(Math.max(1, config.counterDigits), "0");
    const parent = basename(dir);

    const newStem = expandMask(config.nameMask, { stem, ext, parent, counter, mtime });
    const newExt = isDir ? "" : expandMask(config.extMask, { stem, ext, parent, counter, mtime });
    const combined = newExt ? `${newStem}.${newExt}` : newStem;
    const replaced = applySearchReplace(combined, config);
    const newName = applyCaseTransform(replaced, config.caseTransform).trim();
    const newPath = join(dir, newName);

    let conflict: string | null = null;
    if (!newName || newName.includes("/") || newName.includes("\\") || newName === "." || newName === "..") {
      conflict = "Invalid filename";
    }

    return {
      path: fullPath,
      dir,
      oldName,
      newName,
      newPath,
      changed: newName !== oldName,
      conflict,
    };
  });

  // Check duplicate target paths within this batch and collisions with existing untouched files.
  const targetCounts = new Map<string, number>();
  for (const row of rows) {
    targetCounts.set(row.newPath, (targetCounts.get(row.newPath) ?? 0) + 1);
  }

  for (const row of rows) {
    if (row.conflict) continue;
    if ((targetCounts.get(row.newPath) ?? 0) > 1) {
      row.conflict = "Duplicate target name";
    } else if (row.changed && existsSync(row.newPath) && !sourceSet.has(row.newPath)) {
      row.conflict = "Target already exists";
    }
  }

  return rows;
}

/**
 * Executes a multi-rename safely using a two-phase rename via temporary names so swaps (a -> b, b -> a)
 * and case-only renames on case-insensitive filesystems (macOS APFS) work reliably.
 */
export function applyMultiRename(rawPaths: string[], config: MultiRenameConfig): MultiRenameApplyResult {
  const rows = previewMultiRename(rawPaths, config);
  const bad = rows.find((row) => row.conflict !== null);
  if (bad) throw new Error(`Cannot rename "${bad.oldName}" -> "${bad.newName}": ${bad.conflict}`);

  const changed = rows.filter((row) => row.changed);
  if (changed.length === 0) return { renamed: 0, pairs: [] };

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const staged: { row: MultiRenamePreviewRow; tempPath: string }[] = [];

  try {
    for (let i = 0; i < changed.length; i++) {
      const row = changed[i]!;
      const tempPath = join(row.dir, `.commander-mr-${stamp}-${i}`);
      renameSync(row.path, tempPath);
      staged.push({ row, tempPath });
    }
    for (const { row, tempPath } of staged) {
      renameSync(tempPath, row.newPath);
    }
  } catch (error) {
    // Best-effort rollback of already-staged entries.
    for (const { row, tempPath } of staged) {
      if (existsSync(tempPath) && !existsSync(row.path)) {
        try {
          renameSync(tempPath, row.path);
        } catch {
          // Ignore rollback errors.
        }
      }
    }
    throw error;
  }

  return {
    renamed: changed.length,
    pairs: changed.map((row) => ({ from: row.path, to: row.newPath })),
  };
}

/** Reverts a previous multi-rename batch (using the same cycle-safe two-phase rename). */
export function revertRenamePairs(pairs: { from: string; to: string }[]): number {
  const existing = pairs.filter((pair) => existsSync(pair.to));
  if (existing.length === 0) return 0;
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const staged = existing.map((pair, idx) => {
    const tempPath = join(dirname(pair.to), `.commander-undo-${stamp}-${idx}`);
    renameSync(pair.to, tempPath);
    return { pair, tempPath };
  });
  for (const { pair, tempPath } of staged) {
    renameSync(tempPath, pair.from);
  }
  return staged.length;
}
