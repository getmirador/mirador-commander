import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatHexLines, looksBinary, previewFile, saveTextFile } from "../commander/preview.ts";
import { extractMarkdownHeadings, markdownStats, parseFrontmatter, slugifyHeading } from "../view/MarkdownViewer.tsx";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-preview-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("preview & edit", () => {
  test("previews text, markdown, html (sanitized + inlined local assets), audio, and binary hex files", async () => {
    const md = join(root, "README.md");
    writeFileSync(join(root, "diagram.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(md, "---\ntitle: Demo\ntags: [a, b]\n---\n# Hello\n\n![Diagram](diagram.png)\n\n## Details\n\nWorld");
    const mdPreview = await previewFile(md);
    expect(mdPreview.kind).toBe("markdown");
    expect(mdPreview.editable).toBe(true);
    expect(mdPreview.markdownImages?.["diagram.png"]).toStartWith("data:image/png;base64,");

    const parsed = parseFrontmatter(mdPreview.text!);
    expect(parsed.entries).toEqual([
      { key: "title", value: "Demo" },
      { key: "tags", value: "[a, b]" },
    ]);
    const headings = extractMarkdownHeadings(parsed.body);
    expect(headings.map((h) => [h.level, h.id])).toEqual([
      [1, "hello"],
      [2, "details"],
    ]);
    expect(slugifyHeading("Hello, World!")).toBe("hello-world");
    expect(markdownStats(mdPreview.text!).words).toBeGreaterThan(0);

    // HTML preview sanitizes scripts/handlers, scopes body styles, and inlines local relative audio/css
    const siteDir = join(root, "samples");
    mkdirSync(siteDir, { recursive: true });
    writeFileSync(join(root, "secret.mp3"), Buffer.from([0x49, 0x44, 0x33]));
    writeFileSync(join(siteDir, "clip.mp3"), Buffer.from([0x49, 0x44, 0x33, 0x04]));
    const html = join(siteDir, "index.html");
    writeFileSync(
      html,
      '<!doctype html><html><head><style>body{margin:2em}</style></head><body><h1>TTS</h1><script>alert(1)</script><audio controls src="clip.mp3" onclick="evil()"></audio><audio src="../secret.mp3"></audio></body></html>',
    );
    const htmlPreview = await previewFile(html);
    expect(htmlPreview.kind).toBe("html");
    expect(htmlPreview.editable).toBe(true);
    expect(htmlPreview.renderedHtml).toContain(".html-doc-body{margin:2em}");
    expect(htmlPreview.renderedHtml).not.toContain("<script");
    expect(htmlPreview.renderedHtml).not.toContain("onclick=");
    expect(htmlPreview.renderedHtml).toContain("data:audio/mpeg;base64,");
    // Must not inline parent-directory escape
    expect(htmlPreview.renderedHtml).toContain('src="../secret.mp3"');

    // HTML without explicit <body> tags strips <title> content cleanly
    const bareHtml = join(siteDir, "bare.html");
    writeFileSync(bareHtml, '<!doctype html><meta charset="utf-8"><title>Hidden Title</title><h1>Visible Heading</h1>');
    const barePreview = await previewFile(bareHtml);
    expect(barePreview.renderedHtml).not.toContain("Hidden Title");
    expect(barePreview.renderedHtml).toContain("<h1>Visible Heading</h1>");

    // Direct audio file preview returns audio player payload instead of hex dump
    const mp3Preview = await previewFile(join(siteDir, "clip.mp3"));
    expect(mp3Preview.kind).toBe("audio");
    expect(mp3Preview.mediaDataUrl).toStartWith("data:audio/mpeg;base64,");

    const bin = join(root, "data.bin");
    writeFileSync(bin, Buffer.from([0x00, 0x01, 0x41, 0x42, 0x43, 0xff]));
    expect(looksBinary(new Uint8Array([0x00, 0x41]))).toBe(true);
    const binPreview = await previewFile(bin);
    expect(binPreview.kind).toBe("binary");
    expect(binPreview.hexLines?.[0]).toContain("00 01 41 42 43 ff");
    expect(binPreview.hexLines?.[0]).toContain("|..ABC.");

    const lines = formatHexLines(new Uint8Array([0x48, 0x69]), 16);
    expect(lines[0]).toStartWith("00000010");
  });

  test("saves text files, detects concurrent external modification, and allows force overwrite", async () => {
    const file = join(root, "edit.txt");
    writeFileSync(file, "v1");
    const initial = await previewFile(file);
    await saveTextFile(file, "v2", initial.mtimeMs);
    expect(readFileSync(file, "utf8")).toBe("v2");

    // Simulate external change 5 seconds later
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future);
    await expect(saveTextFile(file, "v3", initial.mtimeMs)).rejects.toThrow(/CONFLICT:/);

    // Explicit force save succeeds
    await saveTextFile(file, "v3", initial.mtimeMs, true);
    expect(readFileSync(file, "utf8")).toBe("v3");
  });
});
