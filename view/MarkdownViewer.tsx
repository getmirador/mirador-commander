import { Children, isValidElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { resolveRelativePath } from "./bridge.ts";

export interface MarkdownHeading {
  level: number;
  text: string;
  id: string;
}

export interface FrontmatterEntry {
  key: string;
  value: string;
}

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "section";
}

export function parseFrontmatter(raw: string): { entries: FrontmatterEntry[]; body: string } {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) return { entries: [], body: raw };
  const yamlBlock = match[1]!;
  const entries: FrontmatterEntry[] = [];
  for (const line of yamlBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const kv = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (kv) {
      const value = kv[2]!.trim().replace(/^["'](.*)["']$/, "$1");
      entries.push({ key: kv[1]!, value });
    } else if (entries.length > 0 && (line.startsWith("  ") || line.startsWith("\t") || trimmed.startsWith("- "))) {
      const prev = entries[entries.length - 1]!;
      const piece = trimmed.startsWith("- ") ? trimmed.slice(2).trim() : trimmed;
      prev.value = prev.value ? `${prev.value}, ${piece}` : piece;
    }
  }
  return { entries, body: raw.slice(match[0].length) };
}

export function extractMarkdownHeadings(body: string): MarkdownHeading[] {
  const headings: MarkdownHeading[] = [];
  const counts = new Map<string, number>();
  let inFence = false;
  let fenceChar = "";

  for (const line of body.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const hMatch = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!hMatch) continue;
    const level = hMatch[1]!.length;
    const text = hMatch[2]!.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[`*_~]/g, "").trim();
    const base = slugifyHeading(text);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen}`;
    headings.push({ level, text, id });
  }
  return headings;
}

export function markdownStats(raw: string): { words: number; minutes: number } {
  const { body } = parseFrontmatter(raw);
  const plain = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[#>*_~\[\]()!|-]/g, " ");
  const words = plain.trim() ? plain.trim().split(/\s+/).length : 0;
  const minutes = Math.max(1, Math.round(words / 220));
  return { words, minutes };
}

function textOfNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOfNode).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOfNode(node.props.children);
  return "";
}

// Lightweight zero-dependency syntax tokenizer for fenced code blocks.
type TokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "key";
interface CodeToken {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "default", "def", "del",
  "do", "elif", "else", "enum", "export", "extends", "false", "finally", "fn", "for", "from", "func",
  "function", "if", "impl", "import", "in", "interface", "let", "match", "mut", "new", "nil", "none",
  "None", "null", "package", "private", "pub", "public", "return", "self", "static", "struct", "super",
  "switch", "this", "throw", "trait", "true", "True", "False", "try", "type", "typeof", "undefined",
  "use", "var", "void", "while", "with", "yield", "SELECT", "FROM", "WHERE", "INSERT", "UPDATE",
  "DELETE", "CREATE", "TABLE", "JOIN", "ON", "GROUP", "ORDER", "BY", "LIMIT", "AND", "OR", "NOT",
  "echo", "fi", "then", "done", "esac", "local", "set",
]);

