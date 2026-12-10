import { closeSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { extensionOf, parseArchivePath, readArchiveFileBytes } from "./archives.ts";
import { expandPath } from "./fs-ops.ts";
import type { PreviewData } from "./model.ts";

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const HEX_CHUNK_BYTES = 4096;

const IMAGE_MIMES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);

const LANG_BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", yaml: "yaml", yml: "yaml", toml: "toml",
  html: "html", htm: "html", css: "css", scss: "scss", xml: "xml", svg: "xml",
  py: "python", rb: "ruby", rs: "rust", go: "go", java: "java", kt: "kotlin",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", swift: "swift",
  sh: "bash", bash: "bash", zsh: "bash", fish: "fish", sql: "sql",
  md: "markdown", txt: "text", log: "text", ini: "ini", conf: "ini",
};

export function looksBinary(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i]!;
    if (b === 0) return true;
    if (b < 7 || (b > 14 && b < 32 && b !== 27)) suspicious++;
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.25;
}

export function formatHexLines(bytes: Uint8Array, baseOffset = 0): string[] {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const slice = bytes.subarray(i, Math.min(i + 16, bytes.length));
    const addr = (baseOffset + i).toString(16).padStart(8, "0");
    const hexLeft: string[] = [];
    const hexRight: string[] = [];
    let ascii = "";
    for (let j = 0; j < 16; j++) {
      if (j < slice.length) {
        const b = slice[j]!;
        const pair = b.toString(16).padStart(2, "0");
        if (j < 8) hexLeft.push(pair);
        else hexRight.push(pair);
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ".";
      } else {
        if (j < 8) hexLeft.push("  ");
        else hexRight.push("  ");
        ascii += " ";
      }
    }
    lines.push(`${addr}  ${hexLeft.join(" ")}  ${hexRight.join(" ")}  |${ascii}|`);
  }
  return lines;
}

function readDiskSlice(fullPath: string, offset: number, length: number): Uint8Array {
  const fd = openSync(fullPath, "r");
  try {
    const buf = new Uint8Array(length);
    const bytesRead = readSync(fd, buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

export function previewFile(
  rawPath: string,
  mode: "auto" | "text" | "hex" = "auto",
  hexOffset = 0,
): PreviewData {
  const archive = parseArchivePath(rawPath);
  const inArchive = archive !== null;
  let bytes: Uint8Array;
  let totalSize: number;
  let mtimeMs: number;
  let name: string;

  if (archive) {
    const fullArchive = expandPath(archive.archivePath);
    const allBytes = readArchiveFileBytes(fullArchive, archive.innerPath);
    totalSize = allBytes.length;
    mtimeMs = statSync(fullArchive).mtimeMs;
    name = basename(archive.innerPath);
    if (mode === "hex") {
      const start = Math.max(0, Math.min(hexOffset, totalSize));
      bytes = allBytes.subarray(start, Math.min(start + HEX_CHUNK_BYTES, totalSize));
      return {
        path: rawPath,
        name,
        kind: "binary",
        size: totalSize,
        mtimeMs,
        hexOffset: start,
        hexTotalBytes: totalSize,
        hexLines: formatHexLines(bytes, start),
        editable: false,
        inArchive: true,
      };
    }
    bytes = allBytes;
  } else {
    const fullPath = expandPath(rawPath);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) throw new Error("Cannot preview a folder.");
    totalSize = stat.size;
    mtimeMs = stat.mtimeMs;
    name = basename(fullPath);
    if (mode === "hex") {
      const start = Math.max(0, Math.min(hexOffset, totalSize));
      bytes = readDiskSlice(fullPath, start, Math.min(HEX_CHUNK_BYTES, Math.max(0, totalSize - start)));
      return {
        path: fullPath,
        name,
        kind: "binary",
        size: totalSize,
        mtimeMs,
        hexOffset: start,
        hexTotalBytes: totalSize,
        hexLines: formatHexLines(bytes, start),
        editable: false,
        inArchive: false,
      };
    }
    const ext = extensionOf(name, false);
    const imageMime = mode === "auto" ? IMAGE_MIMES[ext] : undefined;
    if (imageMime && totalSize <= MAX_IMAGE_BYTES) {
      const fullBytes = readFileSync(fullPath);
      return {
        path: fullPath,
        name,
        kind: "image",
        size: totalSize,
        mtimeMs,
        imageDataUrl: `data:${imageMime};base64,${fullBytes.toString("base64")}`,
        editable: ext === "svg",
        inArchive: false,
      };
    }
    bytes = readDiskSlice(fullPath, 0, Math.min(MAX_TEXT_BYTES, totalSize));
  }

  const ext = extensionOf(name, false);
  const imageMime = mode === "auto" ? IMAGE_MIMES[ext] : undefined;
  if (inArchive && imageMime && totalSize <= MAX_IMAGE_BYTES) {
    return {
      path: rawPath,
      name,
      kind: "image",
      size: totalSize,
      mtimeMs,
      imageDataUrl: `data:${imageMime};base64,${Buffer.from(bytes).toString("base64")}`,
      editable: false,
      inArchive: true,
    };
  }

  const textSlice = bytes.length > MAX_TEXT_BYTES ? bytes.subarray(0, MAX_TEXT_BYTES) : bytes;
  const binary = mode === "auto" && looksBinary(textSlice);
  if (binary) {
    const hexSlice = textSlice.subarray(0, Math.min(HEX_CHUNK_BYTES, textSlice.length));
    return {
      path: inArchive ? rawPath : expandPath(rawPath),
      name,
      kind: "binary",
      size: totalSize,
      mtimeMs,
      hexOffset: 0,
      hexTotalBytes: totalSize,
      hexLines: formatHexLines(hexSlice, 0),
      editable: false,
      inArchive,
    };
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(textSlice);
  const truncated = totalSize > MAX_TEXT_BYTES;
  return {
    path: inArchive ? rawPath : expandPath(rawPath),
    name,
    kind: MARKDOWN_EXTS.has(ext) && mode === "auto" ? "markdown" : "text",
    size: totalSize,
    mtimeMs,
    text,
    truncated,
    language: LANG_BY_EXT[ext] ?? "text",
    editable: !inArchive && !truncated,
    inArchive,
  };
}

export function saveTextFile(rawPath: string, content: string, expectedMtimeMs?: number): { mtimeMs: number; size: number } {
  if (parseArchivePath(rawPath)) throw new Error("Cannot edit files directly inside an archive. Extract first.");
  const fullPath = expandPath(rawPath);
  if (expectedMtimeMs !== undefined) {
    try {
      const current = statSync(fullPath);
      if (Math.abs(current.mtimeMs - expectedMtimeMs) > 1000) {
        throw new Error("The file changed on disk since you opened it. Reload or save again to overwrite.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  writeFileSync(fullPath, content, "utf8");
  const updated = statSync(fullPath);
  return { mtimeMs: updated.mtimeMs, size: updated.size };
}
