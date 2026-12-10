import { execFile } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  extensionOf,
  extractArchiveSubtree,
  isArchiveFilename,
  listArchiveDirectory,
  parseArchivePath,
  sortEntries,
} from "./archives.ts";
import type {
  ConflictItem,
  ConflictPolicy,
  DeleteResult,
  DirectoryListing,
  EntryProperties,
  FileEntry,
  SortDir,
  SortField,
  TransferResult,
  TrashedItem,
} from "./model.ts";

export function expandPath(raw: string, baseDir?: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return baseDir ?? homedir();
  const archive = parseArchivePath(trimmed);
  if (archive) {
    const expandedArchive = expandPath(archive.archivePath, baseDir);
    return `${expandedArchive}::${archive.innerPath}`;
  }
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return baseDir ? resolve(baseDir, trimmed) : resolve(trimmed);
}

export function formatModeString(mode: number, isDir: boolean, isSymlink: boolean): string {
  const prefix = isSymlink ? "l" : isDir ? "d" : "-";
  const bits = [0o400, 0o200, 0o100, 0o040, 0o020, 0o010, 0o004, 0o002, 0o001];
  const chars = "rwxrwxrwx";
  return prefix + bits.map((bit, idx) => ((mode & bit) !== 0 ? chars[idx] : "-")).join("");
}

