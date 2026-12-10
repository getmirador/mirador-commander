import type { FileEntry } from "../commander/model.ts";

const S = { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export const FolderIcon = () => (
  <svg {...S} className="entry-icon icon-folder">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
  </svg>
);

export const ArchiveIcon = () => (
  <svg {...S} className="entry-icon icon-archive">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M12 4v16M10 8h4M10 12h4M10 16h4" />
  </svg>
);

export const FileIcon = () => (
  <svg {...S} className="entry-icon icon-file">
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" />
    <path d="M14 3v6h6" />
  </svg>
);

export const ImageIcon = () => (
  <svg {...S} className="entry-icon icon-image">
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <circle cx="8.5" cy="9.5" r="1.5" />
    <path d="M21 15l-5-5L5 20" />
  </svg>
);

export const CodeIcon = () => (
  <svg {...S} className="entry-icon icon-code">
    <polyline points="8 7 3 12 8 17" />
    <polyline points="16 7 21 12 16 17" />
    <line x1="14" y1="5" x2="10" y2="19" />
  </svg>
);

export const SymlinkIcon = () => (
  <svg {...S} className="entry-icon icon-symlink">
    <path d="M10 14L20 4M15 4h5v5" />
    <path d="M19 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5" />
  </svg>
);

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"]);
const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java", "kt", "c", "h", "cpp", "hpp",
  "cs", "swift", "rb", "php", "sh", "zsh", "bash", "json", "yaml", "yml", "toml", "css", "html", "sql",
]);

export function EntryIcon({ entry }: { entry: FileEntry }) {
  if (entry.isDir) return <FolderIcon />;
  if (entry.isSymlink) return <SymlinkIcon />;
  if (entry.isArchive) return <ArchiveIcon />;
  if (IMAGE_EXTS.has(entry.ext)) return <ImageIcon />;
  if (CODE_EXTS.has(entry.ext)) return <CodeIcon />;
  return <FileIcon />;
}

export const ArrowLeftIcon = () => (
  <svg {...S}><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
);

export const ArrowRightIcon = () => (
  <svg {...S}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
);

export const ArrowUpIcon = () => (
  <svg {...S}><path d="M12 19V5M5 12l7-7 7 7" /></svg>
);

export const HomeIcon = () => (
  <svg {...S}><path d="M3 10.5L12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" /></svg>
);

export const SwapIcon = () => (
  <svg {...S}><path d="M7 16l-4-4 4-4M3 12h18M17 8l4 4-4 4" /></svg>
);

export const CompareIcon = () => (
  <svg {...S}><rect x="3" y="4" width="7" height="16" rx="1" /><rect x="14" y="4" width="7" height="16" rx="1" /></svg>
);

export const SearchIcon = () => (
  <svg {...S}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.35-4.35" /></svg>
);

export const StarIcon = () => (
  <svg {...S}><polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.7 5.8 21 7 14.1 2 9.3 8.9 8.3 12 2" /></svg>
);

export const RefreshIcon = () => (
  <svg {...S}><path d="M21 12a9 9 0 1 1-2.64-6.36" /><polyline points="21 3 21 9 15 9" /></svg>
);

export const EyeIcon = () => (
  <svg {...S}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" /><circle cx="12" cy="12" r="3" /></svg>
);

export const FilterIcon = () => (
  <svg {...S}><polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3" /></svg>
);

export const ChatIcon = () => (
  <svg {...S}><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z" /></svg>
);

export const PlusIcon = () => (
  <svg {...S}><path d="M12 5v14M5 12h14" /></svg>
);

export const CloseIcon = () => (
  <svg {...S}><path d="M18 6L6 18M6 6l12 12" /></svg>
);
