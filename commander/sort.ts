import type { DirSizeResult, FileEntry, SortDir, SortField } from "./model.ts";

export type DirSizeMap = Record<string, number | Pick<DirSizeResult, "size">>;

function compareNames(a: FileEntry, b: FileEntry): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function measuredDirSize(entry: FileEntry, dirSizes?: DirSizeMap): number | undefined {
  const value = dirSizes?.[entry.path];
  if (value === undefined) return undefined;
  return typeof value === "number" ? value : value.size;
}

export function sortEntries(
  entries: FileEntry[],
  sortField: SortField,
  sortDir: SortDir,
  dirSizes?: DirSizeMap,
): FileEntry[] {
  const dirFactor = sortDir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    switch (sortField) {
      case "name":
        cmp = compareNames(a, b);
        break;
      case "ext":
        cmp = a.ext.localeCompare(b.ext, undefined, { sensitivity: "base" }) || compareNames(a, b);
        break;
      case "size": {
        if (a.isDir && b.isDir) {
          const sizeA = measuredDirSize(a, dirSizes);
          const sizeB = measuredDirSize(b, dirSizes);
          if (sizeA !== undefined && sizeB !== undefined) {
            return (sizeA - sizeB || compareNames(a, b)) * dirFactor;
          }
          if (sizeA !== undefined) return -1;
          if (sizeB !== undefined) return 1;
          return compareNames(a, b);
        }
        cmp = a.size - b.size || compareNames(a, b);
        break;
      }
      case "mtime":
        cmp = a.mtimeMs - b.mtimeMs || compareNames(a, b);
        break;
    }
    return cmp * dirFactor;
  });
}
