import { describe, expect, test } from "bun:test";
import { matchesPattern } from "../commander/pattern.ts";

describe("matchesPattern", () => {
  test("matches wildcards and single-char ?", () => {
    expect(matchesPattern("app.ts", "*.ts")).toBe(true);
    expect(matchesPattern("app.tsx", "*.ts")).toBe(false);
    expect(matchesPattern("file1.txt", "file?.txt")).toBe(true);
    expect(matchesPattern("file10.txt", "file?.txt")).toBe(false);
  });

  test("supports semicolon-separated multiple patterns and exclusions", () => {
    expect(matchesPattern("index.tsx", "*.ts;*.tsx")).toBe(true);
    expect(matchesPattern("style.css", "*.ts;*.tsx")).toBe(false);
    expect(matchesPattern("app.test.ts", "*.ts | *.test.ts")).toBe(false);
    expect(matchesPattern("app.ts", "*.ts | *.test.ts")).toBe(true);
  });

  test("respects case sensitivity", () => {
    expect(matchesPattern("README.MD", "*.md", false)).toBe(true);
    expect(matchesPattern("README.MD", "*.md", true)).toBe(false);
  });
});
