// §5.8.2 — Summary Formatting Tests

import { describe, it, expect } from "vitest";
import { formatSummary } from "../summary";
import type { SyncSummary, SyncResult } from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeResult(overrides: Partial<SyncResult> = {}): SyncResult {
  return {
    provider: "github",
    added: [],
    removed: [],
    failed: [],
    skipped: [],
    dryRun: false,
    ...overrides,
  };
}

function makeSummary(overrides: Partial<SyncSummary> = {}): SyncSummary {
  return {
    sourceGroup: "eng@acme.com",
    memberCount: 10,
    results: [],
    dryRun: false,
    durationMs: 1000,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("formatSummary", () => {
  // 1. Dry-run header
  it("renders dry run header when dryRun is true", () => {
    const output = formatSummary(makeSummary({ dryRun: true }));
    expect(output).toContain("## Group Sync Results [DRY RUN]");
  });

  // 2. Normal header
  it("renders normal header when dryRun is false", () => {
    const output = formatSummary(makeSummary({ dryRun: false }));
    expect(output).toContain("## Group Sync Results");
    expect(output).not.toContain("[DRY RUN]");
  });

  // 3. Source and duration info
  it("renders source group, member count, and duration", () => {
    const output = formatSummary(
      makeSummary({
        sourceGroup: "eng@acme.com",
        memberCount: 24,
        durationMs: 3421,
      })
    );
    expect(output).toContain(
      "**Source:** eng@acme.com (24 members) | **Duration:** 3421ms"
    );
  });

  // 4. Provider results table
  it("renders provider section header and table rows", () => {
    const result = makeResult({
      provider: "github",
      added: ["new-hire"],
      removed: ["ex-employee"],
      failed: [],
      skipped: [],
    });
    const output = formatSummary(makeSummary({ results: [result] }));

    expect(output).toContain("### github");
    // Table header
    expect(output).toContain("| Metric   | Count | Details           |");
    // Added row with identity
    expect(output).toContain("new-hire");
    // Removed row with identity
    expect(output).toContain("ex-employee");
  });

  // 5. Em dash for empty counts
  it("shows em dash in details when added and removed are empty", () => {
    const result = makeResult({ added: [], removed: [] });
    const output = formatSummary(makeSummary({ results: [result] }));

    // The em dash character used by the implementation
    const emDash = "\u2014";
    // Both Added and Removed detail cells should be em dash
    const addedRow = output
      .split("\n")
      .find((line) => line.startsWith("| Added"));
    const removedRow = output
      .split("\n")
      .find((line) => line.startsWith("| Removed"));

    expect(addedRow).toContain(emDash);
    expect(removedRow).toContain(emDash);
  });

  // 6. Failed identity names
  it("shows failed identity names in the Failed row details", () => {
    const result = makeResult({
      failed: [
        { identity: "bob", error: "API rate limit exceeded" },
      ],
    });
    const output = formatSummary(makeSummary({ results: [result] }));

    const failedRow = output
      .split("\n")
      .find((line) => line.startsWith("| Failed"));

    expect(failedRow).toBeDefined();
    expect(failedRow).toContain("bob");
  });

  // 7. No providers synced
  it("renders 'No providers were synced' when results is empty", () => {
    const output = formatSummary(makeSummary({ results: [] }));
    expect(output).toContain("_No providers were synced._");
  });

  // 8. Multiple providers
  it("renders a section for each provider when multiple results are present", () => {
    const results: SyncResult[] = [
      makeResult({ provider: "github", added: ["gh-user"] }),
      makeResult({ provider: "slack", added: ["slack-user"] }),
    ];
    const output = formatSummary(makeSummary({ results }));

    expect(output).toContain("### github");
    expect(output).toContain("### slack");
    expect(output).toContain("gh-user");
    expect(output).toContain("slack-user");
  });
});
