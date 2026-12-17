import { formatSize } from "./bridge.ts";

export interface DirSizeRunOutcome {
  measured: number;
  totalBytes: number;
  failed: number;
  cancelledByHost: number;
  firstFailure: string | null;
}

export const emptyDirSizeRunOutcome = (): DirSizeRunOutcome => ({
  measured: 0,
  totalBytes: 0,
  failed: 0,
  cancelledByHost: 0,
  firstFailure: null,
});

/** The host remembers cancelled ids for its whole lifetime, so an id must never repeat across view loads. */
export function dirSizeCalcId(viewId: string, paneId: string, seq: number): string {
  return `dirsize-${viewId}-${paneId}-${seq}`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function dirSizeRunToast(outcome: DirSizeRunOutcome): { text: string; failed: boolean } | null {
  const unmeasured = outcome.failed + outcome.cancelledByHost;
  if (outcome.measured > 0) {
    const calculated = `Calculated ${plural(outcome.measured, "folder size")} (${formatSize(outcome.totalBytes)})`;
    return { text: unmeasured > 0 ? `${calculated}, ${unmeasured} couldn't be measured` : calculated, failed: false };
  }
  if (outcome.failed > 0) {
    const reason = outcome.firstFailure ? `: ${outcome.firstFailure}` : "";
    return { text: `Couldn't measure folder sizes${reason}`, failed: true };
  }
  if (outcome.cancelledByHost > 0) return { text: "Folder size calculation was cancelled", failed: true };
  return null;
}