function tokenizeCode(code: string, lang: string): CodeToken[] {
  const lowerLang = lang.toLowerCase();
  const isJson = lowerLang === "json" || lowerLang === "jsonc";
  const isHashComment = ["py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "rb", "ruby"].includes(lowerLang);

  const pattern = isHashComment
    ? /(#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  const tokens: CodeToken[] = [];
  let lastIndex = 0;
  for (const match of code.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) tokens.push({ kind: "plain", text: code.slice(lastIndex, idx) });
    const text = match[0];
    let kind: TokenKind = "plain";
    if (text.startsWith("//") || text.startsWith("/*") || (isHashComment && text.startsWith("#"))) {
      kind = "comment";
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      const after = code.slice(idx + text.length);
      kind = isJson && /^\s*:/.test(after) ? "key" : "string";
    } else if (/^\d/.test(text)) {
      kind = "number";
    } else if (KEYWORDS.has(text)) {
      kind = "keyword";
    }
    tokens.push({ kind, text });
    lastIndex = idx + text.length;
  }
  if (lastIndex < code.length) tokens.push({ kind: "plain", text: code.slice(lastIndex) });
  return tokens;
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  const tokens = useMemo(() => (code.length <= 40000 ? tokenizeCode(code, lang) : null), [code, lang]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  return (
    <div className="md-code-block">
      <div className="md-code-header">
        <span className="md-code-lang">{lang || "text"}</span>
        <button type="button" className="md-code-copy" onClick={() => void handleCopy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="md-code-pre">
        <code>
          {tokens
            ? tokens.map((tok, i) =>
                tok.kind === "plain" ? (
                  tok.text
                ) : (
                  <span key={i} className={`tok-${tok.kind}`}>
                    {tok.text}
                  </span>
                ),
              )
            : code}
        </code>
      </pre>
    </div>
  );
}

const ALERT_META: Record<string, { label: string; kind: string }> = {
  NOTE: { label: "Note", kind: "note" },
  TIP: { label: "Tip", kind: "tip" },
  IMPORTANT: { label: "Important", kind: "important" },
  WARNING: { label: "Warning", kind: "warning" },
  CAUTION: { label: "Caution", kind: "caution" },
};

function renderCalloutOrQuote(children: ReactNode) {
  const childArray = Children.toArray(children).filter((c) => !(typeof c === "string" && !c.trim()));
  const first = childArray[0];
  if (isValidElement<{ children?: ReactNode }>(first)) {
    const firstText = textOfNode(first.props.children).trim();
    const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*\n?([\s\S]*))?$/i.exec(firstText);
    if (match) {
      const meta = ALERT_META[match[1]!.toUpperCase()]!;
      const restOfFirst = match[2]?.trim();
      const restChildren = childArray.slice(1);
      return (
        <div className={`md-callout md-callout-${meta.kind}`} role="note">
          <div className="md-callout-title">{meta.label}</div>
          <div className="md-callout-body">
            {restOfFirst && <p>{restOfFirst}</p>}
            {restChildren}
          </div>
        </div>
      );
    }
  }
  return <blockquote>{children}</blockquote>;
}

export interface MarkdownViewerProps {
  text: string;
  filePath: string;
  localImages?: Record<string, string>;
  showOutline?: boolean;
  compact?: boolean;
  onOpenRelativePath?(targetPath: string): void;
}

export function MarkdownViewer({
  text,
  filePath,
  localImages,
  showOutline = false,
  compact = false,
  onOpenRelativePath,
}: MarkdownViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [frontmatterOpen, setFrontmatterOpen] = useState(true);

  const { entries: frontmatter, body } = useMemo(() => parseFrontmatter(text), [text]);
  const headings = useMemo(() => extractMarkdownHeadings(body), [body]);
  const outlineVisible = showOutline && headings.length > 0;

  useEffect(() => {
    setActiveHeadingId(headings[0]?.id ?? null);
  }, [headings]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !outlineVisible) return;
    const onScroll = () => {
      const top = scroller.scrollTop + 28;
      let current = headings[0]?.id ?? null;
      for (const h of headings) {
        const el = scroller.querySelector<HTMLElement>(`[id="${CSS.escape(h.id)}"]`);
        if (el && el.offsetTop <= top) current = h.id;
      }
      setActiveHeadingId(current);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [headings, outlineVisible]);

  const jumpToHeading = (id: string) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const el = scroller.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveHeadingId(id);
    }
  };

  // Track slug deduplication during each render pass so ids match `extractMarkdownHeadings`.
  const renderSlugCounts = new Map<string, number>();
  const nextHeadingId = (children: ReactNode) => {
    const base = slugifyHeading(textOfNode(children));
    const seen = renderSlugCounts.get(base) ?? 0;
    renderSlugCounts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen}`;
  };

  return (
    <div className={`md-viewer-layout ${outlineVisible ? "with-outline" : ""}`}>
      {outlineVisible && (
        <aside className="md-outline" aria-label="Document outline">
          <div className="md-outline-title">Outline</div>
          <nav className="md-outline-list">
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                className={`md-outline-item level-${h.level} ${activeHeadingId === h.id ? "active" : ""}`}
                title={h.text}
                onClick={() => jumpToHeading(h.id)}
              >
                {h.text}
              </button>
            ))}
          </nav>
        </aside>
      )}

      <div ref={scrollRef} className={`markdown-preview ${compact ? "compact" : ""}`}>
        <article className="md-article">
          {frontmatter.length > 0 && (
            <div className="md-frontmatter">
              <button
                type="button"
                className="md-frontmatter-toggle"
                onClick={() => setFrontmatterOpen((prev) => !prev)}
              >
                <span>Frontmatter ({frontmatter.length})</span>
                <span>{frontmatterOpen ? "▾" : "▸"}</span>
              </button>
              {frontmatterOpen && (
                <dl className="md-frontmatter-grid">
                  {frontmatter.map((item) => (
                    <div key={item.key} className="md-frontmatter-row">
                      <dt>{item.key}</dt>
                      <dd>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}

          <Markdown
            remarkPlugins={[remarkGfm]}
            components={{
              h1: ({ children }) => <h1 id={nextHeadingId(children)}>{children}</h1>,
              h2: ({ children }) => <h2 id={nextHeadingId(children)}>{children}</h2>,
              h3: ({ children }) => <h3 id={nextHeadingId(children)}>{children}</h3>,
              h4: ({ children }) => <h4 id={nextHeadingId(children)}>{children}</h4>,
              h5: ({ children }) => <h5 id={nextHeadingId(children)}>{children}</h5>,
              h6: ({ children }) => <h6 id={nextHeadingId(children)}>{children}</h6>,
              pre: ({ children }) => {
                const child = Children.toArray(children)[0];
                if (isValidElement<{ className?: string; children?: ReactNode }>(child)) {
                  const match = /language-([^\s]+)/.exec(child.props.className ?? "");
                  const lang = match?.[1] ?? "";
                  const code = textOfNode(child.props.children).replace(/\n$/, "");
                  return <CodeBlock code={code} lang={lang} />;
                }
                return <pre>{children}</pre>;
              },
              blockquote: ({ children }) => renderCalloutOrQuote(children),
              table: ({ children }) => (
                <div className="md-table-wrap">
                  <table>{children}</table>
                </div>
              ),
              img: ({ src, alt, title }) => {
                const resolvedSrc = src ? (localImages?.[src] ?? src) : undefined;
                return <img src={resolvedSrc} alt={alt ?? ""} title={title} loading="lazy" />;
              },
              a: ({ href, children }) => (
                <a
                  href={href}
                  onClick={(e) => {
                    if (!href) return;
                    if (href.startsWith("#")) {
                      e.preventDefault();
                      jumpToHeading(slugifyHeading(decodeURIComponent(href.slice(1))));
                      return;
                    }
                    if (/^https?:\/\//i.test(href)) {
                      e.preventDefault();
                      window.mirador.openLink(href);
                      return;
                    }
                    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) && onOpenRelativePath) {
                      const target = resolveRelativePath(filePath, href);
                      if (target) {
                        e.preventDefault();
                        onOpenRelativePath(target);
                      }
                    }
                  }}
                >
                  {children}
                </a>
              ),
            }}
          >
            {body}
          </Markdown>
        </article>
      </div>
    </div>
  );
}
