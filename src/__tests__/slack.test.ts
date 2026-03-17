// §5.6.7 — Slack Provider Tests

import { vi, describe, it, expect, beforeEach } from "vitest";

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
  summary: { addRaw: vi.fn().mockReturnThis(), write: vi.fn().mockResolvedValue(undefined) },
}));

const {
  mockUsergroupsList,
  mockUsergroupsUsersList,
  mockUsergroupsUsersUpdate,
  mockLookupByEmail,
} = vi.hoisted(() => ({
  mockUsergroupsList: vi.fn(),
  mockUsergroupsUsersList: vi.fn(),
  mockUsergroupsUsersUpdate: vi.fn(),
  mockLookupByEmail: vi.fn(),
}));

vi.mock("@slack/web-api", () => ({
  WebClient: vi.fn().mockImplementation(() => ({
    usergroups: {
      list: mockUsergroupsList,
      users: {
        list: mockUsergroupsUsersList,
        update: mockUsergroupsUsersUpdate,
      },
    },
    users: {
      lookupByEmail: mockLookupByEmail,
    },
  })),
  ErrorCode: {
    PlatformError: "slack_webapi_platform_error",
  },
}));

import { createSlackClient } from "../providers/slack";
import { AuditLogger } from "../logger";
import {
  normalizeEmail,
  castSlackUserId,
  type NormalizedEmail,
  type IdentityMapping,
  type GroupMember,
} from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeConfig = (overrides: Record<string, unknown> = {}) => ({
  token: "xoxb-test",
  usergroupHandle: "eng",
  enabled: true,
  removalThresholdPercent: 50,
  ...overrides,
});

const makeMember = (email: string, role: "OWNER" | "MANAGER" | "MEMBER" = "MEMBER"): GroupMember => ({
  email: normalizeEmail(email),
  role,
});

function makeSlackPlatformError(errorCode: string): Error {
  const err = new Error(`An API error occurred: ${errorCode}`);
  (err as unknown as Record<string, unknown>).code = "slack_webapi_platform_error";
  (err as unknown as Record<string, unknown>).data = { error: errorCode };
  return err;
}

/** Build a valid IdentityMapping record keyed by NormalizedEmail. */
function makeIdentityMap(
  entries: Array<[string, IdentityMapping]>
): Record<NormalizedEmail, IdentityMapping> {
  return Object.fromEntries(
    entries.map(([k, v]) => [normalizeEmail(k), v])
  ) as Record<NormalizedEmail, IdentityMapping>;
}

// ---------------------------------------------------------------------------
// describe: getUsergroupId
// ---------------------------------------------------------------------------

describe("getUsergroupId", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  it("resolves handle to ID", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "eng", id: "S01", name: "Engineering" }],
    });

    const provider = createSlackClient(makeConfig(), logger);
    // getCurrentMembers is the public surface that exercises getUsergroupId
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: [] });

    const members = await provider.getCurrentMembers();

    expect(mockUsergroupsList).toHaveBeenCalledOnce();
    expect(mockUsergroupsUsersList).toHaveBeenCalledWith({ usergroup: "S01" });
    expect(members).toEqual([]);
  });

  it("throws on unknown handle", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "design", id: "S02" }],
    });

    const provider = createSlackClient(makeConfig(), logger);
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: [] });

    await expect(provider.getCurrentMembers()).rejects.toThrow("not found");
  });

  it("caches the group ID and only calls list once across multiple calls", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);

    await provider.getCurrentMembers();
    await provider.getCurrentMembers();

    expect(mockUsergroupsList).toHaveBeenCalledOnce();
  });

  it("throws when usergroups list is empty", async () => {
    mockUsergroupsList.mockResolvedValueOnce({ usergroups: [] });

    const provider = createSlackClient(makeConfig(), logger);

    await expect(provider.getCurrentMembers()).rejects.toThrow("not found");
  });

  it("throws when usergroups is absent from response", async () => {
    mockUsergroupsList.mockResolvedValueOnce({});

    const provider = createSlackClient(makeConfig(), logger);

    await expect(provider.getCurrentMembers()).rejects.toThrow("not found");
  });

  it("throws when matching group has no id", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "eng" }], // no id field
    });

    const provider = createSlackClient(makeConfig(), logger);

    await expect(provider.getCurrentMembers()).rejects.toThrow("not found");
  });
});

