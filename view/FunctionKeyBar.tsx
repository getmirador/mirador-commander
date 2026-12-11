interface FunctionKeyBarProps {
  onView(): void;
  onEdit(): void;
  onCopy(): void;
  onMove(): void;
  onMkdir(): void;
  onDelete(): void;
  onPack(): void;
  onSearch(): void;
}

export function FunctionKeyBar({
  onView,
  onEdit,
  onCopy,
  onMove,
  onMkdir,
  onDelete,
  onPack,
  onSearch,
}: FunctionKeyBarProps) {
  return (
    <footer className="fkey-bar">
      <button type="button" className="fkey-btn" onClick={onView}>
        <span className="fkey-num">F3</span> View
      </button>
      <button type="button" className="fkey-btn" onClick={onEdit}>
        <span className="fkey-num">F4</span> Edit
      </button>
      <button type="button" className="fkey-btn" onClick={onCopy}>
        <span className="fkey-num">F5</span> Copy
      </button>
      <button type="button" className="fkey-btn" onClick={onMove}>
        <span className="fkey-num">F6</span> Move
      </button>
      <button type="button" className="fkey-btn" onClick={onMkdir}>
        <span className="fkey-num">F7</span> Mkdir
      </button>
      <button type="button" className="fkey-btn danger" onClick={onDelete}>
        <span className="fkey-num">F8</span> Delete
      </button>
      <button type="button" className="fkey-btn" onClick={onPack}>
        <span className="fkey-num">A+F5</span> Pack
      </button>
      <button type="button" className="fkey-btn" onClick={onSearch}>
        <span className="fkey-num">A+F7</span> Search
      </button>
    </footer>
  );
}
