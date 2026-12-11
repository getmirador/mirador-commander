import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { extensionOf, isArchiveFilename } from "./archives.ts";
import { expandPath } from "./fs-ops.ts";
import type { FileEntry, SearchQuery, SearchResponse } from "./model.ts";
import { matchesPattern } from "./pattern.ts";
import { looksBinary } from "./preview.ts";

const IGNORED_DIRS = new Set([".git", "node_modules", ".hg", ".svn", "dist", "build", "target", ".next"]);
const MAX_CONTENT_SCAN_BYTES = 1024 * 1024;
const DEFAULT_MAX_RESULTS = 500;

const activeSearches = new Map<string, AbortController>();

export function cancelSearch(searchId: string): boolean {
  const controller = activeSearches.get(searchId);
  if (!controller) return false;
  controller.abort();
  activeSearches.delete(searchId);
  return true;
}

function compileMatcher(pattern: string, regex: boolean, caseSensitive: boolean): (text: string) => boolean {
  if (!pattern.trim()) return () => true;
  if (regex) {
    const re = new RegExp(pattern, caseSensitive ? "" : "i");
    return (text) => re.test(text);
  }
  return (text) => matchesPattern(text, pattern, caseSensitive);
}

async function findContentMatch(
  fullPath: string,
  size: number,
  contentPattern: string,
  regex: boolean,
  caseSensitive: boolean,
): Promise<{ line: number; text: string } | null> {
  if (size === 0 || size > MAX_CONTENT_SCAN_BYTES) return null;
  let bytes: Uint8Array;
  try {
    const fh = await open(fullPath, "r");
    try {
      const buf = new Uint8Array(size);
      const { bytesRead } = await fh.read(buf, 0, size, 0);
      bytes = buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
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

export async function searchFiles(query: SearchQuery): Promise<SearchResponse> {
  const started = Date.now();
  const root = expandPath(query.rootPath);
  const maxResults = query.maxResults ?? DEFAULT_MAX_RESULTS;
  const nameMatches = compileMatcher(query.namePattern, query.regex, query.caseSensitive);
  const hasContent = query.contentPattern.trim().length > 0;
  if (hasContent && query.regex) new RegExp(query.contentPattern, query.caseSensitive ? "" : "i");

  const controller = new AbortController();
  if (query.searchId) {
    activeSearches.get(query.searchId)?.abort();
    activeSearches.set(query.searchId, controller);
  }

  const entries: FileEntry[] = [];
  let scannedFiles = 0;
  let scannedDirs = 0;
  let truncated = false;
  let cancelled = false;

  try {
    const stack: string[] = [root];
    while (stack.length > 0) {
      if (controller.signal.aborted) {
        cancelled = true;
        break;
      }
      const dir = stack.pop()!;
      scannedDirs++;
      let dirents;
      try {
        dirents = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const dirent of dirents) {
        if (controller.signal.aborted) {
          cancelled = true;
          break;
        }
        const hidden = dirent.name.startsWith(".");
        if (!query.includeHidden && hidden) continue;
        if (dirent.isDirectory() && query.skipIgnoredDirs && IGNORED_DIRS.has(dirent.name)) continue;

        const fullPath = join(dir, dirent.name);
        if (dirent.isSymbolicLink()) continue;

        let st;
        try {
          st = await lstat(fullPath);
        } catch {
          continue;
        }

        const isDir = st.isDirectory();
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
              mtimeMs: st.mtimeMs,
              mode: st.mode,
              hidden,
              readable: true,
            });
          }
        } else {
          scannedFiles++;
          if (!nameMatches(dirent.name)) continue;
          let matchLine: { line: number; text: string } | undefined;
          if (hasContent) {
            const hit = await findContentMatch(fullPath, st.size, query.contentPattern, query.regex, query.caseSensitive);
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
            size: st.size,
            mtimeMs: st.mtimeMs,
            mode: st.mode,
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
      if (truncated || cancelled) break;
    }
  } finally {
    if (query.searchId && activeSearches.get(query.searchId) === controller) {
      activeSearches.delete(query.searchId);
    }
  }

  return {
    entries,
    scannedFiles,
    scannedDirs,
    truncated,
    cancelled,
    durationMs: Date.now() - started,
  };
}