// ---------------------------------------------------------------------------
// describe: resolveUserId
// ---------------------------------------------------------------------------

describe("resolveUserId", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  it("uses slack_email override when mapping exists", async () => {
    const identityMap = makeIdentityMap([
      ["alice@acme.com", { slack_email: "alice@personal.com" }],
    ]);

    mockLookupByEmail.mockResolvedValueOnce({ user: { id: "U01" } });
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta(
      [makeMember("alice@acme.com")],
      identityMap
    );

    expect(mockLookupByEmail).toHaveBeenCalledWith({ email: "alice@personal.com" });
    expect(delta.toAdd).toContain("U01");
  });

  it("does not fall back to Google email when slack_email fails", async () => {
    const identityMap = makeIdentityMap([
      ["alice@acme.com", { slack_email: "alice@personal.com" }],
    ]);

    mockLookupByEmail.mockRejectedValueOnce(
      makeSlackPlatformError("users_not_found")
    );
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta(
      [makeMember("alice@acme.com")],
      identityMap
    );

    // lookupByEmail called exactly once — no fallback to alice@acme.com
    expect(mockLookupByEmail).toHaveBeenCalledOnce();
    expect(mockLookupByEmail).toHaveBeenCalledWith({ email: "alice@personal.com" });
    // User could not be resolved — should appear in neither toAdd nor unchanged
    expect(delta.toAdd).not.toContain("U01");
    expect(delta.unchanged).not.toContain("U01");
  });

  it("handles users_not_found gracefully and calls logger.warn", async () => {
    mockLookupByEmail.mockRejectedValueOnce(
      makeSlackPlatformError("users_not_found")
    );
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta(
      [makeMember("bob@acme.com")],
      {}
    );

    // Resolved to null — user not added
    expect(delta.toAdd).toHaveLength(0);

    // logger.warn must have been called
    const warnEntries = logger.getEntries().filter((e) => e.level === "warn");
    expect(warnEntries.length).toBeGreaterThanOrEqual(1);
    const warnMessages = warnEntries.map((e) => e.message);
    expect(warnMessages.some((m) => m.includes("users_not_found"))).toBe(true);
  });

  it("re-throws non-resolution errors such as token_revoked", async () => {
    mockLookupByEmail.mockRejectedValueOnce(
      makeSlackPlatformError("token_revoked")
    );
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);

    await expect(
      provider.computeDelta([makeMember("carol@acme.com")], {})
    ).rejects.toThrow("token_revoked");
  });

  it("returns null and warns when user response has no id", async () => {
    mockLookupByEmail.mockResolvedValueOnce({ user: {} }); // user present but no id
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta([makeMember("dave@acme.com")], {});

    expect(delta.toAdd).toHaveLength(0);
    const warnEntries = logger.getEntries().filter((e) => e.level === "warn");
    expect(warnEntries.length).toBeGreaterThanOrEqual(1);
  });

  it("caches resolved user IDs and only calls lookupByEmail once per email", async () => {
    mockLookupByEmail.mockResolvedValue({ user: { id: "U99" } });
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);

    // Resolve the same email twice via two separate computeDelta calls
    await provider.computeDelta([makeMember("cached@acme.com")], {});
    await provider.computeDelta([makeMember("cached@acme.com")], {});

    expect(mockLookupByEmail).toHaveBeenCalledOnce();
  });

  it("caches null results so failed lookups are not retried", async () => {
    mockLookupByEmail.mockRejectedValue(makeSlackPlatformError("users_not_found"));
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);

    await provider.computeDelta([makeMember("miss@acme.com")], {});
    await provider.computeDelta([makeMember("miss@acme.com")], {});

    // Only attempted once
    expect(mockLookupByEmail).toHaveBeenCalledOnce();
  });

  it("uses the original email when no identity mapping exists", async () => {
    mockLookupByEmail.mockResolvedValueOnce({ user: { id: "U42" } });
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    await provider.computeDelta([makeMember("plain@acme.com")], {});

    expect(mockLookupByEmail).toHaveBeenCalledWith({ email: "plain@acme.com" });
  });
});

// ---------------------------------------------------------------------------
// describe: getCurrentMembers
// ---------------------------------------------------------------------------

