import { closeSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";
import { extensionOf, isArchiveFilename } from "./archives.ts";
import { expandPath } from "./fs-ops.ts";
import type { FileEntry, SearchQuery, SearchResponse } from "./model.ts";
import { matchesPattern } from "./pattern.ts";
import { looksBinary } from "./preview.ts";

const IGNORED_DIRS = new Set([".git", "node_modules", ".hg", ".svn", "dist", "build", "target", ".next"]);
const MAX_CONTENT_SCAN_BYTES = 1024 * 1024;
const DEFAULT_MAX_RESULTS = 500;

function compileMatcher(pattern: string, regex: boolean, caseSensitive: boolean): (text: string) => boolean {
  if (!pattern.trim()) return () => true;
  if (regex) {
    const re = new RegExp(pattern, caseSensitive ? "" : "i");
    return (text) => re.test(text);
  }
  return (text) => matchesPattern(text, pattern, caseSensitive);
}

function findContentMatch(
  fullPath: string,
  size: number,
  contentPattern: string,
  regex: boolean,
  caseSensitive: boolean,
): { line: number; text: string } | null {
  if (size === 0 || size > MAX_CONTENT_SCAN_BYTES) return null;
  let bytes: Uint8Array;
  try {
    const fd = openSync(fullPath, "r");
    try {
      const buf = new Uint8Array(size);
      const n = readSync(fd, buf, 0, size, 0);
      bytes = buf.subarray(0, n);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  if (looksBinary(bytes)) return null;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  const lines = text.split(/\r?\n/);

  if (regex) {
    const re = new RegExp(contentPattern, caseSensitive ? "" : "i");
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i]!)) return { line: i + 1, text: lines[i]!.trim().slice(0, 180) };
    }
    return null;
  }

  const needle = caseSensitive ? contentPattern : contentPattern.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    const hay = caseSensitive ? lines[i]! : lines[i]!.toLowerCase();
    if (hay.includes(needle)) return { line: i + 1, text: lines[i]!.trim().slice(0, 180) };
  }
  return null;
}

export function searchFiles(query: SearchQuery): SearchResponse {
  const started = Date.now();
  const root = expandPath(query.rootPath);
  const maxResults = query.maxResults ?? DEFAULT_MAX_RESULTS;
  const nameMatches = compileMatcher(query.namePattern, query.regex, query.caseSensitive);
  const hasContent = query.contentPattern.trim().length > 0;
  // Validate content regex upfront so bad regexes fail immediately with a clear message.
  if (hasContent && query.regex) new RegExp(query.contentPattern, query.caseSensitive ? "" : "i");

  const entries: FileEntry[] = [];
  let scannedFiles = 0;
  let scannedDirs = 0;
  let truncated = false;

  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    scannedDirs++;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      const hidden = dirent.name.startsWith(".");
      if (!query.includeHidden && hidden) continue;
      if (dirent.isDirectory() && query.skipIgnoredDirs && IGNORED_DIRS.has(dirent.name)) continue;

      const fullPath = join(dir, dirent.name);
      const isSymlink = dirent.isSymbolicLink();
      if (isSymlink) continue;

      let stat;
      try {
        stat = lstatSync(fullPath);
      } catch {
        continue;
      }

      const isDir = stat.isDirectory();
      if (isDir) {
        stack.push(fullPath);
        if (!hasContent && nameMatches(dirent.name)) {
          entries.push({
            name: dirent.name,
            ext: "",
            path: fullPath,
            dir,
            isDir: true,
            isSymlink: false,
            isArchive: false,
            size: 0,
            mtimeMs: stat.mtimeMs,
            mode: stat.mode,
            hidden,
            readable: true,
          });
        }
      } else {
        scannedFiles++;
        if (!nameMatches(dirent.name)) continue;
        let matchLine: { line: number; text: string } | undefined;
        if (hasContent) {
          const hit = findContentMatch(fullPath, stat.size, query.contentPattern, query.regex, query.caseSensitive);
          if (!hit) continue;
          matchLine = hit;
        }
        entries.push({
          name: dirent.name,
          ext: extensionOf(dirent.name, false),
          path: fullPath,
          dir,
          isDir: false,
          isSymlink: false,
          isArchive: isArchiveFilename(dirent.name),
          size: stat.size,
          mtimeMs: stat.mtimeMs,
          mode: stat.mode,
          hidden,
          readable: true,
          matchLine,
        });
      }

      if (entries.length >= maxResults) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  return {
    entries,
    scannedFiles,
    scannedDirs,
    truncated,
    durationMs: Date.now() - started,
  };
}
