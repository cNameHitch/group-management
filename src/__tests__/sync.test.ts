// §5.7.5 — Sync Orchestrator Tests

import { vi, describe, it, expect, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// @actions/core mock — must precede all provider imports
// ---------------------------------------------------------------------------

vi.mock("@actions/core", () => ({
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  setFailed: vi.fn(),
  setOutput: vi.fn(),
  startGroup: vi.fn(),
  endGroup: vi.fn(),
  getInput: vi.fn(),
  summary: {
    addRaw: vi.fn().mockReturnThis(),
    write: vi.fn().mockResolvedValue(undefined),
  },
}));

// ---------------------------------------------------------------------------
// Provider mocks
// ---------------------------------------------------------------------------

const {
  mockGoogleListMembers,
  mockGitHubComputeDelta,
  mockGitHubApplySync,
  mockSlackComputeDelta,
  mockSlackApplySync,
} = vi.hoisted(() => ({
  mockGoogleListMembers: vi.fn(),
  mockGitHubComputeDelta: vi.fn(),
  mockGitHubApplySync: vi.fn(),
  mockSlackComputeDelta: vi.fn(),
  mockSlackApplySync: vi.fn(),
}));

vi.mock("../providers/google", () => ({
  createGoogleClient: vi.fn().mockImplementation(() => ({
    listMembers: mockGoogleListMembers,
  })),
}));

vi.mock("../providers/github", () => ({
  createGitHubClient: vi.fn().mockImplementation(() => ({
    getCurrentMembers: vi.fn(),
    computeDelta: mockGitHubComputeDelta,
    applySync: mockGitHubApplySync,
  })),
}));

vi.mock("../providers/slack", () => ({
  createSlackClient: vi.fn().mockImplementation(() => ({
    getCurrentMembers: vi.fn(),
    computeDelta: mockSlackComputeDelta,
    applySync: mockSlackApplySync,
  })),
}));

// ---------------------------------------------------------------------------
// Imports — must come after vi.mock hoisting
// ---------------------------------------------------------------------------

import { runSync } from "../sync";
import { AuditLogger } from "../logger";
import { Config, normalizeEmail, GroupMember } from "../types";
import { createGitHubClient } from "../providers/github";
import { createSlackClient } from "../providers/slack";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    google: {
      groupEmail: "eng@acme.com",
      serviceAccountKey: "base64key",
      adminEmail: "admin@acme.com",
    },
    github: {
      org: "myorg",
      teamSlug: "myteam",
      token: "ghp_test",
      enabled: true,
    },
    slack: {
      token: "xoxb-test",
      usergroupHandle: "eng",
      enabled: true,
    },
    identityMap: {},
    dryRun: false,
    removalThresholdPercent: 50,
    ...overrides,
  };
}

function makeMembers(emails: string[]): GroupMember[] {
  return emails.map((e) => ({ email: normalizeEmail(e), role: "MEMBER" as const }));
}

/** A minimal successful SyncResult for GitHub. */
function makeGitHubResult(overrides = {}) {
  return {
    provider: "github" as const,
    added: [],
    removed: [],
    failed: [],
    skipped: [],
    dryRun: false,
    ...overrides,
  };
}

/** A minimal successful SyncResult for Slack. */
function makeSlackResult(overrides = {}) {
  return {
    provider: "slack" as const,
    added: [],
    removed: [],
    failed: [],
    skipped: [],
    dryRun: false,
    ...overrides,
  };
}

