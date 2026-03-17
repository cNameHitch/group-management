// §5.8.2 — Summary Formatting

import { SyncSummary } from "./types";

export function formatSummary(summary: SyncSummary): string {
  const dryRunSuffix = summary.dryRun ? " [DRY RUN]" : "";
  const lines: string[] = [];

  lines.push(`## Group Sync Results${dryRunSuffix}`);
  lines.push("");
  lines.push(
    `**Source:** ${summary.sourceGroup} (${summary.memberCount} members) | **Duration:** ${summary.durationMs}ms`
  );
  lines.push("");

  if (summary.results.length === 0) {
    lines.push("_No providers were synced._");
    return lines.join("\n");
  }

  for (const result of summary.results) {
    lines.push(`### ${result.provider}`);
    lines.push("| Metric   | Count | Details           |");
    lines.push("|----------|-------|-------------------|");

    const addedDetails =
      result.added.length > 0 ? result.added.join(", ") : "\u2014";
    const removedDetails =
      result.removed.length > 0 ? result.removed.join(", ") : "\u2014";
    const failedDetails =
      result.failed.length > 0
        ? result.failed.map((f) => f.identity).join(", ")
        : "\u2014";
    const skippedDetails =
      result.skipped.length > 0 ? result.skipped.join(", ") : "\u2014";

    lines.push(
      `| Added    | ${result.added.length}     | ${addedDetails} |`
    );
    lines.push(
      `| Removed  | ${result.removed.length}     | ${removedDetails} |`
    );
    lines.push(
      `| Failed   | ${result.failed.length}     | ${failedDetails} |`
    );
    lines.push(
      `| Skipped  | ${result.skipped.length}     | ${skippedDetails} |`
    );
    lines.push("");
  }

  return lines.join("\n");
}
