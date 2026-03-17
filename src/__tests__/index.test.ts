// §5.8.1 — Action Entry Point Tests

import { vi, describe, it, expect, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Hoist mock function references before any vi.mock() factory runs.
// vi.hoisted() guarantees these are available in factory closures below.
// ---------------------------------------------------------------------------

const {
  mockLoadConfig,
  mockRunSync,
  mockFormatSummary,
  mockEmitSummary,
  mockGetEntries,
} = vi.hoisted(() => ({
  mockLoadConfig: vi.fn(),
  mockRunSync: vi.fn(),
  mockFormatSummary: vi.fn(),
  mockEmitSummary: vi.fn(),
  mockGetEntries: vi.fn().mockReturnValue([]),
}));

// ---------------------------------------------------------------------------
// @actions/core mock
// Must be declared before the static import of core so hoisting works.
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
// Dependency mocks — each factory closes over the hoisted mock fns
// ---------------------------------------------------------------------------

vi.mock("../config", () => ({
  loadConfig: mockLoadConfig,
}));

vi.mock("../logger", () => ({
  AuditLogger: vi.fn().mockImplementation(() => ({
    emitSummary: mockEmitSummary,
    getEntries: mockGetEntries,
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  })),
}));

vi.mock("../sync", () => ({
  runSync: mockRunSync,
}));

vi.mock("../summary", () => ({
  formatSummary: mockFormatSummary,
}));

// ---------------------------------------------------------------------------
// Static import — must come after all vi.mock() calls
// ---------------------------------------------------------------------------

import * as core from "@actions/core";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Builds a minimal valid Config-shaped object. Only the fields that
 * src/index.ts actually reads are required — dryRun is the critical one.
 */
function makeConfig(overrides: { dryRun?: boolean } = {}) {
  return {
    google: {
      groupEmail: "eng@acme.com",
      serviceAccountKey: "base64key",
      adminEmail: "admin@acme.com",
    },
    github: { org: "myorg", teamSlug: "myteam", token: "ghp_test", enabled: true },
    slack: { token: "xoxb-test", usergroupHandle: "eng", enabled: true },
    identityMap: {},
    dryRun: false,
    removalThresholdPercent: 50,
    ...overrides,
  };
}

/**
 * Builds a minimal SyncSummary. The only field index.ts inspects is
 * `results` (to detect failures); everything else is pass-through.
 */
function makeSummary(overrides: { results?: Array<{ failed: unknown[] }>; dryRun?: boolean } = {}) {
  return {
    sourceGroup: "eng@acme.com",
    memberCount: 1,
    durationMs: 42,
    dryRun: false,
    results: [],
    ...overrides,
  };
}

/**
 * Dynamically imports ../index, which triggers the auto-invoked run().
 * A single microtask flush (setImmediate) is enough for the async run()
 * to resolve or reject before assertions begin.
 */
async function loadIndex(): Promise<void> {
  await import("../index");
  await new Promise<void>((resolve) => setImmediate(resolve));
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("run() — action entry point", () => {
  beforeEach(() => {
    // Clear call counts and recorded arguments between tests.
    // Do NOT call vi.resetAllMocks() — that would wipe the mock
    // implementations set up in the vi.mock() factory closures above.
    vi.clearAllMocks();

    // Reset the module registry so the next dynamic import re-executes
    // src/index.ts (and therefore re-invokes run()).
    vi.resetModules();
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 1 — Happy path: everything succeeds, no failures in results
  // -------------------------------------------------------------------------

  describe("happy path — successful sync with no failures", () => {
    it("calls core.setOutput with 'sync_summary' and the JSON-serialised summary", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## Group Sync Results");

      await loadIndex();

      expect(core.setOutput).toHaveBeenCalledWith(
        "sync_summary",
        JSON.stringify(summary)
      );
    });

    it("adds the formatted summary to the GitHub Actions step summary", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## Group Sync Results");

      await loadIndex();

      expect(core.summary.addRaw).toHaveBeenCalledWith("## Group Sync Results");
      expect(core.summary.write).toHaveBeenCalled();
    });

    it("calls logger.emitSummary() to flush the audit log", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(mockEmitSummary).toHaveBeenCalledTimes(1);
    });

    it("does NOT call core.setFailed on the success path", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.setFailed).not.toHaveBeenCalled();
    });

    it("does NOT call core.warning when results array is empty", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.warning).not.toHaveBeenCalled();
    });

    it("does NOT call core.warning when all results have empty failed arrays", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [], skipped: [], dryRun: false },
          { provider: "slack" as const, added: [], removed: [], failed: [], skipped: [], dryRun: false },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.warning).not.toHaveBeenCalled();
    });

    it("passes the full summary object to formatSummary", async () => {
      const config = makeConfig();
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(mockFormatSummary).toHaveBeenCalledWith(summary);
    });

    it("passes config and a logger instance to runSync", async () => {
      const config = makeConfig();
      const summary = makeSummary({ results: [] });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      // runSync receives exactly two args: config and the AuditLogger instance
      expect(mockRunSync).toHaveBeenCalledTimes(1);
      const [passedConfig, passedLogger] = mockRunSync.mock.calls[0]!;
      expect(passedConfig).toBe(config);
      // The logger is the mock AuditLogger instance — verify it has emitSummary
      expect(typeof passedLogger.emitSummary).toBe("function");
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 2 — Happy path with failures: hasFailures=true, dryRun=false
  // -------------------------------------------------------------------------

  describe("warning when results have failures and dryRun is false", () => {
    it("calls core.warning with the failure message", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        dryRun: false,
        results: [
          {
            provider: "github" as const,
            added: [],
            removed: [],
            failed: [{ identity: "user@acme.com", error: "not found" }],
            skipped: [],
            dryRun: false,
          },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.warning).toHaveBeenCalledWith(
        "One or more sync operations failed. Check the audit log."
      );
    });

    it("calls core.warning exactly once even when multiple results have failures", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        dryRun: false,
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [{ identity: "a", error: "e" }], skipped: [], dryRun: false },
          { provider: "slack" as const, added: [], removed: [], failed: [{ identity: "b", error: "e" }], skipped: [], dryRun: false },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.warning).toHaveBeenCalledTimes(1);
    });

    it("still calls emitSummary and writes the step summary even when failures exist", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [{ identity: "x", error: "bad" }], skipped: [], dryRun: false },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(mockEmitSummary).toHaveBeenCalledTimes(1);
      expect(core.summary.write).toHaveBeenCalled();
    });

    it("does NOT call core.setFailed even when there are failures (warning path, not error path)", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [{ identity: "x", error: "bad" }], skipped: [], dryRun: false },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.setFailed).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 3 — hasFailures=true but dryRun=true → NO warning
  // -------------------------------------------------------------------------

  describe("no warning when failures exist but dryRun is true", () => {
    it("does NOT call core.warning when dryRun is true, even with failed results", async () => {
      const config = makeConfig({ dryRun: true });
      const summary = makeSummary({
        dryRun: true,
        results: [
          {
            provider: "github" as const,
            added: [],
            removed: [],
            failed: [{ identity: "user@acme.com", error: "not found" }],
            skipped: [],
            dryRun: true,
          },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary [DRY RUN]");

      await loadIndex();

      expect(core.warning).not.toHaveBeenCalled();
    });

    it("still sets sync_summary output even on dry run with failures", async () => {
      const config = makeConfig({ dryRun: true });
      const summary = makeSummary({
        dryRun: true,
        results: [
          { provider: "slack" as const, added: [], removed: [], failed: [{ identity: "u", error: "e" }], skipped: [], dryRun: true },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary [DRY RUN]");

      await loadIndex();

      expect(core.setOutput).toHaveBeenCalledWith("sync_summary", JSON.stringify(summary));
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 4 — loadConfig throws → emitSummary before setFailed
  // -------------------------------------------------------------------------

  describe("config error path", () => {
    it("calls core.setFailed with the error message when loadConfig throws", async () => {
      mockLoadConfig.mockImplementation(() => {
        throw new Error("config broken");
      });

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("config broken");
    });

    it("calls logger.emitSummary() when loadConfig throws", async () => {
      mockLoadConfig.mockImplementation(() => {
        throw new Error("config broken");
      });

      await loadIndex();

      expect(mockEmitSummary).toHaveBeenCalledTimes(1);
    });

    it("calls emitSummary BEFORE setFailed when loadConfig throws", async () => {
      // Track invocation order by capturing calls on a shared order log.
      const callOrder: string[] = [];

      mockLoadConfig.mockImplementation(() => {
        throw new Error("config broken");
      });

      mockEmitSummary.mockImplementation(() => {
        callOrder.push("emitSummary");
      });

      vi.mocked(core.setFailed).mockImplementation(() => {
        callOrder.push("setFailed");
      });

      await loadIndex();

      expect(callOrder).toEqual(["emitSummary", "setFailed"]);
    });

    it("does NOT call runSync when loadConfig throws", async () => {
      mockLoadConfig.mockImplementation(() => {
        throw new Error("config broken");
      });

      await loadIndex();

      expect(mockRunSync).not.toHaveBeenCalled();
    });

    it("does NOT call core.setOutput when loadConfig throws", async () => {
      mockLoadConfig.mockImplementation(() => {
        throw new Error("config broken");
      });

      await loadIndex();

      expect(core.setOutput).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 5 — runSync throws → emitSummary before setFailed
  // -------------------------------------------------------------------------

  describe("sync error path", () => {
    it("calls core.setFailed with the error message when runSync rejects", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("sync broken");
    });

    it("calls logger.emitSummary() when runSync rejects", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      await loadIndex();

      expect(mockEmitSummary).toHaveBeenCalledTimes(1);
    });

    it("calls emitSummary BEFORE setFailed when runSync rejects", async () => {
      const callOrder: string[] = [];

      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      mockEmitSummary.mockImplementation(() => {
        callOrder.push("emitSummary");
      });

      vi.mocked(core.setFailed).mockImplementation(() => {
        callOrder.push("setFailed");
      });

      await loadIndex();

      expect(callOrder).toEqual(["emitSummary", "setFailed"]);
    });

    it("does NOT call core.setOutput when runSync rejects", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      await loadIndex();

      expect(core.setOutput).not.toHaveBeenCalled();
    });

    it("does NOT call core.summary.write when runSync rejects", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      await loadIndex();

      expect(core.summary.write).not.toHaveBeenCalled();
    });

    it("does NOT call core.warning when runSync rejects", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue(new Error("sync broken"));

      await loadIndex();

      expect(core.warning).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 6 — Non-Error thrown values use String(err)
  // -------------------------------------------------------------------------

  describe("non-Error thrown values", () => {
    it("passes String(err) to core.setFailed when a plain string is thrown from loadConfig", async () => {
      mockLoadConfig.mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw "string error";
      });

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("string error");
    });

    it("passes String(err) to core.setFailed when a number is thrown from loadConfig", async () => {
      mockLoadConfig.mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 42;
      });

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("42");
    });

    it("passes String(err) to core.setFailed when a plain string is thrown from runSync", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      mockRunSync.mockRejectedValue("sync string error");

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("sync string error");
    });

    it("passes String(err) to core.setFailed when an object is thrown from runSync", async () => {
      mockLoadConfig.mockReturnValue(makeConfig());
      // { toString() } produces "[object Object]"
      mockRunSync.mockRejectedValue({ code: "ECONNREFUSED" });

      await loadIndex();

      expect(core.setFailed).toHaveBeenCalledWith("[object Object]");
    });

    it("still calls emitSummary when a non-Error is thrown", async () => {
      mockLoadConfig.mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw "non-error thrown";
      });

      await loadIndex();

      expect(mockEmitSummary).toHaveBeenCalledTimes(1);
    });

    it("uses err.message (not String(err)) when a real Error is thrown", async () => {
      // Verify the instanceof branch: Error objects use .message, not String(err).
      // String(new Error("my msg")) === "Error: my msg", but .message === "my msg".
      mockLoadConfig.mockImplementation(() => {
        throw new Error("precise message");
      });

      await loadIndex();

      // Should be "precise message", NOT "Error: precise message"
      expect(core.setFailed).toHaveBeenCalledWith("precise message");
      expect(core.setFailed).not.toHaveBeenCalledWith("Error: precise message");
    });
  });

  // -------------------------------------------------------------------------
  // §5.8.1 test 7 — Boundary: exactly one failing result triggers warning
  // -------------------------------------------------------------------------

  describe("hasFailures boundary conditions", () => {
    it("triggers warning when only the second result has failures", async () => {
      const config = makeConfig({ dryRun: false });
      const summary = makeSummary({
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [], skipped: [], dryRun: false },
          { provider: "slack" as const, added: [], removed: [], failed: [{ identity: "u", error: "e" }], skipped: [], dryRun: false },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary");

      await loadIndex();

      expect(core.warning).toHaveBeenCalledTimes(1);
    });

    it("does not trigger warning when only the second result has failures but dryRun is true", async () => {
      const config = makeConfig({ dryRun: true });
      const summary = makeSummary({
        dryRun: true,
        results: [
          { provider: "github" as const, added: [], removed: [], failed: [], skipped: [], dryRun: true },
          { provider: "slack" as const, added: [], removed: [], failed: [{ identity: "u", error: "e" }], skipped: [], dryRun: true },
        ],
      });

      mockLoadConfig.mockReturnValue(config);
      mockRunSync.mockResolvedValue(summary);
      mockFormatSummary.mockReturnValue("## summary [DRY RUN]");

      await loadIndex();

      expect(core.warning).not.toHaveBeenCalled();
    });
  });
});