describe("getCurrentMembers", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  it("returns empty array when response has no users field", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({});

    const provider = createSlackClient(makeConfig(), logger);
    const members = await provider.getCurrentMembers();

    expect(members).toEqual([]);
  });

  it("returns mapped SlackUserIds when users are present", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: ["U10", "U11", "U12"] });

    const provider = createSlackClient(makeConfig(), logger);
    const members = await provider.getCurrentMembers();

    expect(members).toEqual(["U10", "U11", "U12"]);
  });

  it("returns empty array when users array is empty", async () => {
    mockUsergroupsList.mockResolvedValueOnce({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: [] });

    const provider = createSlackClient(makeConfig(), logger);
    const members = await provider.getCurrentMembers();

    expect(members).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// describe: computeDelta
// ---------------------------------------------------------------------------

describe("computeDelta", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  it("correctly partitions members into toAdd, toRemove, and unchanged", async () => {
    // Current group: U01 (stays), U02 (will be removed)
    // Desired: alice -> U01 (unchanged), bob -> U03 (new)
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: ["U01", "U02"] });

    mockLookupByEmail
      .mockResolvedValueOnce({ user: { id: "U01" } }) // alice
      .mockResolvedValueOnce({ user: { id: "U03" } }); // bob

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta(
      [makeMember("alice@acme.com"), makeMember("bob@acme.com")],
      {}
    );

    expect(delta.unchanged).toContain("U01");
    expect(delta.toAdd).toContain("U03");
    expect(delta.toRemove).toContain("U02");
    // U02 not desired
    expect(delta.toAdd).not.toContain("U02");
    expect(delta.unchanged).not.toContain("U02");
  });

  it("puts all desired users in toAdd when group is currently empty", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: [] });
    mockLookupByEmail.mockResolvedValueOnce({ user: { id: "U10" } });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta([makeMember("new@acme.com")], {});

    expect(delta.toAdd).toEqual(["U10"]);
    expect(delta.toRemove).toEqual([]);
    expect(delta.unchanged).toEqual([]);
  });

  it("puts all current users in toRemove when source is empty", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: ["U01", "U02"] });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta([], {});

    expect(delta.toRemove).toContain("U01");
    expect(delta.toRemove).toContain("U02");
    expect(delta.toAdd).toEqual([]);
    expect(delta.unchanged).toEqual([]);
  });

  it("skips unresolvable members — they do not appear in toAdd", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: [] });
    mockLookupByEmail.mockRejectedValueOnce(
      makeSlackPlatformError("users_not_found")
    );

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta([makeMember("ghost@acme.com")], {});

    expect(delta.toAdd).toHaveLength(0);
  });

  it("produces fully empty delta when source and current are identical", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: ["U01"] });
    mockLookupByEmail.mockResolvedValueOnce({ user: { id: "U01" } });

    const provider = createSlackClient(makeConfig(), logger);
    const delta = await provider.computeDelta([makeMember("same@acme.com")], {});

    expect(delta.toAdd).toEqual([]);
    expect(delta.toRemove).toEqual([]);
    expect(delta.unchanged).toEqual(["U01"]);
  });
});

// ---------------------------------------------------------------------------
// describe: applySync
// ---------------------------------------------------------------------------

