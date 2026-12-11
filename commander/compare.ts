import { readDirectory } from "./fs-ops.ts";
import type { CompareDirsResult } from "./model.ts";

/** Classic Total Commander Shift+F2: mark files that are unique to a pane or newer than their counterpart. */
const MTIME_TOLERANCE_MS = 2000;

export async function compareDirectories(leftPath: string, rightPath: string, showHidden: boolean): Promise<CompareDirsResult> {
  const [left, right] = await Promise.all([
    readDirectory(leftPath, showHidden, "name", "asc"),
    readDirectory(rightPath, showHidden, "name", "asc"),
  ]);
  if (left.error) throw new Error(`Left pane: ${left.error}`);
  if (right.error) throw new Error(`Right pane: ${right.error}`);

  const leftFiles = new Map(left.entries.filter((e) => !e.isDir).map((e) => [e.name, e]));
  const rightFiles = new Map(right.entries.filter((e) => !e.isDir).map((e) => [e.name, e]));

  const leftMark: string[] = [];
  const rightMark: string[] = [];

  for (const [name, entry] of leftFiles) {
    const other = rightFiles.get(name);
    if (!other) {
      leftMark.push(entry.path);
    } else if (entry.mtimeMs - other.mtimeMs > MTIME_TOLERANCE_MS) {
      leftMark.push(entry.path);
    } else if (Math.abs(entry.mtimeMs - other.mtimeMs) <= MTIME_TOLERANCE_MS && entry.size !== other.size) {
      leftMark.push(entry.path);
    }
  }

  for (const [name, entry] of rightFiles) {
    const other = leftFiles.get(name);
    if (!other) {
      rightMark.push(entry.path);
    } else if (entry.mtimeMs - other.mtimeMs > MTIME_TOLERANCE_MS) {
      rightMark.push(entry.path);
    } else if (Math.abs(entry.mtimeMs - other.mtimeMs) <= MTIME_TOLERANCE_MS && entry.size !== other.size) {
      rightMark.push(entry.path);
    }
  }

  const total = leftMark.length + rightMark.length;
  const summary =
    total === 0
      ? "Directories match — no unique or newer files found."
      : `Marked ${leftMark.length} left and ${rightMark.length} right unique/newer file(s).`;

  return { leftMark, rightMark, summary };
}
