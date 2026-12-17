import { describe, expect, test } from "bun:test";
import { formatJson } from "../view/json-format.ts";

describe("formatJson", () => {
  test("indents nested objects and arrays by two spaces", () => {
    expect(formatJson('{"version":4,"outputs":{"ids":[1,2]},"ok":true,"none":null}')).toBe(
      [
        "{",
        '  "version": 4,',
        '  "outputs": {',
        '    "ids": [',
        "      1,",
        "      2",
        "    ]",
        "  },",
        '  "ok": true,',
        '  "none": null',
        "}",
        "",
      ].join("\n"),
    );
  });

  test("keeps empty objects and arrays on one line", () => {
    expect(formatJson('{"a":{},"b":[ ],"c":[{}]}')).toBe('{\n  "a": {},\n  "b": [],\n  "c": [\n    {}\n  ]\n}\n');
  });

  test("leaves strings untouched, including escaped quotes and structural characters", () => {
    expect(formatJson('{"s":"a, b: {c} [d] \\"e\\" \\\\","t":"  spaced  "}')).toBe(
      '{\n  "s": "a, b: {c} [d] \\"e\\" \\\\",\n  "t": "  spaced  "\n}\n',
    );
  });

  test("keeps numbers and key order as written", () => {
    expect(formatJson('{"b":12345678901234567890,"2":1.0,"1":1e5}')).toBe(
      '{\n  "b": 12345678901234567890,\n  "2": 1.0,\n  "1": 1e5\n}\n',
    );
  });

  test("re-indents already formatted JSON the same way", () => {
    const formatted = formatJson('{"a":[1,{"b":2}]}')!;
    expect(formatJson(formatted.replace(/\n/g, "\r\n").replace(/  /g, "\t"))).toBe(formatted);
  });

  test("keeps duplicate keys", () => {
    expect(formatJson('{"a":1,"a":2}')).toBe('{\n  "a": 1,\n  "a": 2\n}\n');
  });

  test("formats top-level scalars, strings, arrays and empty containers", () => {
    expect(formatJson(" 42 ")).toBe("42\n");
    expect(formatJson('"hello, {world}"')).toBe('"hello, {world}"\n');
    expect(formatJson("[1,2]")).toBe("[\n  1,\n  2\n]\n");
    expect(formatJson("{}")).toBe("{}\n");
    expect(formatJson("[ ]")).toBe("[]\n");
  });

  test("returns null for invalid or cut-short JSON", () => {
    expect(formatJson('{"a":1,')).toBeNull();
    expect(formatJson('{"a": 1 // comment\n}')).toBeNull();
    expect(formatJson("")).toBeNull();
  });
});
