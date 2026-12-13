import { cp, lstat, mkdir, mkdtemp, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { ArchiveFormat, ArchiveLocation, DirectoryListing, DirSizeResult, FileEntry, SortDir, SortField } from "./model.ts";
import { sortEntries } from "./sort.ts";

export { sortEntries };

const ARCHIVE_SUFFIXES = [".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".tar", ".zip"] as const;
export const ARCHIVE_SEP = "::";
const MAX_TOC_CACHE = 16;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

export function isArchiveFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return ARCHIVE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export function isZipArchive(archivePath: string): boolean {
  return archivePath.toLowerCase().endsWith(".zip");
}

export function hasUnsafeArchivePath(raw: string): boolean {
  if (!raw) return true;
  const normalized = raw.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) return true;
  const segments = normalized.split("/");
  return segments.some((seg) => seg === "..");
}

export function isWithinDir(baseDir: string, candidate: string): boolean {
  const absBase = resolve(baseDir);
  const absCandidate = resolve(candidate);
  if (absBase === sep) return absCandidate.startsWith(sep);
  return absCandidate === absBase || absCandidate.startsWith(absBase + sep);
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

/** Escapes Info-ZIP wildcard characters and leading `-` so `unzip` matches the literal member path. */
function escapeZipMemberPattern(member: string): string {
  let escaped = member.replace(/\[/g, "[[]").replace(/\*/g, "[*]").replace(/\?/g, "[?]");
  if (escaped.startsWith("-")) escaped = `[-]${escaped.slice(1)}`;
  return escaped;
}

async function execBytes(cmd: string, args: string[], cwd?: string): Promise<Uint8Array> {
  const proc = Bun.spawn([cmd, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdoutBuf, stderrText, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(stderrText.trim() || `${cmd} exited with code ${exitCode}`);
  }
  if (stdoutBuf.byteLength > MAX_OUTPUT_BYTES) {
    throw new Error(`${cmd} output exceeded ${MAX_OUTPUT_BYTES} bytes.`);
  }
  return new Uint8Array(stdoutBuf);
}

async function execText(cmd: string, args: string[], cwd?: string): Promise<string> {
  const bytes = await execBytes(cmd, args, cwd);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export interface ArchiveItem {
  /** Normalized POSIX path without leading or trailing slash. */
  innerPath: string;
  rawPath: string;
  isDir: boolean;
  isSymlink: boolean;
  linkTarget?: string;
  unsafe: boolean;
  size: number;
  mtimeMs: number;
  mode: number;
}

interface CachedArchiveToc {
  key: string;
  items: ArchiveItem[];
}

const tocCache = new Map<string, CachedArchiveToc>();

function setTocCache(archivePath: string, entry: CachedArchiveToc) {
  tocCache.delete(archivePath);
  tocCache.set(archivePath, entry);
  while (tocCache.size > MAX_TOC_CACHE) {
    const oldest = tocCache.keys().next().value;
    if (oldest !== undefined) tocCache.delete(oldest);
  }
}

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

async function listZipItems(archivePath: string): Promise<ArchiveItem[]> {
  const output = await execText("unzip", ["-Z", "-T", archivePath]);
  const items: ArchiveItem[] = [];
  for (const line of output.split(/\r?\n/)) {
    // Format: -rw-r--r--  3.0 unx        6 tx stor 20261210.223318 path with spaces.txt
    const match = /^([d\-l][rwxstST\-]{9})\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(\d{8}\.\d{6})\s+(.+)$/.exec(line);
    if (!match) continue;
    const perm = match[1]!;
    const size = Number(match[2]!);
    const stamp = match[3]!;
    const rawName = match[4]!;
    const isSymlink = perm.startsWith("l");
    const isDir = !isSymlink && (perm.startsWith("d") || rawName.endsWith("/"));
    const unsafe = hasUnsafeArchivePath(rawName);
    const innerPath = normalizeInnerPath(rawName);
    if (!innerPath) continue;
    items.push({
      innerPath,
      rawPath: rawName,
      isDir,
      isSymlink,
      unsafe,
      size,
      mtimeMs: parseZipTimestamp(stamp),
      mode: parseModeBits(perm),
    });
  }
  return items;
}

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

function parseTarDate(dateStr: string): number {
  const iso = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(dateStr.trim());
  if (iso) {
    return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4]), Number(iso[5]), Number(iso[6] ?? 0)).getTime();
  }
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

async function listTarItems(archivePath: string): Promise<ArchiveItem[]> {
  const output = await execText("tar", ["-tvf", archivePath]);
  const items: ArchiveItem[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const bsd = /^([d\-lh][rwxstST\-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+([A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4}))\s+(.+)$/.exec(line);
    const gnu = !bsd
      ? /^([d\-lh][rwxstST\-]{9})\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s+(.+)$/.exec(line)
      : null;
    const match = bsd ?? gnu;
    if (!match) continue;
    const perm = match[1]!;
    const size = Number(match[2]!);
    const dateStr = match[3]!;
    let rawName = match[4]!;
    let linkTarget: string | undefined;
    const isSymlink = perm.startsWith("l") || perm.startsWith("h");
    if (perm.startsWith("l") && rawName.includes(" -> ")) {
      const idx = rawName.indexOf(" -> ");
      linkTarget = rawName.slice(idx + 4);
      rawName = rawName.slice(0, idx);
    } else if (perm.startsWith("h") && rawName.includes(" link to ")) {
      const idx = rawName.indexOf(" link to ");
      linkTarget = rawName.slice(idx + 9);
      rawName = rawName.slice(0, idx);
    }
    const isDir = !isSymlink && (perm.startsWith("d") || rawName.endsWith("/"));
    const unsafe = hasUnsafeArchivePath(rawName);
    const innerPath = normalizeInnerPath(rawName);
    if (!innerPath) continue;
    items.push({
      innerPath,
      rawPath: rawName,
      isDir,
      isSymlink,
      linkTarget,
      unsafe,
      size,
      mtimeMs: parseTarDate(dateStr),
      mode: parseModeBits(perm),
    });
  }
  return items;
}

export async function readArchiveToc(archivePath: string): Promise<ArchiveItem[]> {
  const st = await stat(archivePath);
  const key = `${st.mtimeMs}:${st.size}`;
  const cached = tocCache.get(archivePath);
  if (cached && cached.key === key) {
    setTocCache(archivePath, cached);
    return cached.items;
  }
  const items = isZipArchive(archivePath) ? await listZipItems(archivePath) : await listTarItems(archivePath);
  setTocCache(archivePath, { key, items });
  return items;
}

export function extensionOf(name: string, isDir: boolean): string {
  if (isDir) return "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  return name.slice(dot + 1).toLowerCase();
}

export async function calculateArchiveDirSize(archivePath: string, innerPath: string): Promise<DirSizeResult> {
  const toc = await readArchiveToc(archivePath);
  const normalized = normalizeInnerPath(innerPath);
  const prefix = normalized ? `${normalized}/` : "";
  let size = 0;
  let files = 0;
  const folderSet = new Set<string>();

  for (const item of toc) {
    if (item.unsafe) continue;
    if (prefix && !item.innerPath.startsWith(prefix)) continue;
    const rest = prefix ? item.innerPath.slice(prefix.length) : item.innerPath;
    if (!rest) continue;

    const parts = rest.split("/");
    const dirDepth = item.isDir ? parts.length : parts.length - 1;
    let acc = "";
    for (let i = 0; i < dirDepth; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i]!;
      folderSet.add(acc);
    }

    if (!item.isDir) {
      files++;
      size += item.size;
    }
  }

  return { size, files, folders: folderSet.size };
}

export async function listArchiveDirectory(
  archivePath: string,
  innerPath: string,
  showHidden: boolean,
  sortField: SortField,
  sortDir: SortDir,
): Promise<DirectoryListing> {
  const normalized = normalizeInnerPath(innerPath);
  const prefix = normalized ? `${normalized}/` : "";
  const parentPath = normalized
    ? formatArchivePath(archivePath, normalized.includes("/") ? normalized.slice(0, normalized.lastIndexOf("/")) : "")
    : dirname(archivePath);

  try {
    const items = await readArchiveToc(archivePath);
    const byName = new Map<string, FileEntry>();

    for (const item of items) {
      if (item.unsafe) continue;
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
          isSymlink: item.isSymlink,
          symlinkTarget: item.linkTarget,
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

export async function readArchiveFileBytes(archivePath: string, innerPath: string): Promise<Uint8Array> {
  if (hasUnsafeArchivePath(innerPath)) {
    throw new Error(`Refused to read unsafe archive path: ${innerPath}`);
  }
  const normalized = normalizeInnerPath(innerPath);
  if (isZipArchive(archivePath)) {
    return execBytes("unzip", ["-p", archivePath, escapeZipMemberPattern(normalized)]);
  }
  try {
    return await execBytes("tar", ["-xOf", archivePath, "--", normalized]);
  } catch (error) {
    // BSD tar (macOS) interprets fnmatch wildcards by default; retry with escaped glob chars.
    if (/[*?[\]]/.test(normalized)) {
      const escaped = normalized.replace(/([*?[\]])/g, "\\$1");
      return execBytes("tar", ["-xOf", archivePath, "--", escaped]);
    }
    throw error;
  }
}

function validateTocSafety(toc: ArchiveItem[], destDir: string) {
  const absDest = resolve(destDir);
  for (const item of toc) {
    if (item.unsafe) {
      throw new Error(`Refused to unpack unsafe archive path: ${item.rawPath}`);
    }
    const resolved = resolve(absDest, item.innerPath);
    if (!isWithinDir(absDest, resolved)) {
      throw new Error(`Refused to unpack unsafe archive path: ${item.rawPath}`);
    }
    if (item.isSymlink && item.linkTarget) {
      const targetResolved = resolve(dirname(resolved), item.linkTarget);
      if (!isWithinDir(absDest, targetResolved)) {
        throw new Error(`Refused to unpack symlink escaping destination: ${item.rawPath} -> ${item.linkTarget}`);
      }
    }
  }
}

async function verifyExtractedTreeSafe(stageDir: string) {
  const absStage = resolve(stageDir);
  const stack = [absStage];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) {
        const target = await readlink(full);
        const resolved = resolve(dirname(full), target);
        if (!isWithinDir(absStage, resolved)) {
          throw new Error(`Refused to unpack symlink escaping destination: ${relative(absStage, full)} -> ${target}`);
        }
      } else if (st.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

/** Extracts an entire archive safely into `destDir`, staging in a temp dir and validating paths & symlinks. */
export async function unpackArchive(archivePath: string, destDir: string): Promise<{ extractedCount: number }> {
  try {
    await stat(archivePath);
  } catch {
    throw new Error(`Archive not found: ${archivePath}`);
  }
  const toc = await readArchiveToc(archivePath);
  validateTocSafety(toc, destDir);

  const stage = await mkdtemp(join(tmpdir(), "mirador-commander-unpack-"));
  try {
    if (isZipArchive(archivePath)) {
      await execBytes("unzip", ["-o", "-q", archivePath, "-d", stage]);
    } else {
      await execBytes("tar", ["-xf", archivePath, "-C", stage]);
    }
    await verifyExtractedTreeSafe(stage);
    await mkdir(destDir, { recursive: true });
    const topEntries = await readdir(stage);
    for (const name of topEntries) {
      await cp(join(stage, name), join(destDir, name), { recursive: true, force: true, verbatimSymlinks: true });
    }
    return { extractedCount: toc.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Extracts one or more virtual entries from an archive into `destDir`, stripping their parent folder prefix. */
export async function extractArchiveSubtree(archivePath: string, innerPaths: string[], destDir: string): Promise<string[]> {
  for (const raw of innerPaths) {
    if (hasUnsafeArchivePath(raw)) {
      throw new Error(`Refused to extract unsafe archive path: ${raw}`);
    }
  }
  const toc = await readArchiveToc(archivePath);
  const byInner = new Map(toc.map((item) => [item.innerPath, item]));

  const normalizedPaths = innerPaths.map((p) => normalizeInnerPath(p)).filter(Boolean);
  const singleFiles: string[] = [];
  const dirOrComplex: string[] = [];

  for (const inner of normalizedPaths) {
    const item = byInner.get(inner);
    if (item && !item.isDir && !item.isSymlink) {
      singleFiles.push(inner);
    } else {
      dirOrComplex.push(inner);
    }
  }

  await mkdir(destDir, { recursive: true });
  const created: string[] = [];

  // Extract individual files directly without unpacking the entire archive.
  for (const inner of singleFiles) {
    const bytes = await readArchiveFileBytes(archivePath, inner);
    const target = join(destDir, basename(inner));
    await writeFile(target, bytes);
    created.push(target);
  }

  if (dirOrComplex.length > 0) {
    const stage = await mkdtemp(join(tmpdir(), "mirador-commander-extract-"));
    try {
      await unpackArchive(archivePath, stage);
      for (const inner of dirOrComplex) {
        const src = join(stage, inner);
        try {
          await lstat(src);
        } catch {
          continue;
        }
        const target = join(destDir, basename(inner));
        await cp(src, target, { recursive: true, force: true, verbatimSymlinks: true });
        created.push(target);
      }
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  return created;
}

/** Packs the given filesystem paths into a `.zip` or `.tar.gz` archive. */
export async function packArchive(
  sources: string[],
  destArchivePath: string,
  format: ArchiveFormat,
): Promise<{ archivePath: string; count: number }> {
  if (sources.length === 0) throw new Error("Select at least one file or folder to pack.");
  const resolvedDest = resolve(destArchivePath);
  await mkdir(dirname(resolvedDest), { recursive: true });
  await rm(resolvedDest, { force: true });

  const commonParent = dirname(resolve(sources[0]!));
  const allUnderSameParent = sources.every((src) => dirname(resolve(src)) === commonParent);

  if (allUnderSameParent) {
    const relNames = sources.map((src) => relative(commonParent, resolve(src)));
    if (format === "zip") {
      await execBytes("zip", ["-q", "-r", resolvedDest, "--", ...relNames], commonParent);
    } else {
      await execBytes("tar", ["-czf", resolvedDest, "--", ...relNames], commonParent);
    }
    return { archivePath: resolvedDest, count: sources.length };
  }

  const stage = await mkdtemp(join(tmpdir(), "mirador-commander-pack-"));
  try {
    const names: string[] = [];
    const used = new Set<string>();
    for (const src of sources) {
      const base = basename(src);
      let candidate = base;
      let idx = 1;
      while (used.has(candidate)) {
        const dot = base.lastIndexOf(".");
        candidate = dot > 0 ? `${base.slice(0, dot)}_${idx}${base.slice(dot)}` : `${base}_${idx}`;
        idx++;
      }
      used.add(candidate);
      await cp(src, join(stage, candidate), { recursive: true });
      names.push(candidate);
    }
    if (format === "zip") {
      await execBytes("zip", ["-q", "-r", resolvedDest, "--", ...names], stage);
    } else {
      await execBytes("tar", ["-czf", resolvedDest, "--", ...names], stage);
    }
    return { archivePath: resolvedDest, count: sources.length };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