export function readDirectory(
  rawPath: string,
  showHidden: boolean,
  sortField: SortField,
  sortDir: SortDir,
): DirectoryListing {
  const archive = parseArchivePath(rawPath);
  if (archive) {
    return listArchiveDirectory(expandPath(archive.archivePath), archive.innerPath, showHidden, sortField, sortDir);
  }
  const dirPath = expandPath(rawPath);
  const parent = dirname(dirPath);
  const parentPath = parent === dirPath ? null : parent;

  try {
    const dirents = readdirSync(dirPath, { withFileTypes: true });
    const entries: FileEntry[] = [];
    for (const dirent of dirents) {
      const hidden = dirent.name.startsWith(".");
      if (!showHidden && hidden) continue;
      const fullPath = join(dirPath, dirent.name);
      let isDir = dirent.isDirectory();
      const isSymlink = dirent.isSymbolicLink();
      let symlinkTarget: string | undefined;
      let size = 0;
      let mtimeMs = 0;
      let mode = 0;
      let readable = true;

      try {
        const lstat = lstatSync(fullPath);
        size = lstat.size;
        mtimeMs = lstat.mtimeMs;
        mode = lstat.mode;
        if (isSymlink) {
          try {
            symlinkTarget = readlinkSync(fullPath);
            const targetStat = statSync(fullPath);
            isDir = targetStat.isDirectory();
            size = targetStat.size;
            mtimeMs = targetStat.mtimeMs;
          } catch {
            // Broken symlink: keep lstat info and treat as non-dir.
          }
        }
      } catch {
        readable = false;
      }

      entries.push({
        name: dirent.name,
        ext: extensionOf(dirent.name, isDir),
        path: fullPath,
        isDir,
        isSymlink,
        symlinkTarget,
        isArchive: !isDir && isArchiveFilename(dirent.name),
        size,
        mtimeMs,
        mode,
        hidden,
        readable,
      });
    }

    return {
      path: dirPath,
      parentPath,
      archive: null,
      entries: sortEntries(entries, sortField, sortDir),
    };
  } catch (error) {
    return {
      path: dirPath,
      parentPath,
      archive: null,
      entries: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function uniquePathInDir(dir: string, name: string): string {
  let candidate = join(dir, name);
  if (!existsSync(candidate)) return candidate;
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = join(dir, `${stem} (${counter})${ext}`);
    counter++;
  }
  return candidate;
}

function isSameOrDescendant(source: string, destDir: string): boolean {
  const src = resolve(source);
  const dst = resolve(destDir);
  return dst === src || dst.startsWith(src + "/");
}

function detectConflicts(sources: string[], destDir: string): ConflictItem[] {
  const conflicts: ConflictItem[] = [];
  for (const source of sources) {
    const target = join(destDir, basename(source));
    if (resolve(source) === resolve(target)) continue;
    if (!existsSync(target)) continue;
    const srcStat = lstatSync(source);
    const dstStat = lstatSync(target);
    conflicts.push({
      source,
      target,
      sourceSize: srcStat.size,
      sourceMtimeMs: srcStat.mtimeMs,
      targetSize: dstStat.size,
      targetMtimeMs: dstStat.mtimeMs,
      isDir: dstStat.isDirectory(),
    });
  }
  return conflicts;
}

export function copyEntries(sources: string[], rawDestDir: string, policy: ConflictPolicy): TransferResult {
  if (sources.length === 0) throw new Error("Nothing selected to copy.");
  const destDir = expandPath(rawDestDir);
  if (parseArchivePath(destDir)) throw new Error("Copy destination cannot be inside an archive. Use Alt+F5 to pack.");
  mkdirSync(destDir, { recursive: true });

  // Handle sources coming from inside an archive.
  const firstArchive = parseArchivePath(sources[0]!);
  if (firstArchive) {
    const innerPaths = sources
      .map((s) => parseArchivePath(s))
      .filter((loc): loc is NonNullable<typeof loc> => loc !== null && loc.archivePath === firstArchive.archivePath)
      .map((loc) => loc.innerPath);
    const createdPaths = extractArchiveSubtree(firstArchive.archivePath, innerPaths, destDir);
    return { done: createdPaths.length, skipped: 0, conflicts: [], createdPaths };
  }

  for (const src of sources) {
    if (!existsSync(src)) throw new Error(`Source not found: ${src}`);
    if (lstatSync(src).isDirectory() && isSameOrDescendant(src, destDir)) {
      throw new Error(`Cannot copy folder "${basename(src)}" into itself.`);
    }
  }

  if (policy === "ask") {
    const conflicts = detectConflicts(sources, destDir);
    if (conflicts.length > 0) return { done: 0, skipped: 0, conflicts, createdPaths: [] };
  }

  let done = 0;
  let skipped = 0;
  const createdPaths: string[] = [];

  for (const source of sources) {
    const name = basename(source);
    let target = join(destDir, name);
    if (resolve(source) === resolve(target)) {
      // Copying a file onto the same directory duplicates it with a suffix.
      target = uniquePathInDir(destDir, name);
    } else if (existsSync(target)) {
      if (policy === "skip") {
        skipped++;
        continue;
      }
      if (policy === "rename") {
        target = uniquePathInDir(destDir, name);
      }
    }
    cpSync(source, target, { recursive: true, force: true, preserveTimestamps: true });
    createdPaths.push(target);
    done++;
  }

  return { done, skipped, conflicts: [], createdPaths };
}

function moveCrossDeviceSafe(source: string, target: string) {
  try {
    renameSync(source, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") throw error;
    cpSync(source, target, { recursive: true, force: true, preserveTimestamps: true });
    rmSync(source, { recursive: true, force: true });
  }
}

export function moveEntries(sources: string[], rawDestDir: string, policy: ConflictPolicy): TransferResult {
  if (sources.length === 0) throw new Error("Nothing selected to move.");
  const destDir = expandPath(rawDestDir);
  if (parseArchivePath(destDir)) throw new Error("Move destination cannot be inside an archive.");
  if (sources.some((src) => parseArchivePath(src) !== null)) {
    throw new Error("Cannot move directly out of an archive. Use F5 Copy to extract.");
  }
  mkdirSync(destDir, { recursive: true });

  for (const src of sources) {
    if (!existsSync(src)) throw new Error(`Source not found: ${src}`);
    if (lstatSync(src).isDirectory() && isSameOrDescendant(src, destDir)) {
      throw new Error(`Cannot move folder "${basename(src)}" into itself.`);
    }
  }

  if (policy === "ask") {
    const conflicts = detectConflicts(sources, destDir);
    if (conflicts.length > 0) return { done: 0, skipped: 0, conflicts, createdPaths: [] };
  }

  let done = 0;
  let skipped = 0;
  const createdPaths: string[] = [];

  for (const source of sources) {
    const name = basename(source);
    let target = join(destDir, name);
    if (resolve(source) === resolve(target)) {
      skipped++;
      continue;
    }
    if (existsSync(target)) {
      if (policy === "skip") {
        skipped++;
        continue;
      }
      if (policy === "rename") {
        target = uniquePathInDir(destDir, name);
      } else if (policy === "overwrite") {
        rmSync(target, { recursive: true, force: true });
      }
    }
    moveCrossDeviceSafe(source, target);
    createdPaths.push(target);
    done++;
  }

  return { done, skipped, conflicts: [], createdPaths };
}

export function renameEntry(rawPath: string, newName: string): { from: string; to: string } {
  const from = expandPath(rawPath);
  const trimmed = newName.trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
    throw new Error("Invalid file name.");
  }
  const to = join(dirname(from), trimmed);
  if (from === to) return { from, to };
  if (existsSync(to)) throw new Error(`"${trimmed}" already exists in this folder.`);
  renameSync(from, to);
  return { from, to };
}

export function makeDirectory(rawParentDir: string, name: string): string {
  const parentDir = expandPath(rawParentDir);
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Folder name cannot be empty.");
  const target = resolve(parentDir, trimmed);
  if (existsSync(target)) throw new Error(`"${trimmed}" already exists.`);
  mkdirSync(target, { recursive: true });
  return target;
}

export function createFile(rawParentDir: string, name: string): string {
  const parentDir = expandPath(rawParentDir);
  const trimmed = name.trim();
  if (!trimmed) throw new Error("File name cannot be empty.");
  const target = resolve(parentDir, trimmed);
  if (existsSync(target)) throw new Error(`"${trimmed}" already exists.`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "", "utf8");
  return target;
}

function trashDirectory(): string {
  if (process.env.COMMANDER_TRASH_DIR) return process.env.COMMANDER_TRASH_DIR;
  if (process.platform === "darwin") return join(homedir(), ".Trash");
  return join(homedir(), ".local", "share", "Trash", "files");
}

export function deleteEntries(paths: string[], permanent: boolean): DeleteResult {
  if (paths.length === 0) throw new Error("Nothing selected to delete.");
  if (paths.some((p) => parseArchivePath(p) !== null)) {
    throw new Error("Deleting individual files inside an archive is not supported.");
  }
  const trashed: TrashedItem[] = [];
  let deleted = 0;

  if (permanent) {
    for (const raw of paths) {
      const target = expandPath(raw);
      if (!existsSync(target)) continue;
      rmSync(target, { recursive: true, force: true });
      deleted++;
    }
    return { deleted, permanent: true, trashed };
  }

  const trash = trashDirectory();
  mkdirSync(trash, { recursive: true });
  for (const raw of paths) {
    const target = expandPath(raw);
    if (!existsSync(target)) continue;
    const dest = uniquePathInDir(trash, basename(target));
    moveCrossDeviceSafe(target, dest);
    trashed.push({ originalPath: target, trashPath: dest });
    deleted++;
  }
  return { deleted, permanent: false, trashed };
}

export function restoreTrashed(items: TrashedItem[]): number {
  let restored = 0;
  for (const item of items) {
    if (!existsSync(item.trashPath)) continue;
    mkdirSync(dirname(item.originalPath), { recursive: true });
    const dest = existsSync(item.originalPath)
      ? uniquePathInDir(dirname(item.originalPath), basename(item.originalPath))
      : item.originalPath;
    moveCrossDeviceSafe(item.trashPath, dest);
    restored++;
  }
  return restored;
}

export function calculateDirSize(dirPath: string): { size: number; files: number; folders: number } {
  let size = 0;
  let files = 0;
  let folders = 0;
  const walk = (current: string) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      try {
        const st = lstatSync(full);
        if (st.isDirectory()) {
          folders++;
          walk(full);
        } else {
          files++;
          size += st.size;
        }
      } catch {
        // Skip unreadable entries.
      }
    }
  };
  walk(expandPath(dirPath));
  return { size, files, folders };
}