/** A minimal SyncDelta with nothing to change. */
const emptyDelta = { toAdd: [], toRemove: [], unchanged: [] };

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("runSync", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    logger = new AuditLogger();
    vi.clearAllMocks();

    // Restore the default factory implementations after each test that may
    // have overridden them with mockImplementationOnce.
    vi.mocked(createGitHubClient).mockImplementation(() => ({
      getCurrentMembers: vi.fn(),
      computeDelta: mockGitHubComputeDelta,
      applySync: mockGitHubApplySync,
    }));
    vi.mocked(createSlackClient).mockImplementation(() => ({
      getCurrentMembers: vi.fn(),
      computeDelta: mockSlackComputeDelta,
      applySync: mockSlackApplySync,
    }));
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 1 — Zero-member abort guard (§4.1.1, §5.7.3)
  // -------------------------------------------------------------------------

  describe("zero-member guard", () => {
    it("returns memberCount:0 and empty results when Google Group is empty", async () => {
      mockGoogleListMembers.mockResolvedValueOnce([]);

      const summary = await runSync(makeConfig(), logger);

      expect(summary.memberCount).toBe(0);
      expect(summary.results).toEqual([]);
    });

    it("does not create a GitHub or Slack client when Google Group is empty", async () => {
      mockGoogleListMembers.mockResolvedValueOnce([]);

      await runSync(makeConfig(), logger);

      expect(createGitHubClient).not.toHaveBeenCalled();
      expect(createSlackClient).not.toHaveBeenCalled();
    });

    it("emits a warn log entry containing 'zero active members'", async () => {
      mockGoogleListMembers.mockResolvedValueOnce([]);

      await runSync(makeConfig(), logger);

      const warnEntries = logger
        .getEntries()
        .filter((e) => e.level === "warn" && e.message.includes("zero active members"));
      expect(warnEntries).toHaveLength(1);
    });

    it("includes the correct sourceGroup in the early-return summary", async () => {
      mockGoogleListMembers.mockResolvedValueOnce([]);

      const summary = await runSync(makeConfig(), logger);

      expect(summary.sourceGroup).toBe("eng@acme.com");
    });

    it("propagates dryRun flag in the early-return summary", async () => {
      mockGoogleListMembers.mockResolvedValueOnce([]);

      const summary = await runSync(makeConfig({ dryRun: true }), logger);

      expect(summary.dryRun).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 3 — Google API failure propagation
  // -------------------------------------------------------------------------

  describe("Google API failure", () => {
    it("throws an error prefixed with 'Google Groups API failure:' on rejection", async () => {
      mockGoogleListMembers.mockRejectedValueOnce(
        new Error("Request failed with status 403")
      );

      await expect(runSync(makeConfig(), logger)).rejects.toThrow(
        "Google Groups API failure: Request failed with status 403"
      );
    });

    it("wraps non-Error thrown values with String()", async () => {
      // When something that is not an Error instance is thrown, the catch
      // block falls to the String(err) branch.
      mockGoogleListMembers.mockRejectedValueOnce("plain string error");

      await expect(runSync(makeConfig(), logger)).rejects.toThrow(
        "Google Groups API failure: plain string error"
      );
    });

    it("does not create provider clients when Google fails", async () => {
      mockGoogleListMembers.mockRejectedValueOnce(new Error("Forbidden"));

      await expect(runSync(makeConfig(), logger)).rejects.toThrow();
      expect(createGitHubClient).not.toHaveBeenCalled();
      expect(createSlackClient).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 4 — Disabled provider skipping
  // -------------------------------------------------------------------------

  describe("disabled providers", () => {
    it("skips GitHub when github.enabled is false", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(
        makeConfig({ github: { org: "myorg", teamSlug: "myteam", token: "ghp_test", enabled: false } }),
        logger
      );

      expect(createGitHubClient).not.toHaveBeenCalled();
      expect(summary.results).toHaveLength(1);
      expect(summary.results[0]?.provider).toBe("slack");
    });

    it("skips Slack when slack.enabled is false", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());

      const summary = await runSync(
        makeConfig({ slack: { token: "xoxb-test", usergroupHandle: "eng", enabled: false } }),
        logger
      );

      expect(createSlackClient).not.toHaveBeenCalled();
      expect(summary.results).toHaveLength(1);
      expect(summary.results[0]?.provider).toBe("github");
    });
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 5 — Both providers disabled
  // -------------------------------------------------------------------------

  describe("both providers disabled", () => {
    it("returns empty results without creating any provider clients", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));

      const summary = await runSync(
        makeConfig({
          github: { org: "myorg", teamSlug: "myteam", token: "ghp_test", enabled: false },
          slack: { token: "xoxb-test", usergroupHandle: "eng", enabled: false },
        }),
        logger
      );

      expect(createGitHubClient).not.toHaveBeenCalled();
      expect(createSlackClient).not.toHaveBeenCalled();
      expect(summary.results).toEqual([]);
    });

    it("emits a warn log entry when both providers are disabled", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));

      await runSync(
        makeConfig({
          github: { org: "myorg", teamSlug: "myteam", token: "ghp_test", enabled: false },
          slack: { token: "xoxb-test", usergroupHandle: "eng", enabled: false },
        }),
        logger
      );

      const warnEntries = logger.getEntries().filter((e) => e.level === "warn");
      expect(warnEntries.length).toBeGreaterThanOrEqual(1);
    });

    it("still includes memberCount in the summary when both are disabled", async () => {
      const members = makeMembers(["a@acme.com", "b@acme.com", "c@acme.com"]);
      mockGoogleListMembers.mockResolvedValueOnce(members);

      const summary = await runSync(
        makeConfig({
          github: { org: "myorg", teamSlug: "myteam", token: "ghp_test", enabled: false },
          slack: { token: "xoxb-test", usergroupHandle: "eng", enabled: false },
        }),
        logger
      );

      expect(summary.memberCount).toBe(3);
    });
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 2 — Provider isolation: Slack syncs after GitHub factory throws
  // -------------------------------------------------------------------------

  describe("provider error isolation", () => {
    it("continues to Slack sync after createGitHubClient throws", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));

      // Override the GitHub factory to throw synchronously for this test only.
      vi.mocked(createGitHubClient).mockImplementationOnce(() => {
        throw new Error("Bad credentials");
      });

      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      // Two results: github (failed) and slack (success)
      expect(summary.results).toHaveLength(2);

      const ghResult = summary.results.find((r) => r.provider === "github");
      const slackResult = summary.results.find((r) => r.provider === "slack");

      expect(ghResult).toBeDefined();
      expect(ghResult?.failed).toHaveLength(1);
      expect(ghResult?.failed[0]?.identity).toBe("*");
      expect(ghResult?.failed[0]?.error).toContain("Bad credentials");

      expect(slackResult).toBeDefined();
      expect(slackResult?.failed).toHaveLength(0);
    });

    it("continues to Slack sync after GitHub computeDelta rejects", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockRejectedValueOnce(new Error("computeDelta boom"));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      expect(summary.results).toHaveLength(2);

      const ghResult = summary.results.find((r) => r.provider === "github");
      expect(ghResult?.failed[0]?.error).toContain("computeDelta boom");

      const slackResult = summary.results.find((r) => r.provider === "slack");
      expect(slackResult?.failed).toHaveLength(0);
    });

    it("continues to Slack sync after GitHub applySync rejects", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockRejectedValueOnce(new Error("applySync boom"));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      const ghResult = summary.results.find((r) => r.provider === "github");
      expect(ghResult?.failed[0]?.error).toContain("applySync boom");
    });

    it("still adds a GitHub result when Slack createSlackClient throws", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());

      vi.mocked(createSlackClient).mockImplementationOnce(() => {
        throw new Error("Slack factory failure");
      });

      const summary = await runSync(makeConfig(), logger);

      expect(summary.results).toHaveLength(2);

      const slackResult = summary.results.find((r) => r.provider === "slack");
      expect(slackResult?.failed).toHaveLength(1);
      expect(slackResult?.failed[0]?.identity).toBe("*");
      expect(slackResult?.failed[0]?.error).toContain("Slack factory failure");
    });

    it("wraps non-Error GitHub failure with String()", async () => {
      // Tests the `String(err)` branch in the catch block for non-Error values.
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockRejectedValueOnce("raw string thrown");
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      const ghResult = summary.results.find((r) => r.provider === "github");
      // failed[0].error uses String(err) unconditionally
      expect(ghResult?.failed[0]?.error).toBe("raw string thrown");
    });

    it("wraps non-Error Slack failure with String()", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockRejectedValueOnce("slack raw error");

      const summary = await runSync(makeConfig(), logger);

      const slackResult = summary.results.find((r) => r.provider === "slack");
      expect(slackResult?.failed[0]?.error).toBe("slack raw error");
    });

    it("logs an error entry for GitHub sync failure", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockRejectedValueOnce(new Error("github err"));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      await runSync(makeConfig(), logger);

      const errorEntries = logger
        .getEntries()
        .filter((e) => e.level === "error" && e.message.includes("GitHub sync failed"));
      expect(errorEntries).toHaveLength(1);
      expect(errorEntries[0]?.message).toContain("github err");
    });

    it("logs an error entry for Slack sync failure", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockRejectedValueOnce(new Error("slack err"));

      await runSync(makeConfig(), logger);

      const errorEntries = logger
        .getEntries()
        .filter((e) => e.level === "error" && e.message.includes("Slack sync failed"));
      expect(errorEntries).toHaveLength(1);
      expect(errorEntries[0]?.message).toContain("slack err");
    });

    it("sets retryable:false on the wildcard failed identity for GitHub", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockRejectedValueOnce(new Error("fatal"));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);
      const ghResult = summary.results.find((r) => r.provider === "github");
      expect(ghResult?.failed[0]?.retryable).toBe(false);
    });

    it("sets retryable:false on the wildcard failed identity for Slack", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockRejectedValueOnce(new Error("fatal"));

      const summary = await runSync(makeConfig(), logger);
      const slackResult = summary.results.find((r) => r.provider === "slack");
      expect(slackResult?.failed[0]?.retryable).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // §5.7.5 test 6 — Duration captured
  // -------------------------------------------------------------------------

  describe("summary fields", () => {
    it("captures a non-negative durationMs", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      expect(summary.durationMs).toBeGreaterThanOrEqual(0);
    });

    // §5.7.5 test 7 — sourceGroup and memberCount
    it("sets sourceGroup from config.google.groupEmail", async () => {
      const members = makeMembers(["a@acme.com", "b@acme.com"]);
      mockGoogleListMembers.mockResolvedValueOnce(members);
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      expect(summary.sourceGroup).toBe("eng@acme.com");
    });

    it("sets memberCount to the number of members returned by Google", async () => {
      const members = makeMembers(["a@acme.com", "b@acme.com", "c@acme.com"]);
      mockGoogleListMembers.mockResolvedValueOnce(members);
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      expect(summary.memberCount).toBe(3);
    });

    // §5.7.5 test 8 — dryRun propagated
    it("propagates dryRun:true into the summary", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult({ dryRun: true }));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult({ dryRun: true }));

      const summary = await runSync(makeConfig({ dryRun: true }), logger);

      expect(summary.dryRun).toBe(true);
    });

    it("propagates dryRun:false into the summary", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig({ dryRun: false }), logger);

      expect(summary.dryRun).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Happy-path: both providers succeed
  // -------------------------------------------------------------------------

  describe("happy path", () => {
    it("returns two results when both providers are enabled and succeed", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult({ added: ["alice"] }));
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult({ removed: ["U001"] }));

      const summary = await runSync(makeConfig(), logger);

      expect(summary.results).toHaveLength(2);

      const ghResult = summary.results.find((r) => r.provider === "github");
      const slackResult = summary.results.find((r) => r.provider === "slack");

      expect(ghResult?.added).toEqual(["alice"]);
      expect(slackResult?.removed).toEqual(["U001"]);
    });

    it("passes sourceMembers and identityMap to GitHub computeDelta", async () => {
      const members = makeMembers(["a@acme.com"]);
      mockGoogleListMembers.mockResolvedValueOnce(members);
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const config = makeConfig();
      await runSync(config, logger);

      expect(mockGitHubComputeDelta).toHaveBeenCalledWith(members, config.identityMap);
    });

    it("passes sourceMembers and identityMap to Slack computeDelta", async () => {
      const members = makeMembers(["a@acme.com"]);
      mockGoogleListMembers.mockResolvedValueOnce(members);
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const config = makeConfig();
      await runSync(config, logger);

      expect(mockSlackComputeDelta).toHaveBeenCalledWith(members, config.identityMap);
    });

    it("passes dryRun to GitHub applySync", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      await runSync(makeConfig({ dryRun: true }), logger);

      expect(mockGitHubApplySync).toHaveBeenCalledWith(emptyDelta, true);
    });

    it("passes dryRun to Slack applySync", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      await runSync(makeConfig({ dryRun: true }), logger);

      expect(mockSlackApplySync).toHaveBeenCalledWith(emptyDelta, true);
    });

    it("creates GitHub client with merged config including removalThresholdPercent", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const config = makeConfig({ removalThresholdPercent: 25 });
      await runSync(config, logger);

      expect(createGitHubClient).toHaveBeenCalledWith(
        expect.objectContaining({ removalThresholdPercent: 25 }),
        logger
      );
    });

    it("creates Slack client with merged config including removalThresholdPercent", async () => {
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const config = makeConfig({ removalThresholdPercent: 25 });
      await runSync(config, logger);

      expect(createSlackClient).toHaveBeenCalledWith(
        expect.objectContaining({ removalThresholdPercent: 25 }),
        logger
      );
    });

    it("pushes the exact SyncResult object returned by GitHub applySync", async () => {
      const ghResult = makeGitHubResult({ added: ["alice"], removed: ["bob"] });
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(ghResult);
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(makeSlackResult());

      const summary = await runSync(makeConfig(), logger);

      expect(summary.results).toContainEqual(ghResult);
    });

    it("pushes the exact SyncResult object returned by Slack applySync", async () => {
      const slackResult = makeSlackResult({ added: ["U001"], removed: ["U002"] });
      mockGoogleListMembers.mockResolvedValueOnce(makeMembers(["a@acme.com"]));
      mockGitHubComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockGitHubApplySync.mockResolvedValueOnce(makeGitHubResult());
      mockSlackComputeDelta.mockResolvedValueOnce(emptyDelta);
      mockSlackApplySync.mockResolvedValueOnce(slackResult);

      const summary = await runSync(makeConfig(), logger);

      expect(summary.results).toContainEqual(slackResult);
    });
  });
});
