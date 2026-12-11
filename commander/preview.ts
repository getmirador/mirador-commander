import { open, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { extensionOf, isWithinDir, parseArchivePath, readArchiveFileBytes } from "./archives.ts";
import { expandPath } from "./fs-ops.ts";
import type { PreviewData } from "./model.ts";

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
const MAX_HTML_INLINE_BUDGET = 16 * 1024 * 1024;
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

const AUDIO_MIMES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  opus: "audio/opus",
  weba: "audio/webm",
};

const VIDEO_MIMES: Record<string, string> = {
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/mp4",
  ogv: "video/ogg",
};

const ALL_INLINE_MIMES: Record<string, string> = {
  ...IMAGE_MIMES,
  ...AUDIO_MIMES,
  ...VIDEO_MIMES,
};

const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);
const HTML_EXTS = new Set(["html", "htm"]);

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

async function readDiskSlice(fullPath: string, offset: number, length: number): Promise<Uint8Array> {
  if (length <= 0) return new Uint8Array(0);
  const fh = await open(fullPath, "r");
  try {
    const buf = new Uint8Array(length);
    const { bytesRead } = await fh.read(buf, 0, length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function isLocalRelativeRef(ref: string): boolean {
  const trimmed = ref.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  return true;
}

function resolveLocalAsset(baseDir: string, rawRef: string): string | null {
  const clean = rawRef.split(/[?#]/)[0] ?? "";
  if (!clean) return null;
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    // Keep raw path when percent-encoding is malformed.
  }
  const candidate = resolve(baseDir, decoded);
  if (!isWithinDir(baseDir, candidate)) return null;
  return candidate;
}

function scopeHtmlStyles(css: string): string {
  // Remap top-level `body` and `html` selectors so document styles apply cleanly inside a Shadow DOM wrapper.
  return css.replace(/(^|[},\s])(html|body)(?=[\s,{.:#\[])/gi, "$1.html-doc-body");
}

/**
 * Sanitizes HTML for safe Shadow-DOM preview inside Mirador's plugin sandbox and inlines local relative
 * media/image/stylesheet assets as `data:` URLs (within `baseDir`) so pages with local audio/images work seamlessly.
 */
export async function buildSafeRenderedHtml(rawHtml: string, baseDir: string | null): Promise<string> {
  let html = rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, "")
    .replace(/<iframe\b[^>]*\/?>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");

  // Collect <style> tags (including any inside <head>) before isolating body content.
  const styles: string[] = [];
  html = html.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_match, css: string) => {
    styles.push(scopeHtmlStyles(css));
    return "";
  });

  let remainingBudget = MAX_HTML_INLINE_BUDGET;

  // Inline local <link rel="stylesheet" href="..."> tags.
  if (baseDir) {
    const linkMatches = [...html.matchAll(/<link\b([^>]*)>/gi)];
    for (const m of linkMatches) {
      const attrs = m[1] ?? "";
      if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet\b)/i.test(attrs)) continue;
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3];
      if (!href || !isLocalRelativeRef(href)) continue;
      const resolved = resolveLocalAsset(baseDir, href);
      if (!resolved) continue;
      try {
        const st = await stat(resolved);
        if (st.isFile() && st.size <= remainingBudget) {
          const css = await readFile(resolved, "utf8");
          remainingBudget -= st.size;
          styles.push(scopeHtmlStyles(css));
          html = html.replace(m[0], "");
        }
      } catch {
        // Ignore missing stylesheet.
      }
    }
  }

  // Extract body inner HTML if a <body> tag exists; otherwise strip outer document boilerplate.
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  let bodyHtml = bodyMatch
    ? bodyMatch[1]!
    : html
        .replace(/<!doctype[^>]*>/gi, "")
        .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
        .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
        .replace(/<\/?(?:html|head|body|title|meta|base)\b[^>]*>/gi, "");

  // Strip inline event handlers and javascript: URLs.
  bodyHtml = bodyHtml
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\b(href|src)\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '$1="#"');

  // Inline local relative src="..." attributes on media/img elements.
  if (baseDir) {
    const cache = new Map<string, string>();
    const tagRe = /<(audio|video|source|img)\b([^>]*)>/gi;
    const matches = [...bodyHtml.matchAll(tagRe)];
    for (const m of matches) {
      const fullTag = m[0];
      const attrs = m[2] ?? "";
      const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
      if (!srcMatch) continue;
      const rawRef = srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "";
      if (!isLocalRelativeRef(rawRef)) continue;
      const resolved = resolveLocalAsset(baseDir, rawRef);
      if (!resolved) continue;

      let dataUrl = cache.get(resolved);
      if (!dataUrl) {
        const ext = extensionOf(basename(resolved), false);
        const mime = ALL_INLINE_MIMES[ext];
        if (!mime) continue;
        try {
          const st = await stat(resolved);
          if (!st.isFile() || st.size > remainingBudget) continue;
          const bytes = await readFile(resolved);
          remainingBudget -= st.size;
          dataUrl = `data:${mime};base64,${bytes.toString("base64")}`;
          cache.set(resolved, dataUrl);
        } catch {
          continue;
        }
      }
      const replacedTag = fullTag.replace(srcMatch[0], `src="${dataUrl}"`);
      bodyHtml = bodyHtml.replace(fullTag, replacedTag);
    }
  }

  const styleBlock = styles.length > 0 ? `<style>${styles.join("\n")}</style>` : "";
  return `${styleBlock}<div class="html-doc-body">${bodyHtml}</div>`;
}

/** Resolves local relative image references in a Markdown file into `data:` URLs for inline preview. */
async function collectMarkdownLocalImages(markdown: string, baseDir: string): Promise<Record<string, string>> {
  const refs = new Set<string>();
  for (const m of markdown.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) {
    if (m[1]) refs.add(m[1]);
  }
  for (const m of markdown.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const ref = m[1] ?? m[2] ?? m[3];
    if (ref) refs.add(ref);
  }
  if (refs.size === 0) return {};

  const result: Record<string, string> = {};
  let remainingBudget = 12 * 1024 * 1024;

  for (const rawRef of refs) {
    if (!isLocalRelativeRef(rawRef)) continue;
    const clean = rawRef.split(/[?#]/)[0] ?? "";
    if (!clean) continue;
    let decoded = clean;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      // Keep raw path.
    }
    const resolved = resolve(baseDir, decoded);
    const ext = extensionOf(basename(resolved), false);
    const mime = IMAGE_MIMES[ext];
    if (!mime) continue;
    try {
      const st = await stat(resolved);
      if (!st.isFile() || st.size > remainingBudget) continue;
      const bytes = await readFile(resolved);
      remainingBudget -= st.size;
      result[rawRef] = `data:${mime};base64,${bytes.toString("base64")}`;
    } catch {
      // Missing local image; leave unresolved.
    }
  }
  return result;
}

export async function previewFile(
  rawPath: string,
  mode: "auto" | "text" | "hex" = "auto",
  hexOffset = 0,
): Promise<PreviewData> {
  const archive = parseArchivePath(rawPath);
  const inArchive = archive !== null;
  let bytes: Uint8Array;
  let totalSize: number;
  let mtimeMs: number;
  let name: string;
  let fullPath = rawPath;

  if (archive) {
    const fullArchive = expandPath(archive.archivePath);
    const [allBytes, arcStat] = await Promise.all([
      readArchiveFileBytes(fullArchive, archive.innerPath),
      stat(fullArchive),
    ]);
    totalSize = allBytes.length;
    mtimeMs = arcStat.mtimeMs;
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
    fullPath = expandPath(rawPath);
    const st = await stat(fullPath);
    if (st.isDirectory()) throw new Error("Cannot preview a folder.");
    totalSize = st.size;
    mtimeMs = st.mtimeMs;
    name = basename(fullPath);
    if (mode === "hex") {
      const start = Math.max(0, Math.min(hexOffset, totalSize));
      bytes = await readDiskSlice(fullPath, start, Math.min(HEX_CHUNK_BYTES, Math.max(0, totalSize - start)));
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
    if (mode === "auto") {
      const imageMime = IMAGE_MIMES[ext];
      if (imageMime && totalSize <= MAX_IMAGE_BYTES) {
        const fullBytes = await readFile(fullPath);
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
      const audioMime = AUDIO_MIMES[ext];
      if (audioMime) {
        if (totalSize > MAX_MEDIA_BYTES) {
          return {
            path: fullPath,
            name,
            kind: "audio",
            size: totalSize,
            mtimeMs,
            mediaMime: audioMime,
            mediaTooLarge: true,
            editable: false,
            inArchive: false,
          };
        }
        const fullBytes = await readFile(fullPath);
        return {
          path: fullPath,
          name,
          kind: "audio",
          size: totalSize,
          mtimeMs,
          mediaMime: audioMime,
          mediaDataUrl: `data:${audioMime};base64,${fullBytes.toString("base64")}`,
          editable: false,
          inArchive: false,
        };
      }
      const videoMime = VIDEO_MIMES[ext];
      if (videoMime) {
        if (totalSize > MAX_MEDIA_BYTES) {
          return {
            path: fullPath,
            name,
            kind: "video",
            size: totalSize,
            mtimeMs,
            mediaMime: videoMime,
            mediaTooLarge: true,
            editable: false,
            inArchive: false,
          };
        }
        const fullBytes = await readFile(fullPath);
        return {
          path: fullPath,
          name,
          kind: "video",
          size: totalSize,
          mtimeMs,
          mediaMime: videoMime,
          mediaDataUrl: `data:${videoMime};base64,${fullBytes.toString("base64")}`,
          editable: false,
          inArchive: false,
        };
      }
    }

    bytes = await readDiskSlice(fullPath, 0, Math.min(MAX_TEXT_BYTES, totalSize));
  }

  const ext = extensionOf(name, false);
  if (inArchive && mode === "auto") {
    const imageMime = IMAGE_MIMES[ext];
    if (imageMime && totalSize <= MAX_IMAGE_BYTES) {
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
    const audioMime = AUDIO_MIMES[ext];
    if (audioMime && totalSize <= MAX_MEDIA_BYTES) {
      return {
        path: rawPath,
        name,
        kind: "audio",
        size: totalSize,
        mtimeMs,
        mediaMime: audioMime,
        mediaDataUrl: `data:${audioMime};base64,${Buffer.from(bytes).toString("base64")}`,
        editable: false,
        inArchive: true,
      };
    }
    const videoMime = VIDEO_MIMES[ext];
    if (videoMime && totalSize <= MAX_MEDIA_BYTES) {
      return {
        path: rawPath,
        name,
        kind: "video",
        size: totalSize,
        mtimeMs,
        mediaMime: videoMime,
        mediaDataUrl: `data:${videoMime};base64,${Buffer.from(bytes).toString("base64")}`,
        editable: false,
        inArchive: true,
      };
    }
  }

  const textSlice = bytes.length > MAX_TEXT_BYTES ? bytes.subarray(0, MAX_TEXT_BYTES) : bytes;
  const binary = mode === "auto" && looksBinary(textSlice);
  if (binary) {
    const hexSlice = textSlice.subarray(0, Math.min(HEX_CHUNK_BYTES, textSlice.length));
    return {
      path: inArchive ? rawPath : fullPath,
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

  if (mode === "auto" && HTML_EXTS.has(ext)) {
    const renderedHtml = await buildSafeRenderedHtml(text, inArchive ? null : dirname(fullPath));
    return {
      path: inArchive ? rawPath : fullPath,
      name,
      kind: "html",
      size: totalSize,
      mtimeMs,
      text,
      renderedHtml,
      truncated,
      language: "html",
      editable: !inArchive && !truncated,
      inArchive,
    };
  }

  const isMarkdown = MARKDOWN_EXTS.has(ext) && mode === "auto";
  const markdownImages = isMarkdown && !inArchive ? await collectMarkdownLocalImages(text, dirname(fullPath)) : undefined;

  return {
    path: inArchive ? rawPath : fullPath,
    name,
    kind: isMarkdown ? "markdown" : "text",
    size: totalSize,
    mtimeMs,
    text,
    ...(markdownImages && Object.keys(markdownImages).length > 0 && { markdownImages }),
    truncated,
    language: LANG_BY_EXT[ext] ?? "text",
    editable: !inArchive && !truncated,
    inArchive,
  };
}

export async function saveTextFile(
  rawPath: string,
  content: string,
  expectedMtimeMs?: number,
  force = false,
): Promise<{ mtimeMs: number; size: number }> {
  if (parseArchivePath(rawPath)) throw new Error("Cannot edit files directly inside an archive. Extract first.");
  const fullPath = expandPath(rawPath);
  if (!force && expectedMtimeMs !== undefined) {
    try {
      const current = await stat(fullPath);
      if (Math.abs(current.mtimeMs - expectedMtimeMs) > 1000) {
        throw new Error("CONFLICT: The file changed on disk since you opened it.");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  await writeFile(fullPath, content, "utf8");
  const updated = await stat(fullPath);
  return { mtimeMs: updated.mtimeMs, size: updated.size };
}
