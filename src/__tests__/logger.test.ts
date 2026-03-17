// §5.3.2 — AuditLogger tests

import { describe, it, expect, beforeEach, vi } from "vitest";
import * as core from "@actions/core";
import { AuditLogger } from "../logger";
import type { AuditEntry } from "../types";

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

describe("AuditLogger", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    logger = new AuditLogger();
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // §5.3.2 spec requirement 1 — formatted prefix routing to core.info
  // -------------------------------------------------------------------------

  describe("logger.info", () => {
    it("emits to core.info with formatted prefix", () => {
      logger.info("Added member", {
        provider: "github",
        action: "add_member",
        identity: "jdoe",
      });

      expect(core.info).toHaveBeenCalledOnce();
      expect(core.info).toHaveBeenCalledWith(
        "[github] (add_member) <jdoe> Added member"
      );
    });

    it("formats with provider only", () => {
      logger.info("Added member", { provider: "github" });

      expect(core.info).toHaveBeenCalledWith("[github] Added member");
    });

    it("formats with no context", () => {
      logger.info("Added member");

      expect(core.info).toHaveBeenCalledWith("Added member");
    });

    it("does not call core.warning, core.error, or core.debug", () => {
      logger.info("hello");

      expect(core.warning).not.toHaveBeenCalled();
      expect(core.error).not.toHaveBeenCalled();
      expect(core.debug).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.3.2 spec requirement 4–6 — level dispatch
  // -------------------------------------------------------------------------

  describe("logger.warn", () => {
    it("calls core.warning (not core.warn)", () => {
      logger.warn("something is off", { provider: "slack" });

      expect(core.warning).toHaveBeenCalledOnce();
      expect(core.warning).toHaveBeenCalledWith("[slack] something is off");
      expect(core.info).not.toHaveBeenCalled();
      expect(core.error).not.toHaveBeenCalled();
      expect(core.debug).not.toHaveBeenCalled();
    });

    it("formats full prefix when all context fields are provided", () => {
      logger.warn("threshold exceeded", {
        provider: "github",
        action: "threshold_guard",
        identity: "org/team",
      });

      expect(core.warning).toHaveBeenCalledWith(
        "[github] (threshold_guard) <org/team> threshold exceeded"
      );
    });
  });

  describe("logger.error", () => {
    it("calls core.error", () => {
      logger.error("sync failed", { provider: "slack", identity: "U123" });

      expect(core.error).toHaveBeenCalledOnce();
      expect(core.error).toHaveBeenCalledWith("[slack] <U123> sync failed");
      expect(core.info).not.toHaveBeenCalled();
      expect(core.warning).not.toHaveBeenCalled();
      expect(core.debug).not.toHaveBeenCalled();
    });
  });

  describe("logger.debug", () => {
    it("calls core.debug", () => {
      logger.debug("resolving identity", {
        action: "resolve_identity",
        identity: "alice@example.com",
      });

      expect(core.debug).toHaveBeenCalledOnce();
      expect(core.debug).toHaveBeenCalledWith(
        "(resolve_identity) <alice@example.com> resolving identity"
      );
      expect(core.info).not.toHaveBeenCalled();
      expect(core.warning).not.toHaveBeenCalled();
      expect(core.error).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // §5.3.2 spec requirement 2 — entry storage with full context
  // -------------------------------------------------------------------------

  describe("getEntries", () => {
    it("stores entries in order with full context", () => {
      logger.info("first");
      logger.warn("second", { provider: "github" });
      logger.error("third", { provider: "slack", identity: "U123" });

      const entries = logger.getEntries();

      expect(entries).toHaveLength(3);

      expect(entries[0]).toMatchObject<Partial<AuditEntry>>({
        level: "info",
        message: "first",
      });

      expect(entries[1]).toMatchObject<Partial<AuditEntry>>({
        level: "warn",
        message: "second",
        provider: "github",
      });

      expect(entries[2]).toMatchObject<Partial<AuditEntry>>({
        level: "error",
        message: "third",
        provider: "slack",
        identity: "U123",
      });
    });

    it("stores optional context fields only when provided", () => {
      logger.info("no context");
      const [entry] = logger.getEntries();

      expect(entry.provider).toBeUndefined();
      expect(entry.action).toBeUndefined();
      expect(entry.identity).toBeUndefined();
      expect(entry.metadata).toBeUndefined();
    });

    it("stores all optional context fields when fully provided", () => {
      logger.info("full context", {
        provider: "github",
        action: "add_member",
        identity: "jdoe",
        metadata: { org: "acme", team: "engineers" },
      });

      const [entry] = logger.getEntries();

      expect(entry.provider).toBe("github");
      expect(entry.action).toBe("add_member");
      expect(entry.identity).toBe("jdoe");
      expect(entry.metadata).toEqual({ org: "acme", team: "engineers" });
    });

    it("entry includes timestamp in ISO 8601 format", () => {
      const before = new Date().toISOString();
      logger.info("timestamped message");
      const after = new Date().toISOString();

      const [entry] = logger.getEntries();

      // Must be a valid ISO 8601 string parseable by Date
      const parsed = new Date(entry.timestamp);
      expect(Number.isNaN(parsed.getTime())).toBe(false);

      // Must fall between the before/after bookmarks
      expect(entry.timestamp >= before).toBe(true);
      expect(entry.timestamp <= after).toBe(true);

      // Must match the ISO 8601 date-time pattern produced by toISOString()
      expect(entry.timestamp).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
      );
    });

    it("returns a shallow copy — mutating the returned array does not affect internal state", () => {
      logger.info("entry one");
      logger.info("entry two");

      const first = logger.getEntries();
      first.splice(0, first.length); // wipe the returned copy

      const second = logger.getEntries();
      expect(second).toHaveLength(2);
    });

    it("accumulates entries across multiple calls", () => {
      for (let i = 0; i < 5; i++) {
        logger.debug(`message ${i}`, { action: "fetch_members" });
      }

      expect(logger.getEntries()).toHaveLength(5);
    });

    it("returns an empty array before any log calls", () => {
      expect(logger.getEntries()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // §5.3.2 spec requirement 3 — emitSummary wraps in group
  // -------------------------------------------------------------------------

  describe("emitSummary", () => {
    it("calls core.startGroup with 'Audit Log (JSON)'", () => {
      logger.emitSummary();

      expect(core.startGroup).toHaveBeenCalledOnce();
      expect(core.startGroup).toHaveBeenCalledWith("Audit Log (JSON)");
    });

    it("calls core.endGroup after emitting the log body", () => {
      logger.emitSummary();

      expect(core.endGroup).toHaveBeenCalledOnce();
    });

    it("calls core.info with JSON.stringify of entries", () => {
      logger.info("Added member", {
        provider: "github",
        action: "add_member",
        identity: "jdoe",
      });

      // Capture entries before emitting so we can reproduce the expected JSON
      const entries = logger.getEntries();

      // Reset info mock so we only see the emitSummary call
      vi.mocked(core.info).mockClear();

      logger.emitSummary();

      expect(core.info).toHaveBeenCalledOnce();
      expect(core.info).toHaveBeenCalledWith(JSON.stringify(entries, null, 2));
    });

    it("preserves startGroup → info → endGroup call order", () => {
      const callOrder: string[] = [];

      vi.mocked(core.startGroup).mockImplementation(() => {
        callOrder.push("startGroup");
      });
      vi.mocked(core.info).mockImplementation(() => {
        callOrder.push("info");
      });
      vi.mocked(core.endGroup).mockImplementation(() => {
        callOrder.push("endGroup");
      });

      logger.info("some entry");
      // Reset tracking after the initial info call
      callOrder.length = 0;

      logger.emitSummary();

      expect(callOrder).toEqual(["startGroup", "info", "endGroup"]);
    });

    it("emits an empty array when no entries have been logged", () => {
      logger.emitSummary();

      expect(core.info).toHaveBeenCalledWith(JSON.stringify([], null, 2));
    });
  });
});
