const INDENT = "  ";

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function nextNonWhitespaceIndex(text: string, from: number): number {
  let i = from;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
}

function closingStringQuoteIndex(text: string, openingQuote: number): number {
  let i = openingQuote + 1;
  while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
  return i;
}

/**
 * Pretty-prints JSON by re-indenting its source rather than through JSON.parse/stringify,
 * which would round large numbers, rewrite `1.0` as `1` and move integer-like keys first.
 * Returns null when the text isn't valid JSON (including a file cut short by the viewer's size limit).
 */
export function formatJson(text: string): string | null {
  if (!isValidJson(text)) return null;
  const parts: string[] = [];
  let depth = 0;
  const newline = () => "\n" + INDENT.repeat(depth);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      const end = closingStringQuoteIndex(text, i);
      parts.push(text.slice(i, end + 1));
      i = end;
    } else if (ch === "{" || ch === "[") {
      const closer = ch === "{" ? "}" : "]";
      const next = nextNonWhitespaceIndex(text, i + 1);
      if (text[next] === closer) {
        parts.push(ch + closer);
        i = next;
      } else {
        depth++;
        parts.push(ch + newline());
      }
    } else if (ch === "}" || ch === "]") {
      depth--;
      parts.push(newline() + ch);
    } else if (ch === ",") {
      parts.push("," + newline());
    } else if (ch === ":") {
      parts.push(": ");
    } else if (!/\s/.test(ch)) {
      parts.push(ch);
    }
  }
  return parts.join("") + "\n";
}
