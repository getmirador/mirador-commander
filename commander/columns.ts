const PANE_COLUMNS = ["name", "ext", "size", "date"] as const;
type PaneColumn = (typeof PANE_COLUMNS)[number];

export const SIZED_COLUMNS = ["ext", "size", "date"] as const;
export type SizedColumn = (typeof SIZED_COLUMNS)[number];

/** Widths in px chosen by the user. A column without one keeps the stylesheet's default, and Name takes the space that is left. */
export type ColumnWidths = Partial<Record<SizedColumn, number>>;

/** Widths in px as drawn. A narrow Commander has no Date column. */
export type RenderedWidths = Partial<Record<PaneColumn, number>>;

const MIN_WIDTHS: Record<PaneColumn, number> = { name: 90, ext: 36, size: 48, date: 48 };

export function renderedWidthsOf(gridTemplateColumns: string): RenderedWidths {
  return Object.fromEntries(gridTemplateColumns.split(" ").map((track, index) => [PANE_COLUMNS[index]!, parseFloat(track)]));
}

/** Moves the left edge of a column: the column the edge moves away from grows, and the ones ahead of it shrink in turn to their minimum. Returns `rendered` itself when nothing can move. */
export function moveColumnEdge(rendered: RenderedWidths, column: SizedColumn, distance: number): RenderedWidths {
  const shown = PANE_COLUMNS.filter((name) => rendered[name] !== undefined);
  const edge = shown.indexOf(column);
  const movesRight = distance > 0;
  const growing = movesRight ? shown[edge - 1]! : column;
  const shrinking = movesRight ? shown.slice(edge) : shown.slice(0, edge).reverse();

  const next = { ...rendered };
  let freed = 0;
  for (const name of shrinking) {
    const spare = Math.max(0, rendered[name]! - MIN_WIDTHS[name]);
    const given = Math.min(spare, Math.abs(distance) - freed);
    next[name] = rendered[name]! - given;
    freed += given;
  }
  if (freed === 0) return rendered;
  next[growing] = rendered[growing]! + freed;
  return next;
}

/** The widths in `raw` that can be kept, none below its column's minimum: a small pane draws columns narrower than that. */
export function columnWidthsFrom(raw: unknown): ColumnWidths {
  if (!raw || typeof raw !== "object") return {};
  const widths = raw as Record<string, unknown>;
  return Object.fromEntries(
    SIZED_COLUMNS.map((name) => [name, widths[name]] as const)
      .filter((entry): entry is [SizedColumn, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]))
      .map(([name, width]) => [name, Math.max(MIN_WIDTHS[name], width)]),
  );
}

/** Empty widths reset every column. Others keep the saved width of a column they don't name, as a narrow Commander doesn't know Date's. */
export function savedColumnWidths(saved: ColumnWidths, sent: ColumnWidths): ColumnWidths {
  return Object.keys(sent).length === 0 ? {} : { ...saved, ...columnWidthsFrom(sent) };
}