export function getEntryProperties(rawPath: string, computeDirSize = false): EntryProperties {
  const fullPath = expandPath(rawPath);
  const st = lstatSync(fullPath);
  const isSymlink = st.isSymbolicLink();
  let isDir = st.isDirectory();
  let symlinkTarget: string | undefined;
  let size = st.size;
  if (isSymlink) {
    try {
      symlinkTarget = readlinkSync(fullPath);
      const targetSt = statSync(fullPath);
      isDir = targetSt.isDirectory();
      size = targetSt.size;
    } catch {
      // Broken symlink.
    }
  }
  let dirFileCount: number | undefined;
  let dirFolderCount: number | undefined;
  if (isDir && computeDirSize) {
    const totals = calculateDirSize(fullPath);
    size = totals.size;
    dirFileCount = totals.files;
    dirFolderCount = totals.folders;
  }
  const permBits = st.mode & 0o777;
  return {
    path: fullPath,
    name: basename(fullPath) || fullPath,
    isDir,
    isSymlink,
    symlinkTarget,
    size,
    dirFileCount,
    dirFolderCount,
    mode: permBits,
    modeString: formatModeString(st.mode, isDir, isSymlink),
    octalMode: permBits.toString(8).padStart(3, "0"),
    mtimeMs: st.mtimeMs,
    birthtimeMs: st.birthtimeMs,
  };
}

export function chmodEntry(rawPath: string, mode: number): void {
  const fullPath = expandPath(rawPath);
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    throw new Error("Invalid permission mode (expected octal 000–777).");
  }
  chmodSync(fullPath, mode);
}

export function openExternally(rawPath: string, how: "editor" | "reveal" | "open"): void {
  const fullPath = expandPath(rawPath);
  if (!existsSync(fullPath)) throw new Error(`File not found: ${fullPath}`);

  if (how === "editor") {
    const editorEnv = process.env.VISUAL || process.env.EDITOR;
    if (editorEnv) {
      const [cmd, ...args] = editorEnv.split(/\s+/).filter(Boolean);
      if (cmd) {
        execFile(cmd, [...args, fullPath], () => {});
        return;
      }
    }
    if (process.platform === "darwin") {
      execFile("open", ["-t", fullPath], () => {});
      return;
    }
    execFile("xdg-open", [fullPath], () => {});
    return;
  }

  if (how === "reveal") {
    if (process.platform === "darwin") {
      execFile("open", ["-R", fullPath], () => {});
    } else {
      execFile("xdg-open", [dirname(fullPath)], () => {});
    }
    return;
  }

  if (process.platform === "darwin") {
    execFile("open", [fullPath], () => {});
  } else {
    execFile("xdg-open", [fullPath], () => {});
  }
}
