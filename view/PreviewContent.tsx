import { useEffect, useMemo, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PreviewData } from "../commander/model.ts";
import { formatSize } from "./bridge.ts";
import { AudioIcon, ExternalLinkIcon, VideoIcon } from "./icons.tsx";

/**
 * Renders sanitized HTML inside an isolated Shadow DOM root so document styles apply faithfully
 * without bleeding into Commander's chrome, and inline `<audio>` / `<video>` / `<img>` elements work.
 */
function HtmlShadowPreview({ html }: { html: string }) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const baseCss = `
      :host {
        display: block;
        width: 100%;
        min-height: 100%;
        background: #ffffff;
        color: #181b20;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
        font-size: 14px;
        line-height: 1.5;
        box-sizing: border-box;
      }
      .html-doc-body {
        padding: 16px 20px;
        overflow-wrap: break-word;
      }
      img, video, audio {
        max-width: 100%;
      }
      table {
        max-width: 100%;
      }
    `;
    shadow.innerHTML = `<style>${baseCss}</style>${html}`;

    const onClick = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const link = target?.closest?.("a");
      if (!link) return;
      const href = link.getAttribute("href");
      if (!href || href.startsWith("#")) return;
      e.preventDefault();
      if (/^https?:\/\//i.test(href)) {
        window.mirador.openLink(href);
      }
    };
    shadow.addEventListener("click", onClick);
    return () => {
      shadow.removeEventListener("click", onClick);
    };
  }, [html]);

  return <div ref={hostRef} className="html-preview-host" />;
}