describe("applySync", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  // Helper: set up getUsergroupId to succeed with "S01"
  function stubGroupId() {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
  }

  it("prevents empty user group: skips all removals when final list would be empty", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toRemove: ["U01"], toAdd: [], unchanged: [] },
      false
    );

    expect(mockUsergroupsUsersUpdate).not.toHaveBeenCalled();
    expect(result.skipped).toContain("U01");

    const warnEntries = logger.getEntries().filter((e) => e.level === "warn");
    const messages = warnEntries.map((e) => e.message);
    expect(messages.some((m) => m.toLowerCase().includes("at least one member"))).toBe(true);
  });

  it("treats Slack API failure as atomic — all identities (toAdd + toRemove) go to failed", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockRejectedValueOnce(
      new Error("internal error")
    );

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U02", "U03"], toRemove: ["U04"], unchanged: [] },
      false
    );

    expect(result.failed).toHaveLength(3);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);

    for (const failed of result.failed) {
      expect(failed.error).toContain("usergroups.users.update failed");
    }

    const identities = result.failed.map((f) => f.identity);
    expect(identities).toContain("U02");
    expect(identities).toContain("U03");
    expect(identities).toContain("U04");
  });

  it("in dry run makes no API calls and puts all toAdd + toRemove in skipped", async () => {
    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U10", "U11"], toRemove: ["U12"], unchanged: ["U13"] },
      true
    );

    expect(mockUsergroupsUsersUpdate).not.toHaveBeenCalled();
    expect(mockUsergroupsList).not.toHaveBeenCalled();
    expect(result.skipped).toContain("U10");
    expect(result.skipped).toContain("U11");
    expect(result.skipped).toContain("U12");
    expect(result.dryRun).toBe(true);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it("triggers threshold guard when removals exceed 5 and exceed the percent threshold", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    // 15 removals, 5 unchanged = 75% removal rate, which exceeds 50% threshold
    const toRemove = Array.from({ length: 15 }, (_, i) => `U${i + 100}`);
    const unchanged = Array.from({ length: 5 }, (_, i) => `U${i + 200}`);

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: [], toRemove, unchanged },
      false
    );

    expect(mockUsergroupsUsersUpdate).not.toHaveBeenCalled();
    expect(result.skipped).toHaveLength(toRemove.length); // toAdd is empty
    for (const id of toRemove) {
      expect(result.skipped).toContain(id);
    }

    const errorEntries = logger.getEntries().filter((e) => e.level === "error");
    expect(errorEntries.length).toBeGreaterThanOrEqual(1);
    expect(errorEntries.some((e) => e.message.toLowerCase().includes("threshold"))).toBe(true);
  });

  it("does NOT trigger threshold guard when removals are 5 or fewer (even if percent is high)", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    // 4 removals, 1 unchanged = 80% — but <=5 removals, so guard must not fire
    const toRemove = ["U01", "U02", "U03", "U04"];
    const unchanged = ["U05"];

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: [], toRemove, unchanged },
      false
    );

    expect(mockUsergroupsUsersUpdate).toHaveBeenCalledOnce();
    expect(result.removed).toEqual(toRemove);
    expect(result.skipped).toEqual([]);
  });

  it("succeeds and populates added/removed on a normal sync", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U20", "U21"], toRemove: ["U22"], unchanged: ["U23"] },
      false
    );

    expect(result.added).toEqual(["U20", "U21"]);
    expect(result.removed).toEqual(["U22"]);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([]);

    // Verify the update was called with the correct joined user IDs (unchanged + toAdd)
    expect(mockUsergroupsUsersUpdate).toHaveBeenCalledWith({
      usergroup: "S01",
      users: "U23,U20,U21",
    });
  });

  it("sets provider to 'slack' in all results", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U30"], toRemove: [], unchanged: ["U31"] },
      false
    );

    expect(result.provider).toBe("slack");
  });

  it("does not trigger threshold guard when there are no current members", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    // toRemove=0, unchanged=0 -> currentMemberCount=0 -> guard skipped
    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U40"], toRemove: [], unchanged: [] },
      false
    );

    expect(mockUsergroupsUsersUpdate).toHaveBeenCalledOnce();
    expect(result.added).toEqual(["U40"]);
  });

  it("marks atomic failure as retryable when error has a retryable status code", async () => {
    stubGroupId();
    // Use fake timers to eliminate actual retry delay overhead while still
    // exercising the retryable-flag path in the catch block.
    vi.useFakeTimers();

    const retryableErr = new Error("rate limited");
    (retryableErr as unknown as Record<string, unknown>).status = 429;
    // Reject on every call so all retry attempts fail and the error propagates
    mockUsergroupsUsersUpdate.mockRejectedValue(retryableErr);

    const provider = createSlackClient(makeConfig(), logger);

    const applyPromise = provider.applySync(
      { toAdd: ["U50"], toRemove: ["U51"], unchanged: [] },
      false
    );

    // Advance through all retry delays (maxRetries=3, baseDelayMs=1000)
    await vi.runAllTimersAsync();

    const result = await applyPromise;

    vi.useRealTimers();

    expect(result.failed).toHaveLength(2);
    for (const failed of result.failed) {
      expect(failed.retryable).toBe(true);
    }
  });

  it("does not set retryable flag when error has a non-retryable status", async () => {
    stubGroupId();
    const nonRetryableErr = new Error("bad request");
    // No status property — not in retryable list
    mockUsergroupsUsersUpdate.mockRejectedValueOnce(nonRetryableErr);

    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync(
      { toAdd: ["U60"], toRemove: [], unchanged: [] },
      false
    );

    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].retryable).toBeUndefined();
  });

  it("threshold guard skips toAdd items as well when triggered", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const toRemove = Array.from({ length: 10 }, (_, i) => `U${i + 300}`);
    const unchanged = Array.from({ length: 2 }, (_, i) => `U${i + 400}`);
    const toAdd = ["UNEW1", "UNEW2"];

    // 10 / (10+2) = 83% > 50% and >5 removals -> guard fires
    const provider = createSlackClient(makeConfig(), logger);
    const result = await provider.applySync({ toAdd, toRemove, unchanged }, false);

    expect(mockUsergroupsUsersUpdate).not.toHaveBeenCalled();
    // Both toAdd and toRemove should appear in skipped
    for (const id of [...toAdd, ...toRemove]) {
      expect(result.skipped).toContain(id);
    }
  });

  it("dry run result has dryRun=true and normal run has dryRun=false", async () => {
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider = createSlackClient(makeConfig(), logger);

    const dryResult = await provider.applySync(
      { toAdd: [], toRemove: [], unchanged: [] },
      true
    );
    expect(dryResult.dryRun).toBe(true);

    // Fresh client for non-dry run
    vi.clearAllMocks();
    stubGroupId();
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider2 = createSlackClient(makeConfig(), logger);
    const liveResult = await provider2.applySync(
      { toAdd: ["U70"], toRemove: [], unchanged: ["U71"] },
      false
    );
    expect(liveResult.dryRun).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// describe: createSlackClient — integration / cross-cutting
// ---------------------------------------------------------------------------

describe("createSlackClient integration", () => {
  let logger: AuditLogger;

  beforeEach(() => {
    vi.clearAllMocks();
    logger = new AuditLogger();
  });

  it("end-to-end: resolves members, computes delta, and applies sync", async () => {
    // getUsergroupId
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    // getCurrentMembers returns U01 (will remain) and U02 (will be removed)
    mockUsergroupsUsersList.mockResolvedValueOnce({ users: ["U01", "U02"] });
    // resolveUserId for alice -> U01, bob -> U03
    mockLookupByEmail
      .mockResolvedValueOnce({ user: { id: "U01" } })
      .mockResolvedValueOnce({ user: { id: "U03" } });

    mockUsergroupsUsersUpdate.mockResolvedValue({});

    const provider = createSlackClient(makeConfig(), logger);

    const delta = await provider.computeDelta(
      [makeMember("alice@acme.com"), makeMember("bob@acme.com")],
      {}
    );

    expect(delta.unchanged).toContain("U01");
    expect(delta.toAdd).toContain("U03");
    expect(delta.toRemove).toContain("U02");

    const result = await provider.applySync(delta, false);

    expect(result.added).toContain("U03");
    expect(result.removed).toContain("U02");
    expect(result.failed).toEqual([]);
    expect(mockUsergroupsUsersUpdate).toHaveBeenCalledOnce();
  });

  it("uses a custom removalThresholdPercent from config", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersUpdate.mockResolvedValue({});

    // 10 removals, 10 unchanged = 50% — at exactly 80% threshold, should NOT trigger
    const toRemove = Array.from({ length: 10 }, (_, i) => `UR${i}`);
    const unchanged = Array.from({ length: 10 }, (_, i) => `UK${i}`);

    const provider = createSlackClient(
      makeConfig({ removalThresholdPercent: 80 }),
      logger
    );
    const result = await provider.applySync({ toAdd: [], toRemove, unchanged }, false);

    // 50% is not > 80%, so update should be called
    expect(mockUsergroupsUsersUpdate).toHaveBeenCalledOnce();
    expect(result.removed).toEqual(toRemove);
  });

  it("each client instance maintains independent caches", async () => {
    mockUsergroupsList.mockResolvedValue({
      usergroups: [{ handle: "eng", id: "S01" }],
    });
    mockUsergroupsUsersList.mockResolvedValue({ users: [] });
    mockLookupByEmail.mockResolvedValue({ user: { id: "U99" } });

    // Two separate client instances
    const providerA = createSlackClient(makeConfig(), new AuditLogger());
    const providerB = createSlackClient(makeConfig(), new AuditLogger());

    await providerA.computeDelta([makeMember("shared@acme.com")], {});
    await providerB.computeDelta([makeMember("shared@acme.com")], {});

    // Each instance queries independently — lookupByEmail called twice (once per client)
    expect(mockLookupByEmail).toHaveBeenCalledTimes(2);
  });
});
