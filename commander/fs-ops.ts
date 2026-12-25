import { execFile } from "node:child_process";
import { chmod, cp, lstat, mkdir, readdir, readlink, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  calculateArchiveDirSize,
  extensionOf,
  extractArchiveSubtree,
  isArchiveFilename,
  isWithinDir,
  listArchiveDirectory,
  parseArchivePath,
  sortEntries,
} from "./archives.ts";
import type {
  ConflictItem,
  ConflictPolicy,
  DeleteResult,
  DirectoryListing,
  DirSizeResult,
  EntryProperties,
  FileEntry,
  SortDir,
  SortField,
  TransferResult,
  TrashedItem,
} from "./model.ts";

const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";

async function pathExists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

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

export async function readDirectory(
  rawPath: string,
  showHidden: boolean,
  sortField: SortField,
  sortDir: SortDir,
): Promise<DirectoryListing> {
  const archive = parseArchivePath(rawPath);
  if (archive) {
    return listArchiveDirectory(expandPath(archive.archivePath), archive.innerPath, showHidden, sortField, sortDir);
  }
  const dirPath = expandPath(rawPath);
  const parent = dirname(dirPath);
  const parentPath = parent === dirPath ? null : parent;

  try {
    const dirents = await readdir(dirPath, { withFileTypes: true });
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
        const lst = await lstat(fullPath);
        size = lst.size;
        mtimeMs = lst.mtimeMs;
        mode = lst.mode;
        if (isSymlink) {
          try {
            symlinkTarget = await readlink(fullPath);
            const targetStat = await stat(fullPath);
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

export async function uniquePathInDir(dir: string, name: string): Promise<string> {
  let candidate = join(dir, name);
  if (!(await pathExists(candidate))) return candidate;
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  let counter = 2;
  while (await pathExists(candidate)) {
    candidate = join(dir, `${stem} (${counter})${ext}`);
    counter++;
  }
  return candidate;
}

/** Where an entry really is: its folder with symlinks resolved, and its own name, so a symlink stays the link itself. */
async function realEntryPath(path: string): Promise<string> {
  return join(await realpath(dirname(path)), basename(path));
}

async function isSameEntry(source: string, target: string): Promise<boolean> {
  return (await realEntryPath(source)) === (await realEntryPath(target));
}

async function isSameOrDescendant(source: string, destDir: string): Promise<boolean> {
  return isWithinDir(await realpath(source), await realpath(destDir));
}

async function isDirectoryItself(path: string): Promise<boolean> {
  return (await pathExists(path)) && (await lstat(path)).isDirectory();
}

/** Compares the folders themselves, since a path can spell the same folder in another letter case. */
async function isInsideFolder(path: string, folder: string): Promise<boolean> {
  const { dev, ino } = await stat(folder, { bigint: true });
  let ancestor = await realpath(dirname(path));
  while (true) {
    const at = await stat(ancestor, { bigint: true });
    if (at.dev === dev && at.ino === ino) return true;
    if (dirname(ancestor) === ancestor) return false;
    ancestor = dirname(ancestor);
  }
}

/** Replacing a folder that holds one of the sources, as moving foo/foo up one level would, takes the source with it. */
async function refuseReplacingSourcesFolder(sources: string[], destDir: string) {
  for (const replacement of sources) {
    const target = join(destDir, basename(replacement));
    if (!(await isDirectoryItself(target)) || (await isSameEntry(replacement, target))) continue;
    for (const source of sources) {
      if (!(await isInsideFolder(source, target))) continue;
      throw new Error(`"${basename(replacement)}" can't replace the folder that "${basename(source)}" is in. Choose Auto-rename instead.`);
    }
  }
}

/** What names of one entry have in common: macOS tells neither letter case nor the two ways to write an accent apart. */
const nameOnDisk = (name: string) => (CASE_INSENSITIVE_FS ? name.normalize("NFC").toLowerCase() : name);

/** Sources that would land on an entry already there, or on a source of the same name before them. */
async function detectConflicts(sources: string[], destDir: string): Promise<ConflictItem[]> {
  const conflicts: ConflictItem[] = [];
  const arriving = new Map<string, string>();
  for (const source of sources) {
    const target = join(destDir, basename(source));
    if (await isSameEntry(source, target)) continue;
    const name = nameOnDisk(basename(source));
    const inTheWay = (await pathExists(target)) ? target : arriving.get(name);
    arriving.set(name, source);
    if (!inTheWay) continue;
    const [srcStat, dstStat] = await Promise.all([lstat(source), lstat(inTheWay)]);
    conflicts.push({
      source,
      target,
      sourceSize: srcStat.size,
      sourceMtimeMs: srcStat.mtimeMs,
      targetSize: dstStat.size,
      targetMtimeMs: dstStat.mtimeMs,
      sourceIsDir: srcStat.isDirectory(),
      targetIsDir: dstStat.isDirectory(),
    });
  }
  return conflicts;
}

function refuseUnaskedOverwrite(policy: ConflictPolicy, name: string) {
  if (policy === "ask") throw new Error(`"${name}" appeared in the target folder meanwhile. Try again.`);
}

export async function copyEntries(sources: string[], rawDestDir: string, policy: ConflictPolicy): Promise<TransferResult> {
  if (sources.length === 0) throw new Error("Nothing selected to copy.");
  const destDir = expandPath(rawDestDir);
  if (parseArchivePath(destDir)) throw new Error("Copy destination cannot be inside an archive. Use Alt+F5 to pack.");
  await mkdir(destDir, { recursive: true });

  const firstArchive = parseArchivePath(sources[0]!);
  if (firstArchive) {
    const innerPaths = sources
      .map((s) => parseArchivePath(s))
      .filter((loc): loc is NonNullable<typeof loc> => loc !== null && loc.archivePath === firstArchive.archivePath)
      .map((loc) => loc.innerPath);
    const createdPaths = await extractArchiveSubtree(firstArchive.archivePath, innerPaths, destDir);
    return { done: createdPaths.length, skipped: 0, conflicts: [], createdPaths };
  }

  for (const src of sources) {
    let srcStat;
    try {
      srcStat = await lstat(src);
    } catch {
      throw new Error(`Source not found: ${src}`);
    }
    if (srcStat.isDirectory() && (await isSameOrDescendant(src, destDir))) {
      throw new Error(`Cannot copy folder "${basename(src)}" into itself.`);
    }
  }

  if (policy === "ask") {
    const conflicts = await detectConflicts(sources, destDir);
    if (conflicts.length > 0) return { done: 0, skipped: 0, conflicts, createdPaths: [] };
  }
  if (policy === "overwrite") await refuseReplacingSourcesFolder(sources, destDir);

  let done = 0;
  let skipped = 0;
  const createdPaths: string[] = [];

  for (const source of sources) {
    const name = basename(source);
    let target = join(destDir, name);
    if (await isSameEntry(source, target)) {
      target = await uniquePathInDir(destDir, name);
    } else if (await pathExists(target)) {
      if (policy === "skip") {
        skipped++;
        continue;
      }
      if (policy === "rename") {
        target = await uniquePathInDir(destDir, name);
      } else {
        refuseUnaskedOverwrite(policy, name);
      }
    }
    await copyOver(source, target, inTheTrash);
    createdPaths.push(target);
    done++;
  }

  return { done, skipped, conflicts: [], createdPaths };
}

/** Copies an entry as it is: a symlink keeps the path it names. */
const copyAsItIs = (source: string, target: string) => cp(source, target, { recursive: true, force: true, preserveTimestamps: true, verbatimSymlinks: true });

/** Copies an entry to a path where one may be: folders are merged, anything else is replaced, the old one going where `trashPathFor` says. */
async function copyOver(source: string, target: string, trashPathFor: TrashPathFor) {
  if (!(await pathExists(target))) return copyAsItIs(source, target);
  if (!(await isDirectoryItself(source)) || !(await isDirectoryItself(target))) return replacing(target, () => copyAsItIs(source, target), trashPathFor);
  const folder = await asNamedOnDisk(target);
  const trashPathInside = trashPathFor === inTheTrash ? togetherInTheTrash(folder) : trashPathFor;
  for (const name of await readdir(source)) await copyOver(join(source, name), join(folder, name), trashPathInside);
}

type TrashPathFor = (target: string) => Promise<string>;

async function inTheTrash(target: string): Promise<string> {
  const trash = trashDirectory();
  await mkdir(trash, { recursive: true });
  return uniquePathInDir(trash, basename(target));
}

/** What a merge replaces in a folder goes into one folder of that name in the Trash, each entry at the place it had. */
function togetherInTheTrash(folder: string): TrashPathFor {
  let folderInTrash: string | undefined;
  return async (target) => {
    folderInTrash ??= await inTheTrash(folder);
    const trashPath = join(folderInTrash, relative(folder, target));
    await mkdir(dirname(trashPath), { recursive: true });
    return uniquePathInDir(dirname(trashPath), basename(trashPath));
  };
}

/** The entry's path with the name it has in its folder, which can differ from the one asked for in letter case or in how its accents are written. */
async function asNamedOnDisk(path: string): Promise<string> {
  const [folder, asked] = [dirname(path), basename(path)];
  const quickAnswer = await realpath(path).catch(() => null);
  if (quickAnswer && basename(quickAnswer) === asked) return path;
  const names = await readdir(folder).catch((): string[] => []);
  if (names.includes(asked)) return path;
  return join(folder, names.find((name) => nameOnDisk(name) === nameOnDisk(asked)) ?? asked);
}

async function moveToTrash(originalPath: string, trashPathFor: TrashPathFor = inTheTrash): Promise<TrashedItem> {
  const trashPath = await trashPathFor(originalPath);
  await moveCrossDeviceSafe(originalPath, trashPath).catch(async (error: unknown) => {
    await removeEmptyFoldersInTheTrash(dirname(trashPath));
    throw error;
  });
  return { originalPath, trashPath };
}

/** The move across disks made a whole copy, but the original, or what is left of it, couldn't be removed. */
class OriginalLeftBehind extends Error {
  constructor(source: string, target: string, cause: unknown) {
    super(`"${basename(source)}" is now at ${target}, but its original couldn't be removed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

/** The copy has the permissions of what it copies, and nothing can be removed from a read-only folder. */
async function removeHalfMadeCopy(path: string) {
  if (await isDirectoryItself(path)) await makeFoldersWritable(path);
  await rm(path, { recursive: true, force: true });
}

async function makeFoldersWritable(folder: string) {
  await chmod(folder, 0o700);
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeFoldersWritable(join(folder, entry.name));
  }
}

/** Removes the folder and the ones it is in, up to the Trash itself, as long as they are empty. */
async function removeEmptyFoldersInTheTrash(folder: string) {
  const trash = trashDirectory();
  if (relative(trash, folder) === "" || !isWithinDir(trash, folder)) return;
  const removed = await rmdir(folder).then(() => true, () => false);
  if (removed) await removeEmptyFoldersInTheTrash(dirname(folder));
}

/** Writes over an entry with the old one in the Trash; a write that fails puts the old one back. */
async function replacing(target: string, write: () => Promise<void>, trashPathFor?: TrashPathFor) {
  const { originalPath, trashPath } = await moveToTrash(await asNamedOnDisk(target), trashPathFor);
  try {
    await write();
  } catch (error) {
    if (error instanceof OriginalLeftBehind) throw error;
    await removeHalfMadeCopy(target)
      .then(() => moveCrossDeviceSafe(trashPath, originalPath))
      .then(() => removeEmptyFoldersInTheTrash(dirname(trashPath)))
      .catch((restoreError: unknown) => {
        throw new Error(`${error instanceof Error ? error.message : String(error)} What it was replacing is in the Trash: ${trashPath}`, { cause: restoreError });
      });
    throw error;
  }
}

async function moveCrossDeviceSafe(source: string, target: string) {
  try {
    await rename(source, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EXDEV") throw error;
    await moveByCopying(source, target);
  }
}

export async function moveByCopying(source: string, target: string) {
  await copyAsItIs(source, target);
  await rm(source, { recursive: true, force: true }).catch((error: unknown) => {
    throw new OriginalLeftBehind(source, target, error);
  });
}

export async function moveEntries(sources: string[], rawDestDir: string, policy: ConflictPolicy): Promise<TransferResult> {
  if (sources.length === 0) throw new Error("Nothing selected to move.");
  const destDir = expandPath(rawDestDir);
  if (parseArchivePath(destDir)) throw new Error("Move destination cannot be inside an archive.");
  if (sources.some((src) => parseArchivePath(src) !== null)) {
    throw new Error("Cannot move directly out of an archive. Use F5 Copy to extract.");
  }
  await mkdir(destDir, { recursive: true });

  for (const src of sources) {
    let srcStat;
    try {
      srcStat = await lstat(src);
    } catch {
      throw new Error(`Source not found: ${src}`);
    }
    if (srcStat.isDirectory() && (await isSameOrDescendant(src, destDir))) {
      throw new Error(`Cannot move folder "${basename(src)}" into itself.`);
    }
  }

  if (policy === "ask") {
    const conflicts = await detectConflicts(sources, destDir);
    if (conflicts.length > 0) return { done: 0, skipped: 0, conflicts, createdPaths: [] };
  }
  if (policy === "overwrite") await refuseReplacingSourcesFolder(sources, destDir);

  let done = 0;
  let skipped = 0;
  const createdPaths: string[] = [];

  for (const source of sources) {
    const name = basename(source);
    let target = join(destDir, name);
    if (await isSameEntry(source, target)) {
      skipped++;
      continue;
    }
    let replaces = false;
    if (await pathExists(target)) {
      if (policy === "skip") {
        skipped++;
        continue;
      }
      if (policy === "rename") {
        target = await uniquePathInDir(destDir, name);
      } else {
        refuseUnaskedOverwrite(policy, name);
        replaces = true;
      }
    }
    const move = () => moveCrossDeviceSafe(source, target);
    await (replaces ? replacing(target, move) : move());
    createdPaths.push(target);
    done++;
  }

  return { done, skipped, conflicts: [], createdPaths };
}

export async function renameEntry(rawPath: string, newName: string): Promise<{ from: string; to: string }> {
  const from = expandPath(rawPath);
  const trimmed = newName.trim();
  if (!trimmed || trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
    throw new Error("Invalid file name.");
  }
  const to = join(dirname(from), trimmed);
  if (from === to) return { from, to };

  const isCaseOnlyRename = CASE_INSENSITIVE_FS && from.toLowerCase() === to.toLowerCase();
  if (isCaseOnlyRename) {
    const temp = join(dirname(from), `.commander-ren-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    await rename(from, temp);
    try {
      await rename(temp, to);
    } catch (error) {
      await rename(temp, from).catch(() => {});
      throw error;
    }
    return { from, to };
  }

  if (await pathExists(to)) throw new Error(`"${trimmed}" already exists in this folder.`);
  await rename(from, to);
  return { from, to };
}

export async function makeDirectory(rawParentDir: string, name: string): Promise<string> {
  const parentDir = expandPath(rawParentDir);
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Folder name cannot be empty.");
  const target = resolve(parentDir, trimmed);
  if (await pathExists(target)) throw new Error(`"${trimmed}" already exists.`);
  await mkdir(target, { recursive: true });
  return target;
}

export async function createFile(rawParentDir: string, name: string): Promise<string> {
  const parentDir = expandPath(rawParentDir);
  const trimmed = name.trim();
  if (!trimmed) throw new Error("File name cannot be empty.");
  const target = resolve(parentDir, trimmed);
  if (await pathExists(target)) throw new Error(`"${trimmed}" already exists.`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, "", "utf8");
  return target;
}

function trashDirectory(): string {
  if (process.env.COMMANDER_TRASH_DIR) return process.env.COMMANDER_TRASH_DIR;
  if (process.platform === "darwin") return join(homedir(), ".Trash");
  return join(homedir(), ".local", "share", "Trash", "files");
}

export async function deleteEntries(paths: string[], permanent: boolean): Promise<DeleteResult> {
  if (paths.length === 0) throw new Error("Nothing selected to delete.");
  if (paths.some((p) => parseArchivePath(p) !== null)) {
    throw new Error("Deleting individual files inside an archive is not supported.");
  }
  const trashed: TrashedItem[] = [];
  let deleted = 0;

  if (permanent) {
    for (const raw of paths) {
      const target = expandPath(raw);
      if (!(await pathExists(target))) continue;
      await rm(target, { recursive: true, force: true });
      deleted++;
    }
    return { deleted, permanent: true, trashed };
  }

  for (const raw of paths) {
    const target = expandPath(raw);
    if (!(await pathExists(target))) continue;
    trashed.push(await moveToTrash(target));
    deleted++;
  }
  return { deleted, permanent: false, trashed };
}

export async function restoreTrashed(items: TrashedItem[]): Promise<number> {
  let restored = 0;
  for (const item of items) {
    if (!(await pathExists(item.trashPath))) continue;
    await mkdir(dirname(item.originalPath), { recursive: true });
    const dest = (await pathExists(item.originalPath))
      ? await uniquePathInDir(dirname(item.originalPath), basename(item.originalPath))
      : item.originalPath;
    await moveCrossDeviceSafe(item.trashPath, dest);
    restored++;
  }
  return restored;
}

const STAT_BATCH_SIZE = 32;
const MAX_CANCELLED_CALC_IDS = 64;

interface ActiveDirSizeCalc {
  controller: AbortController;
  active: number;
}

const activeDirSizeCalcs = new Map<string, ActiveDirSizeCalc>();
const cancelledCalcIds = new Set<string>();

function rememberCancelledCalcId(calcId: string) {
  cancelledCalcIds.delete(calcId);
  cancelledCalcIds.add(calcId);
  while (cancelledCalcIds.size > MAX_CANCELLED_CALC_IDS) {
    const oldest = cancelledCalcIds.keys().next().value;
    if (oldest !== undefined) cancelledCalcIds.delete(oldest);
  }
}

export function cancelDirSize(calcId: string): boolean {
  rememberCancelledCalcId(calcId);
  const existing = activeDirSizeCalcs.get(calcId);
  if (!existing) return false;
  existing.controller.abort();
  return true;
}

export async function calculateDirSize(dirPath: string, calcId?: string): Promise<DirSizeResult> {
  if (calcId && cancelledCalcIds.has(calcId)) {
    return { size: 0, files: 0, folders: 0, cancelled: true };
  }

  const archive = parseArchivePath(dirPath);
  if (archive) {
    return calculateArchiveDirSize(expandPath(archive.archivePath), archive.innerPath);
  }

  let calcEntry: ActiveDirSizeCalc | undefined;
  if (calcId) {
    calcEntry = activeDirSizeCalcs.get(calcId);
    if (!calcEntry) {
      calcEntry = { controller: new AbortController(), active: 0 };
      activeDirSizeCalcs.set(calcId, calcEntry);
    }
    calcEntry.active++;
  }
  const signal = calcEntry?.controller.signal;

  let size = 0;
  let files = 0;
  let folders = 0;
  let cancelled = false;
  const seenHardlinks = new Set<string>();

  try {
    const stack: string[] = [expandPath(dirPath)];
    while (stack.length > 0) {
      if (signal?.aborted) {
        cancelled = true;
        break;
      }
      const current = stack.pop()!;
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch {
        continue;
      }

      const toStat: string[] = [];
      for (const entry of entries) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          folders++;
          stack.push(full);
        } else {
          toStat.push(full);
        }
      }

      for (let i = 0; i < toStat.length; i += STAT_BATCH_SIZE) {
        if (signal?.aborted) {
          cancelled = true;
          break;
        }
        const batch = toStat.slice(i, i + STAT_BATCH_SIZE);
        const results = await Promise.all(
          batch.map(async (full) => {
            try {
              return { full, st: await lstat(full) };
            } catch {
              return null;
            }
          }),
        );
        for (const item of results) {
          if (!item) continue;
          const { full, st } = item;
          if (st.isDirectory()) {
            folders++;
            stack.push(full);
          } else {
            if (st.nlink > 1) {
              const inodeKey = `${st.dev}:${st.ino}`;
              if (seenHardlinks.has(inodeKey)) continue;
              seenHardlinks.add(inodeKey);
            }
            files++;
            size += st.size;
          }
        }
      }
      if (cancelled) break;
    }
  } finally {
    if (calcId && calcEntry) {
      calcEntry.active--;
      if (calcEntry.active <= 0 && activeDirSizeCalcs.get(calcId) === calcEntry) {
        activeDirSizeCalcs.delete(calcId);
      }
    }
  }

  return cancelled ? { size, files, folders, cancelled: true } : { size, files, folders };
}

export async function getEntryProperties(rawPath: string, computeDirSize = false): Promise<EntryProperties> {
  const fullPath = expandPath(rawPath);
  const st = await lstat(fullPath);
  const isSymlink = st.isSymbolicLink();
  let isDir = st.isDirectory();
  let symlinkTarget: string | undefined;
  let size = st.size;
  if (isSymlink) {
    try {
      symlinkTarget = await readlink(fullPath);
      const targetSt = await stat(fullPath);
      isDir = targetSt.isDirectory();
      size = targetSt.size;
    } catch {
      // Broken symlink.
    }
  }
  let dirFileCount: number | undefined;
  let dirFolderCount: number | undefined;
  if (isDir && computeDirSize) {
    const totals = await calculateDirSize(fullPath);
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

export async function chmodEntry(rawPath: string, mode: number): Promise<void> {
  const fullPath = expandPath(rawPath);
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    throw new Error("Invalid permission mode (expected octal 000–777).");
  }
  await chmod(fullPath, mode);
}

export async function openExternally(rawPath: string, how: "editor" | "reveal" | "open"): Promise<void> {
  const fullPath = expandPath(rawPath);
  if (!(await pathExists(fullPath))) throw new Error(`File not found: ${fullPath}`);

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
