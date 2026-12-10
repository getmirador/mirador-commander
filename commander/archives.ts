import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { ArchiveFormat, ArchiveLocation, DirectoryListing, FileEntry, SortDir, SortField } from "./model.ts";

const ARCHIVE_SUFFIXES = [".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".tar", ".zip"] as const;
export const ARCHIVE_SEP = "::";

export function isArchiveFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return ARCHIVE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export function isZipArchive(archivePath: string): boolean {
  return archivePath.toLowerCase().endsWith(".zip");
}

export function parseArchivePath(fullPath: string): ArchiveLocation | null {
  const sepIndex = fullPath.indexOf(ARCHIVE_SEP);
  if (sepIndex === -1) return null;
  const archivePath = fullPath.slice(0, sepIndex);
  const innerRaw = fullPath.slice(sepIndex + ARCHIVE_SEP.length);
  const innerPath = normalizeInnerPath(innerRaw);
  return { archivePath, innerPath };
}

export function formatArchivePath(archivePath: string, innerPath: string): string {
  const normalized = normalizeInnerPath(innerPath);
  return `${archivePath}${ARCHIVE_SEP}${normalized}`;
}

export function normalizeInnerPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg !== "" && seg !== ".")
    .join("/");
}

export interface ArchiveItem {
  /** Normalized POSIX path without leading or trailing slash. */
  innerPath: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
  mode: number;
}

interface CachedArchiveToc {
  key: string;
  items: ArchiveItem[];
}

const tocCache = new Map<string, CachedArchiveToc>();

function parseZipTimestamp(stamp: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})\.(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  if (!match) return 0;
  const [, y, mo, d, h, mi, s] = match;
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime();
}

function parseModeBits(perm: string): number {
  if (perm.length < 10) return 0o644;
  let mode = 0;
  const flags = [
    [1, "r", 0o400], [2, "w", 0o200], [3, "x", 0o100],
    [4, "r", 0o040], [5, "w", 0o020], [6, "x", 0o010],
    [7, "r", 0o004], [8, "w", 0o002], [9, "x", 0o001],
  ] as const;
  for (const [idx, ch, bit] of flags) {
    if (perm[idx] === ch) mode |= bit;
  }
  return mode;
}

function listZipItems(archivePath: string): ArchiveItem[] {
  const output = execFileSync("unzip", ["-Z", "-T", archivePath], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const items: ArchiveItem[] = [];
  for (const line of output.split(/\r?\n/)) {
    // Format: -rw-r--r--  3.0 unx        6 tx stor 20261210.223318 path with spaces.txt
    const match = /^([d\-l][rwxstST\-]{9})\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(\d{8}\.\d{6})\s+(.+)$/.exec(line);
    if (!match) continue;
    const perm = match[1]!;
    const size = Number(match[2]!);
    const stamp = match[3]!;
    const rawName = match[4]!;
    const isDir = perm.startsWith("d") || rawName.endsWith("/");
    const innerPath = normalizeInnerPath(rawName);
    if (!innerPath || innerPath.includes("..")) continue;
    items.push({ innerPath, isDir, size, mtimeMs: parseZipTimestamp(stamp), mode: parseModeBits(perm) });
  }
  return items;
}

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function parseTarDate(dateStr: string): number {
  // GNU tar: 2026-12-10 22:33
  const iso = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(dateStr.trim());
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4]), Number(iso[5]), Number(iso[6] ?? 0)).getTime();
  }
  // BSD tar: Dec 10 22:33  or  Dec 10  2025
  const bsd = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(?:(\d{2}):(\d{2})|(\d{4}))$/.exec(dateStr.trim());
  if (bsd) {
    const month = MONTHS[bsd[1]!] ?? 0;
    const day = Number(bsd[2]!);
    if (bsd[5]) return new Date(Number(bsd[5]), month, day).getTime();
    const now = new Date();
    return new Date(now.getFullYear(), month, day, Number(bsd[3]), Number(bsd[4])).getTime();
  }
  return 0;
}

