import type { PaneId } from "../commander/model.ts";

export interface NativeDragRecord {
  paneId: PaneId;
  paths: string[];
  hasDirectory: boolean;
}

export interface FileDragBridge {
  startFileDrag?(paths: readonly string[]): void;
}

/** Basename that handles both POSIX (`/`) and Windows (`\`) path separators. */
export function localBasenameOf(fullPath: string): string {
  const trimmed = fullPath.replace(/[\\/]+$/, "");
  if (!trimmed) return fullPath;
  const sep = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return sep === -1 ? trimmed : trimmed.slice(sep + 1);
}

/** Whether `paths` can start a native OS file drag (available in Mirador's desktop app for real local files/folders, never virtual archive entries). */
export function canUseNativeFileDrag(paths: readonly string[], bridge: FileDragBridge | undefined): boolean {
  if (typeof bridge?.startFileDrag !== "function" || paths.length === 0) return false;
  return paths.every((path) => path.length > 0 && !path.includes("::"));
}

/** Matches an incoming native OS `drop` back to an in-flight drag Commander itself started, without confusing unrelated drops from Finder/Explorer. */
export function matchesNativeDragDrop(
  dataTransfer: Pick<DataTransfer, "types" | "files">,
  record: NativeDragRecord | null,
): boolean {
  if (!record || record.paths.length === 0) return false;
  const types = Array.from(dataTransfer.types ?? []);
  if (!types.includes("Files")) return false;
  const files = Array.from(dataTransfer.files ?? []);
  if (files.length === 0) return record.hasDirectory;
  if (files.length !== record.paths.length) return false;
  const droppedNames = files.map((file) => file.name).sort();
  const expectedNames = record.paths.map((path) => localBasenameOf(path)).sort();
  return droppedNames.every((name, index) => name === expectedNames[index]);
}
