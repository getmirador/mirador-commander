import { describe, expect, test } from "bun:test";
import { columnWidthsFrom, moveColumnEdge, renderedWidthsOf, savedColumnWidths } from "../commander/columns.ts";

const wide = { name: 300, ext: 54, size: 78, date: 118 };

describe("moveColumnEdge", () => {
  test("moves only the edge, between the two columns beside it", () => {
    expect(moveColumnEdge(wide, "size", 20)).toEqual({ name: 300, ext: 74, size: 58, date: 118 });
    expect(moveColumnEdge(wide, "size", -10)).toEqual({ name: 300, ext: 44, size: 88, date: 118 });
    expect(moveColumnEdge(wide, "ext", -40)).toEqual({ name: 260, ext: 94, size: 78, date: 118 });
  });

  test("pushes on into the next columns once one is at its minimum", () => {
    expect(moveColumnEdge(wide, "ext", 60)).toEqual({ name: 360, ext: 36, size: 48, date: 106 });
    expect(moveColumnEdge(wide, "date", -80)).toEqual({ name: 268, ext: 36, size: 48, date: 198 });
  });

  test("stops when every column ahead of the edge is at its minimum", () => {
    expect(moveColumnEdge(wide, "ext", 5000)).toEqual({ name: 418, ext: 36, size: 48, date: 48 });
    expect(moveColumnEdge(wide, "ext", -5000)).toEqual({ name: 90, ext: 264, size: 78, date: 118 });
  });

  test("leaves a column a small pane squeezed below its minimum as it is", () => {
    expect(moveColumnEdge({ name: 90, ext: 20, size: 60, date: 60 }, "ext", 10)).toEqual({ name: 100, ext: 20, size: 50, date: 60 });
  });

  test("gives back the same widths when nothing can move", () => {
    const squeezed = { name: 90, ext: 38, size: 38, date: 38 };
    expect(moveColumnEdge(squeezed, "ext", -10)).toBe(squeezed);
    expect(moveColumnEdge(wide, "ext", 0)).toBe(wide);
  });

  test("works without the Date column a narrow Commander hides", () => {
    const narrow = renderedWidthsOf("200px 44px 68px");
    expect(narrow).toEqual({ name: 200, ext: 44, size: 68 });
    expect(moveColumnEdge(narrow, "size", -5)).toEqual({ name: 200, ext: 39, size: 73 });
  });
});

test("columnWidthsFrom keeps only the widths a column can have", () => {
  expect(columnWidthsFrom(wide)).toEqual({ ext: 54, size: 78, date: 118 });
  expect(columnWidthsFrom({ ext: "54", size: Number.NaN, extra: 9 })).toEqual({});
  expect(columnWidthsFrom({ ext: 20, size: 60, date: 38 })).toEqual({ ext: 36, size: 60, date: 48 });
  expect(columnWidthsFrom(null)).toEqual({});
});

test("savedColumnWidths keeps a width the view didn't know, and empty widths reset them all", () => {
  expect(savedColumnWidths({ ext: 54, size: 98, date: 104 }, { ext: 80, size: 72 })).toEqual({ ext: 80, size: 72, date: 104 });
  expect(savedColumnWidths({ ext: 54, date: 104 }, {})).toEqual({});
});
