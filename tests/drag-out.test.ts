import { describe, expect, test } from "bun:test";
import { canUseNativeFileDrag, localBasenameOf, matchesNativeDragDrop } from "../view/drag-out.ts";

describe("native file drag-out helpers", () => {
  test("extracts basenames across both POSIX and Windows separators", () => {
    expect(localBasenameOf("/work/docs/report.pdf")).toBe("report.pdf");
    expect(localBasenameOf("C:\\work\\docs\\report.pdf")).toBe("report.pdf");
    expect(localBasenameOf("C:\\work\\folder\\")).toBe("folder");
    expect(localBasenameOf("\\\\server\\share\\file.txt")).toBe("file.txt");
  });

  test("uses native file drag only when the bridge provides startFileDrag and every path is a local disk path", () => {
    const bridge = { startFileDrag() {} };
    expect(canUseNativeFileDrag(["/tmp/report.pdf", "/tmp/folder"], bridge)).toBe(true);
    expect(canUseNativeFileDrag(["C:\\work\\report.pdf"], bridge)).toBe(true);
    expect(canUseNativeFileDrag(["/tmp/report.pdf"], {})).toBe(false);
    expect(canUseNativeFileDrag(["/tmp/report.pdf"], undefined)).toBe(false);
    expect(canUseNativeFileDrag([], bridge)).toBe(false);
    expect(canUseNativeFileDrag(["/tmp/archive.zip::inner/readme.txt"], bridge)).toBe(false);
    expect(canUseNativeFileDrag(["/tmp/a.txt", "/tmp/archive.zip::b.txt"], bridge)).toBe(false);
  });

  test("matches an internal drop only when the Files payload matches the active native drag's basenames", () => {
    const posixRecord = { paneId: "left" as const, paths: ["/work/docs/report.pdf", "/work/src/index.ts"], hasDirectory: false };
    const winRecord = { paneId: "left" as const, paths: ["C:\\work\\docs\\report.pdf", "C:\\work\\src\\index.ts"], hasDirectory: false };
    const dirRecord = { paneId: "left" as const, paths: ["/work/docs"], hasDirectory: true };

    const matching = {
      types: ["Files"],
      files: [{ name: "index.ts" }, { name: "report.pdf" }] as unknown as FileList,
    };
    expect(matchesNativeDragDrop(matching, posixRecord)).toBe(true);
    expect(matchesNativeDragDrop(matching, winRecord)).toBe(true);

    const differentFileFromFinder = {
      types: ["Files"],
      files: [{ name: "photo.png" }, { name: "report.pdf" }] as unknown as FileList,
    };
    expect(matchesNativeDragDrop(differentFileFromFinder, posixRecord)).toBe(false);

    const differentCount = {
      types: ["Files"],
      files: [{ name: "report.pdf" }] as unknown as FileList,
    };
    expect(matchesNativeDragDrop(differentCount, posixRecord)).toBe(false);

    const nonFileDrop = {
      types: ["text/plain"],
      files: [] as unknown as FileList,
    };
    expect(matchesNativeDragDrop(nonFileDrop, posixRecord)).toBe(false);

    const emptyFilesDrop = {
      types: ["Files"],
      files: [] as unknown as FileList,
    };
    expect(matchesNativeDragDrop(emptyFilesDrop, posixRecord)).toBe(false);
    expect(matchesNativeDragDrop(emptyFilesDrop, dirRecord)).toBe(true);
    expect(matchesNativeDragDrop(matching, null)).toBe(false);
  });
});
