import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatHexLines, looksBinary, previewFile, saveTextFile } from "../commander/preview.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "commander-preview-test-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("preview & edit", () => {
  test("previews text, markdown, and binary hex files", () => {
    const md = join(root, "README.md");
    writeFileSync(md, "# Hello\n\nWorld");
    const mdPreview = previewFile(md);
    expect(mdPreview.kind).toBe("markdown");
    expect(mdPreview.editable).toBe(true);

    const bin = join(root, "data.bin");
    writeFileSync(bin, Buffer.from([0x00, 0x01, 0x41, 0x42, 0x43, 0xff]));
    expect(looksBinary(new Uint8Array([0x00, 0x41]))).toBe(true);
    const binPreview = previewFile(bin);
    expect(binPreview.kind).toBe("binary");
    expect(binPreview.hexLines?.[0]).toContain("00 01 41 42 43 ff");
    expect(binPreview.hexLines?.[0]).toContain("|..ABC.");

    const lines = formatHexLines(new Uint8Array([0x48, 0x69]), 16);
    expect(lines[0]).toStartWith("00000010");
  });

  test("saves text files and detects concurrent external modification", () => {
    const file = join(root, "edit.txt");
    writeFileSync(file, "v1");
    const initial = previewFile(file);
    saveTextFile(file, "v2", initial.mtimeMs);
    expect(readFileSync(file, "utf8")).toBe("v2");

    // Simulate external change 5 seconds later
    const future = new Date(Date.now() + 5000);
    utimesSync(file, future, future);
    expect(() => saveTextFile(file, "v3", initial.mtimeMs)).toThrow(/changed on disk/);
  });
});
