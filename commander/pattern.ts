/**
 * Matches filenames against Total Commander-style wildcard patterns such as `*.ts;*.tsx`, `test_?.json`, or `*.ts | *.test.ts`.
 * Multiple patterns can be separated by semicolons or whitespace. Patterns after `|` or prefixed with `!` exclude matches.
 */
export function globToRegExp(pattern: string, caseSensitive = false): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, caseSensitive ? "" : "i");
}

export function splitPatterns(raw: string): { include: string[]; exclude: string[] } {
  const [incPart, ...excParts] = raw.split("|");
  const parseList = (text: string) =>
    text
      .split(/[;\s]+/)
      .map((token) => token.trim())
      .filter(Boolean);

  const include: string[] = [];
  const exclude: string[] = [];

  for (const token of parseList(incPart ?? "")) {
    if (token.startsWith("!") && token.length > 1) exclude.push(token.slice(1));
    else include.push(token);
  }
  for (const part of excParts) {
    for (const token of parseList(part)) {
      exclude.push(token.startsWith("!") ? token.slice(1) : token);
    }
  }
  return { include, exclude };
}

export function matchesPattern(name: string, rawPattern: string, caseSensitive = false): boolean {
  const trimmed = rawPattern.trim();
  if (!trimmed || trimmed === "*" || trimmed === "*.*") return true;
  const { include, exclude } = splitPatterns(trimmed);
  if (exclude.some((pat) => globToRegExp(pat, caseSensitive).test(name))) return false;
  if (include.length === 0) return true;
  return include.some((pat) => globToRegExp(pat, caseSensitive).test(name));
}
