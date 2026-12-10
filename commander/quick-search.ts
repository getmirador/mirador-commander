import type { FileEntry } from "./model.ts";

export interface QuickSearchMatch {
  /** Index inside `entries` (excluding any `..` parent row). */
  entryIndex: number;
  /** All matching entry indices in display order (prefix matches first, else substring matches). */
  matches: number[];
  /** 0-based position of `entryIndex` within `matches`. */
  matchOrdinal: number;
}

/**
 * Finds matching entries for Total Commander Quick Search (type-to-jump).
 * Prefers case-insensitive prefix matches; falls back to substring matches if no prefix matches.
 */
export function findQuickSearchMatches(entries: readonly FileEntry[], query: string): number[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const prefix: number[] = [];
  const substring: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const lower = entries[i]!.name.toLowerCase();
    if (lower.startsWith(q)) prefix.push(i);
    else if (lower.includes(q)) substring.push(i);
  }
  return prefix.length > 0 ? prefix : substring;
}

/** Picks the best match for `query`, staying on `currentEntryIndex` if it still matches, else jumping to the first match. */
export function resolveQuickSearch(
  entries: readonly FileEntry[],
  query: string,
  currentEntryIndex: number,
  step: -1 | 0 | 1 = 0,
): QuickSearchMatch | null {
  const matches = findQuickSearchMatches(entries, query);
  if (matches.length === 0) return null;

  const existingPos = matches.indexOf(currentEntryIndex);
  if (step === 0) {
    if (existingPos !== -1) {
      return { entryIndex: currentEntryIndex, matches, matchOrdinal: existingPos };
    }
    const nextAfter = matches.findIndex((idx) => idx >= currentEntryIndex);
    const ordinal = nextAfter !== -1 ? nextAfter : 0;
    return { entryIndex: matches[ordinal]!, matches, matchOrdinal: ordinal };
  }

  if (existingPos !== -1) {
    const nextOrdinal = (existingPos + step + matches.length) % matches.length;
    return { entryIndex: matches[nextOrdinal]!, matches, matchOrdinal: nextOrdinal };
  }

  if (step > 0) {
    const nextAfter = matches.findIndex((idx) => idx > currentEntryIndex);
    const ordinal = nextAfter !== -1 ? nextAfter : 0;
    return { entryIndex: matches[ordinal]!, matches, matchOrdinal: ordinal };
  }

  for (let i = matches.length - 1; i >= 0; i--) {
    if (matches[i]! < currentEntryIndex) {
      return { entryIndex: matches[i]!, matches, matchOrdinal: i };
    }
  }
  const last = matches.length - 1;
  return { entryIndex: matches[last]!, matches, matchOrdinal: last };
}