function listTarItems(archivePath: string): ArchiveItem[] {
  const output = execFileSync("tar", ["-tvf", archivePath], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const items: ArchiveItem[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    // BSD tar: -rw-r--r--  0 user group       6 Dec 10 22:33 a b.txt
    // GNU tar: -rw-r--r-- user/group       6 2026-12-10 22:33 a b.txt
    const bsd = /^([d\-l][rwxstST\-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/.exec(line);
    const gnu = !bsd
      ? /^([d\-l][rwxstST\-]{9})\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+(.+)$/.exec(line)
      : null;
    const match = bsd ?? gnu;
    if (!match) continue;
    const perm = match[1]!;
    const size = Number(match[2]!);
    const dateStr = match[3]!;
    let rawName = match[4]!;
    if (perm.startsWith("l") && rawName.includes(" -> ")) rawName = rawName.split(" -> ")[0]!;
    const isDir = perm.startsWith("d") || rawName.endsWith("/");
    const innerPath = normalizeInnerPath(rawName);
    if (!innerPath || innerPath.includes("..")) continue;
    items.push({ innerPath, isDir, size, mtimeMs: parseTarDate(dateStr), mode: parseModeBits(perm) });
  }
  return items;
}

export function readArchiveToc(archivePath: string): ArchiveItem[] {
  const stat = statSync(archivePath);
  const key = `${stat.mtimeMs}:${stat.size}`;
  const cached = tocCache.get(archivePath);
  if (cached && cached.key === key) return cached.items;
  const items = isZipArchive(archivePath) ? listZipItems(archivePath) : listTarItems(archivePath);
  tocCache.set(archivePath, { key, items });
  return items;
}

export function extensionOf(name: string, isDir: boolean): string {
  if (isDir) return "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function sortEntries(entries: FileEntry[], sortField: SortField, sortDir: SortDir): FileEntry[] {
  const dirFactor = sortDir === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let cmp = 0;
    switch (sortField) {
      case "name":
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "ext":
        cmp = a.ext.localeCompare(b.ext, undefined, { sensitivity: "base" }) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "size":
        cmp = a.size - b.size || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
      case "mtime":
        cmp = a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        break;
    }
    return cmp * dirFactor;
  });
}

export function listArchiveDirectory(
  archivePath: string,
  innerPath: string,
  showHidden: boolean,
  sortField: SortField,
  sortDir: SortDir,
): DirectoryListing {
  const normalized = normalizeInnerPath(innerPath);
  const prefix = normalized ? `${normalized}/` : "";
  const parentPath = normalized
    ? formatArchivePath(archivePath, normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "")
    : dirname(archivePath);

  try {
    const items = readArchiveToc(archivePath);
    const byName = new Map<string, FileEntry>();

    for (const item of items) {
      if (prefix && !item.innerPath.startsWith(prefix)) continue;
      const rest = prefix ? item.innerPath.slice(prefix.length) : item.innerPath;
      if (!rest) continue;
      const slash = rest.indexOf("/");
      if (slash === -1) {
        const name = rest;
        const hidden = name.startsWith(".");
        if (!showHidden && hidden) continue;
        byName.set(name, {
          name,
          ext: extensionOf(name, item.isDir),
          path: formatArchivePath(archivePath, item.innerPath),
          isDir: item.isDir,
          isSymlink: false,
          isArchive: false,
          size: item.size,
          mtimeMs: item.mtimeMs,
          mode: item.mode,
          hidden,
          readable: true,
        });
      } else {
        const dirName = rest.slice(0, slash);
        const hidden = dirName.startsWith(".");
        if (!showHidden && hidden) continue;
        if (!byName.has(dirName)) {
          byName.set(dirName, {
            name: dirName,
            ext: "",
            path: formatArchivePath(archivePath, prefix ? `${normalized}/${dirName}` : dirName),
            isDir: true,
            isSymlink: false,
            isArchive: false,
            size: 0,
            mtimeMs: item.mtimeMs,
            mode: 0o755,
            hidden,
            readable: true,
          });
        }
      }
    }

    return {
      path: formatArchivePath(archivePath, normalized),
      parentPath,
      archive: { archivePath, innerPath: normalized },
      entries: sortEntries([...byName.values()], sortField, sortDir),
    };
  } catch (error) {
    return {
      path: formatArchivePath(archivePath, normalized),
      parentPath,
      archive: { archivePath, innerPath: normalized },
      entries: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function readArchiveFileBytes(archivePath: string, innerPath: string): Uint8Array {
  const normalized = normalizeInnerPath(innerPath);
  if (isZipArchive(archivePath)) {
    const out = execFileSync("unzip", ["-p", archivePath, normalized], { maxBuffer: 32 * 1024 * 1024 });
    return new Uint8Array(out);
  }
  const out = execFileSync("tar", ["-xOf", archivePath, normalized], { maxBuffer: 32 * 1024 * 1024 });
  return new Uint8Array(out);
}

/** Extracts an entire archive safely into `destDir` (staging via temp dir to prevent path traversal). */
export function unpackArchive(archivePath: string, destDir: string): { extractedCount: number } {
  if (!existsSync(archivePath)) throw new Error(`Archive not found: ${archivePath}`);
  const toc = readArchiveToc(archivePath);
  for (const item of toc) {
    const resolved = resolve(destDir, item.innerPath);
    if (!resolved.startsWith(resolve(destDir))) {
      throw new Error(`Refused to unpack unsafe archive path: ${item.innerPath}`);
    }
  }
  mkdirSync(destDir, { recursive: true });
  if (isZipArchive(archivePath)) {
    execFileSync("unzip", ["-o", "-q", archivePath, "-d", destDir]);
  } else {
    execFileSync("tar", ["-xf", archivePath, "-C", destDir]);
  }
  return { extractedCount: toc.length };
}

/** Extracts one or more virtual entries from an archive into `destDir`, stripping their parent folder prefix. */
export function extractArchiveSubtree(archivePath: string, innerPaths: string[], destDir: string): string[] {
  const stage = mkdtempSync(join(tmpdir(), "mirador-commander-extract-"));
  const created: string[] = [];
  try {
    unpackArchive(archivePath, stage);
    mkdirSync(destDir, { recursive: true });
    for (const rawInner of innerPaths) {
      const inner = normalizeInnerPath(rawInner);
      const src = join(stage, inner);
      if (!existsSync(src)) continue;
      const target = join(destDir, basename(inner));
      cpSync(src, target, { recursive: true, force: true });
      created.push(target);
    }
    return created;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Packs the given filesystem paths into a `.zip` or `.tar.gz` archive. */
export function packArchive(sources: string[], destArchivePath: string, format: ArchiveFormat): { archivePath: string; count: number } {
  if (sources.length === 0) throw new Error("Select at least one file or folder to pack.");
  const resolvedDest = resolve(destArchivePath);
  mkdirSync(dirname(resolvedDest), { recursive: true });
  if (existsSync(resolvedDest)) rmSync(resolvedDest, { force: true });

  // Group under common parent directory so archive entries have clean relative names.
  const commonParent = dirname(resolve(sources[0]!));
  const allUnderSameParent = sources.every((src) => dirname(resolve(src)) === commonParent);

  if (allUnderSameParent) {
    const relNames = sources.map((src) => relative(commonParent, resolve(src)));
    if (format === "zip") {
      execFileSync("zip", ["-q", "-r", resolvedDest, ...relNames], { cwd: commonParent });
    } else {
      execFileSync("tar", ["-czf", resolvedDest, ...relNames], { cwd: commonParent });
    }
    return { archivePath: resolvedDest, count: sources.length };
  }

  // Sources come from multiple folders (e.g. a virtual search result tab): stage into a temp dir.
  const stage = mkdtempSync(join(tmpdir(), "mirador-commander-pack-"));
  try {
    const names: string[] = [];
    for (const src of sources) {
      const base = basename(src);
      let candidate = base;
      let idx = 1;
      while (existsSync(join(stage, candidate))) {
        const dot = base.lastIndexOf(".");
        candidate = dot > 0 ? `${base.slice(0, dot)}_${idx}${base.slice(dot)}` : `${base}_${idx}`;
        idx++;
      }
      cpSync(src, join(stage, candidate), { recursive: true });
      names.push(candidate);
    }
    if (format === "zip") {
      execFileSync("zip", ["-q", "-r", resolvedDest, ...names], { cwd: stage });
    } else {
      execFileSync("tar", ["-czf", resolvedDest, ...names], { cwd: stage });
    }
    return { archivePath: resolvedDest, count: sources.length };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

export function listStageFiles(dir: string): string[] {
  return readdirSync(dir);
}