function HighlightedCode({
  text,
  query,
  activeOrdinal,
  wrap,
}: {
  text: string;
  query: string;
  activeOrdinal: number;
  wrap: boolean;
}) {
  const preRef = useRef<HTMLPreElement>(null);

  const parts = useMemo(() => {
    const q = query.trim();
    if (!q) return null;
    const lowerText = text.toLowerCase();
    const lowerQ = q.toLowerCase();
    const segments: { text: string; matchIdx: number | null }[] = [];
    let pos = 0;
    let count = 0;
    const MAX_HIGHLIGHTS = 1000;
    while (pos < text.length && count < MAX_HIGHLIGHTS) {
      const hit = lowerText.indexOf(lowerQ, pos);
      if (hit === -1) break;
      if (hit > pos) segments.push({ text: text.slice(pos, hit), matchIdx: null });
      segments.push({ text: text.slice(hit, hit + q.length), matchIdx: count });
      count++;
      pos = hit + q.length;
    }
    if (pos < text.length) segments.push({ text: text.slice(pos), matchIdx: null });
    return segments;
  }, [text, query]);

  useEffect(() => {
    if (!query.trim()) return;
    const mark = preRef.current?.querySelector<HTMLElement>(`mark[data-match-idx="${activeOrdinal}"]`);
    mark?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [query, activeOrdinal]);

  return (
    <pre ref={preRef} className={`code-pre ${wrap ? "wrap" : ""}`}>
      {parts
        ? parts.map((seg, i) =>
            seg.matchIdx === null ? (
              seg.text
            ) : (
              <mark
                key={i}
                data-match-idx={seg.matchIdx}
                className={seg.matchIdx === activeOrdinal ? "find-mark current" : "find-mark"}
              >
                {seg.text}
              </mark>
            ),
          )
        : text}
    </pre>
  );
}

export function countFindMatches(text: string | undefined, query: string): number {
  const q = query.trim();
  if (!text || !q) return 0;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  let count = 0;
  let pos = 0;
  while (count < 1000) {
    const hit = lowerText.indexOf(lowerQ, pos);
    if (hit === -1) break;
    count++;
    pos = hit + q.length;
  }
  return count;
}

export interface PreviewContentProps {
  data: PreviewData;
  rendered: boolean;
  wrap?: boolean;
  findQuery?: string;
  findOrdinal?: number;
  onHexOffsetChange?(offset: number): void;
  onOpenExternal?(): void;
}

export function PreviewContent({
  data,
  rendered,
  wrap = false,
  findQuery = "",
  findOrdinal = 0,
  onHexOffsetChange,
  onOpenExternal,
}: PreviewContentProps) {
  const lineNumberText = useMemo(() => {
    if (data.text === undefined) return "";
    const count = data.text.split("\n").length;
    const nums = new Array<string>(count);
    for (let i = 0; i < count; i++) nums[i] = String(i + 1);
    return nums.join("\n");
  }, [data.text]);

  if (data.kind === "image" && data.imageDataUrl) {
    return (
      <div className="image-preview">
        <img src={data.imageDataUrl} alt={data.name} />
      </div>
    );
  }

  if (data.kind === "audio") {
    return (
      <div className="media-preview">
        <div className="media-card">
          <div className="media-card-icon">
            <AudioIcon />
          </div>
          <div className="media-card-name">{data.name}</div>
          <div className="media-card-meta">
            {data.mediaMime ?? "Audio"} · {formatSize(data.size)}
          </div>
          {data.mediaTooLarge ? (
            <div className="media-too-large">
              <p>Audio file is larger than 25 MB for inline preview.</p>
              {onOpenExternal && !data.inArchive && (
                <button type="button" className="btn btn-primary" onClick={onOpenExternal}>
                  <ExternalLinkIcon />
                  <span>Open in OS</span>
                </button>
              )}
            </div>
          ) : (
            data.mediaDataUrl && (
              <audio className="media-audio" controls preload="metadata" src={data.mediaDataUrl} />
            )
          )}
        </div>
      </div>
    );
  }

  if (data.kind === "video") {
    return (
      <div className="media-preview">
        {data.mediaTooLarge ? (
          <div className="media-card">
            <div className="media-card-icon">
              <VideoIcon />
            </div>
            <div className="media-card-name">{data.name}</div>
            <div className="media-card-meta">
              {data.mediaMime ?? "Video"} · {formatSize(data.size)}
            </div>
            <div className="media-too-large">
              <p>Video file is larger than 25 MB for inline preview.</p>
              {onOpenExternal && !data.inArchive && (
                <button type="button" className="btn btn-primary" onClick={onOpenExternal}>
                  <ExternalLinkIcon />
                  <span>Open in OS</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          data.mediaDataUrl && (
            <video className="media-video" controls preload="metadata" src={data.mediaDataUrl} />
          )
        )}
      </div>
    );
  }

  if (data.kind === "binary" && data.hexLines) {
    const offset = data.hexOffset ?? 0;
    const total = data.hexTotalBytes ?? 0;
    return (
      <div className="hex-viewer">
        <div className="hex-bar">
          <span>
            Bytes {offset}–{Math.min(offset + 4096, total)} of {formatSize(total)}
          </span>
          {onHexOffsetChange && (
            <div className="hex-nav">
              <button
                type="button"
                className="btn btn-sm"
                disabled={offset === 0}
                onClick={() => onHexOffsetChange(Math.max(0, offset - 4096))}
              >
                Prev 4 KB
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={offset + 4096 >= total}
                onClick={() => onHexOffsetChange(offset + 4096)}
              >
                Next 4 KB
              </button>
            </div>
          )}
        </div>
        <pre className="hex-pre">{data.hexLines.join("\n")}</pre>
      </div>
    );
  }

  if (data.kind === "html" && rendered && data.renderedHtml !== undefined) {
    return (
      <div className="html-preview-scroll">
        <HtmlShadowPreview html={data.renderedHtml} />
      </div>
    );
  }

  if (data.kind === "markdown" && rendered && data.text !== undefined) {
    return (
      <div className="markdown-preview">
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => (
              <a
                href={href}
                onClick={(e) => {
                  if (href && /^https?:\/\//i.test(href)) {
                    e.preventDefault();
                    window.mirador.openLink(href);
                  }
                }}
              >
                {children}
              </a>
            ),
          }}
        >
          {data.text}
        </Markdown>
      </div>
    );
  }

  if (data.text !== undefined) {
    return (
      <div className="code-viewer">
        {data.truncated && <div className="viewer-banner">Showing the first 512 KB of {formatSize(data.size)}.</div>}
        <div className={`code-lines ${wrap ? "wrapped" : ""}`}>
          {!wrap && (
            <pre className="line-numbers" aria-hidden="true">
              {lineNumberText}
            </pre>
          )}
          <HighlightedCode text={data.text} query={findQuery} activeOrdinal={findOrdinal} wrap={wrap} />
        </div>
      </div>
    );
  }

  return <div className="pane-empty">Nothing to preview.</div>;
}
