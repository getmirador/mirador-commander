import { useRef } from "react";
import { columnWidthsFrom, moveColumnEdge, renderedWidthsOf, type ColumnWidths, type RenderedWidths, type SizedColumn } from "../commander/columns.ts";

export interface ColumnEdgeProps {
  column: SizedColumn;
  columnWidths: ColumnWidths;
  onResize(widths: ColumnWidths): void;
  onResized(widths: ColumnWidths): void;
  onReset(): void;
}

interface EdgeDrag {
  startX: number;
  startWidths: RenderedWidths;
  widths: ColumnWidths | null;
}

export function ColumnEdge({ column, columnWidths, onResize, onResized, onReset }: ColumnEdgeProps) {
  const dragRef = useRef<EdgeDrag | null>(null);

  const finishDrag = () => {
    const widths = dragRef.current?.widths;
    dragRef.current = null;
    if (widths) onResized(widths);
  };

  return (
    <div
      className={`col-edge col-${column}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${column} column`}
      title="Drag to resize, double-click to reset all columns"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const header = getComputedStyle(e.currentTarget.parentElement!);
        dragRef.current = { startX: e.clientX, startWidths: renderedWidthsOf(header.gridTemplateColumns), widths: null };
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (!drag) return;
        const moved = moveColumnEdge(drag.startWidths, column, Math.round(e.clientX - drag.startX));
        if (moved === drag.startWidths && !drag.widths) return;
        drag.widths = { ...columnWidths, ...columnWidthsFrom(moved) };
        onResize(drag.widths);
      }}
      onPointerUp={finishDrag}
      onLostPointerCapture={finishDrag}
      onDoubleClick={onReset}
    />
  );
}
