// §5.5.6 — GitHub Teams Target Provider tests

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
  summary: {
    addRaw: vi.fn().mockReturnThis(),
    write: vi.fn().mockResolvedValue(undefined),
  },
}));

const {
  mockSearchUsers,
  mockListMembersInOrg,
  mockAddMembership,
  mockRemoveMembership,
  mockPaginate,
} = vi.hoisted(() => ({
  mockSearchUsers: vi.fn(),
  mockListMembersInOrg: vi.fn(),
  mockAddMembership: vi.fn(),
  mockRemoveMembership: vi.fn(),
  mockPaginate: vi.fn(),
}));

vi.mock("@octokit/rest", () => ({
  Octokit: vi.fn().mockImplementation(() => ({
    rest: {
      search: { users: mockSearchUsers },
      teams: {
        listMembersInOrg: mockListMembersInOrg,
        addOrUpdateMembershipForUserInOrg: mockAddMembership,
        removeMembershipForUserInOrg: mockRemoveMembership,
      },
    },
    paginate: mockPaginate,
  })),
}));

import { createGitHubClient } from "../providers/github";
import { AuditLogger } from "../logger";
import {
  normalizeEmail,
  castGitHubUsername,
  NormalizedEmail,
  IdentityMapping,
  GroupMember,
  SyncDelta,
} from "../types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type GitHubClientConfig = Parameters<typeof createGitHubClient>[0];

const makeConfig = (overrides: Partial<GitHubClientConfig> = {}): GitHubClientConfig => ({
  org: "myorg",
  teamSlug: "myteam",
  token: "ghp_test",
  enabled: true,
  removalThresholdPercent: 50,
  ...overrides,
});

const makeMember = (
  email: string,
  role: "OWNER" | "MANAGER" | "MEMBER" = "MEMBER"
): GroupMember => ({
  email: normalizeEmail(email),
  role,
});

/** Build a SyncDelta using plain strings cast as GitHubUsername. */
function makeDelta(
  toAdd: string[],
  toRemove: string[],
  unchanged: string[]
): SyncDelta {
  return {
    toAdd: toAdd.map(castGitHubUsername),
    toRemove: toRemove.map(castGitHubUsername),
    unchanged: unchanged.map(castGitHubUsername),
  };
}

/** Shorthand: create a fresh client + logger pair. */
function makeClient(configOverrides: Partial<GitHubClientConfig> = {}) {
  const logger = new AuditLogger();
  const client = createGitHubClient(makeConfig(configOverrides), logger);
  return { client, logger };
}

// ---------------------------------------------------------------------------
// resolveUsername — exercised indirectly through computeDelta
// ---------------------------------------------------------------------------

describe("resolveUsername", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // §5.5.6 test 1 — explicit identity mapping takes precedence
  it("prefers explicit mapping over API search", async () => {
    const { client } = makeClient();

    const identityMap: Record<NormalizedEmail, IdentityMapping> = {
      [normalizeEmail("alice@acme.com")]: { github: "alice-gh" },
    };

    // Paginate returns current team with no overlap so alice lands in toAdd
    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("alice@acme.com")],
      identityMap
    );

    // The resolved username should be the lowercase version of the explicit mapping
    expect(delta.toAdd).toContain("alice-gh");
    // Search API must never be called when an explicit mapping exists
    expect(mockSearchUsers).not.toHaveBeenCalled();
  });

  it("lowercases the explicit mapping value", async () => {
    const { client } = makeClient();

    const identityMap: Record<NormalizedEmail, IdentityMapping> = {
      [normalizeEmail("bob@acme.com")]: { github: "BobUpper" },
    };

    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("bob@acme.com")],
      identityMap
    );

    expect(delta.toAdd).toContain("bobupper");
    expect(mockSearchUsers).not.toHaveBeenCalled();
  });

  // §5.5.6 test 2 — falls back to GitHub search API
  it("falls back to GitHub search when no identity mapping exists", async () => {
    const { client } = makeClient();

    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "BobSmith" }] },
    });
    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("bob@acme.com")],
      {}
    );

    expect(mockSearchUsers).toHaveBeenCalledOnce();
    // Login should be lowercased
    expect(delta.toAdd).toContain("bobsmith");
  });

  it("passes the correct search query to the API", async () => {
    const { client } = makeClient();

    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "carol" }] },
    });
    mockPaginate.mockResolvedValue([]);

    await client.computeDelta([makeMember("carol@acme.com")], {});

    expect(mockSearchUsers).toHaveBeenCalledWith(
      expect.objectContaining({
        q: "carol@acme.com+in:email",
        per_page: 1,
      })
    );
  });

  // §5.5.6 test 3 — caches API results
  it("caches API results and calls search exactly once for duplicate emails", async () => {
    const { client } = makeClient();

    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "dave" }] },
    });
    mockPaginate.mockResolvedValue([]);

    // Two members with the same email address
    const members = [
      makeMember("dave@acme.com"),
      makeMember("dave@acme.com"),
    ];

    await client.computeDelta(members, {});

    // Despite two members with the same email, API called only once
    expect(mockSearchUsers).toHaveBeenCalledOnce();
  });

  it("cache persists across multiple computeDelta calls on the same client", async () => {
    const { client } = makeClient();

    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "eve" }] },
    });
    mockPaginate.mockResolvedValue([]);

    await client.computeDelta([makeMember("eve@acme.com")], {});
    await client.computeDelta([makeMember("eve@acme.com")], {});

    expect(mockSearchUsers).toHaveBeenCalledOnce();
  });

  // §5.5.6 test 4 — returns null and warns on search failure
  it("returns null and calls logger.warn when search API throws a non-retryable error", async () => {
    const { client, logger } = makeClient();

    const apiError = Object.assign(new Error("Forbidden"), { status: 403 });
    mockSearchUsers.mockRejectedValue(apiError);
    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("frank@acme.com")],
      {}
    );

    // Unresolvable member is silently dropped from the desired set
    expect(delta.toAdd).toHaveLength(0);

    const warnEntries = logger
      .getEntries()
      .filter((e) => e.level === "warn" && e.action === "resolve_identity");
    expect(warnEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const warnEntry = warnEntries[0]!;
    expect(warnEntry.message).toContain("Failed to resolve");
    expect(warnEntry.identity).toBe("frank@acme.com");
  });

  it("caches null result after a failed search (no retry on subsequent call)", async () => {
    const { client } = makeClient();

    const apiError = Object.assign(new Error("Not Found"), { status: 404 });
    mockSearchUsers.mockRejectedValue(apiError);
    mockPaginate.mockResolvedValue([]);

    // First call triggers the failure
    await client.computeDelta([makeMember("ghost@acme.com")], {});
    // Second call on same client — cache should prevent a second API hit
    await client.computeDelta([makeMember("ghost@acme.com")], {});

    expect(mockSearchUsers).toHaveBeenCalledOnce();
  });

  it("returns null and warns when search returns an empty items array", async () => {
    const { client, logger } = makeClient();

    mockSearchUsers.mockResolvedValue({ data: { items: [] } });
    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("nobody@acme.com")],
      {}
    );

    expect(delta.toAdd).toHaveLength(0);

    const warnEntries = logger
      .getEntries()
      .filter((e) => e.level === "warn" && e.action === "resolve_identity");
    expect(warnEntries).toHaveLength(1);
  });

  it("identity mapping without github field falls through to API search", async () => {
    const { client } = makeClient();

    const identityMap: Record<NormalizedEmail, IdentityMapping> = {
      [normalizeEmail("partial@acme.com")]: { slack_email: "partial@work.com" },
    };

    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "partialuser" }] },
    });
    mockPaginate.mockResolvedValue([]);

    await client.computeDelta([makeMember("partial@acme.com")], identityMap);

    expect(mockSearchUsers).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// getCurrentMembers
// ---------------------------------------------------------------------------

describe("getCurrentMembers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns lowercased member logins from paginated result", async () => {
    const { client } = makeClient();

    mockPaginate.mockResolvedValue([
      { login: "Alice" },
      { login: "BOB" },
      { login: "carol" },
    ]);

    const members = await client.getCurrentMembers();

    expect(members).toEqual(["alice", "bob", "carol"]);
  });

  it("returns an empty array when the team has no members", async () => {
    const { client } = makeClient();

    mockPaginate.mockResolvedValue([]);

    const members = await client.getCurrentMembers();

    expect(members).toEqual([]);
  });

  it("calls paginate with the correct org and team_slug parameters", async () => {
    const { client } = makeClient({ org: "testorg", teamSlug: "testteam" });

    mockPaginate.mockResolvedValue([]);

    await client.getCurrentMembers();

    expect(mockPaginate).toHaveBeenCalledWith(
      mockListMembersInOrg,
      expect.objectContaining({ org: "testorg", team_slug: "testteam" })
    );
  });
});

// ---------------------------------------------------------------------------
// computeDelta
// ---------------------------------------------------------------------------

describe("computeDelta", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // §5.5.6 test 5 — correct partitioning
  it("correctly partitions members into toAdd, toRemove, and unchanged", async () => {
    const { client } = makeClient();

    // Source resolves to alice, bob, carol
    mockSearchUsers
      .mockResolvedValueOnce({ data: { items: [{ login: "alice" }] } })
      .mockResolvedValueOnce({ data: { items: [{ login: "bob" }] } })
      .mockResolvedValueOnce({ data: { items: [{ login: "carol" }] } });

    // Current team = bob, dave
    mockPaginate.mockResolvedValue([{ login: "bob" }, { login: "dave" }]);

    const delta = await client.computeDelta(
      [
        makeMember("alice@acme.com"),
        makeMember("bob@acme.com"),
        makeMember("carol@acme.com"),
      ],
      {}
    );

    expect(delta.toAdd.sort()).toEqual(["alice", "carol"].sort());
    expect(delta.toRemove).toEqual(["dave"]);
    expect(delta.unchanged).toEqual(["bob"]);
  });

  it("places all source members in toAdd when team is empty", async () => {
    const { client } = makeClient();

    mockSearchUsers
      .mockResolvedValueOnce({ data: { items: [{ login: "alice" }] } })
      .mockResolvedValueOnce({ data: { items: [{ login: "bob" }] } });

    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("alice@acme.com"), makeMember("bob@acme.com")],
      {}
    );

    expect(delta.toAdd.sort()).toEqual(["alice", "bob"].sort());
    expect(delta.toRemove).toEqual([]);
    expect(delta.unchanged).toEqual([]);
  });

  it("places all current members in toRemove when source is empty", async () => {
    const { client } = makeClient();

    mockPaginate.mockResolvedValue([{ login: "alice" }, { login: "bob" }]);

    const delta = await client.computeDelta([], {});

    expect(delta.toAdd).toEqual([]);
    expect(delta.toRemove.sort()).toEqual(["alice", "bob"].sort());
    expect(delta.unchanged).toEqual([]);
  });

  it("returns all unchanged when source and current are identical", async () => {
    const { client } = makeClient();

    mockSearchUsers
      .mockResolvedValueOnce({ data: { items: [{ login: "alice" }] } })
      .mockResolvedValueOnce({ data: { items: [{ login: "bob" }] } });

    mockPaginate.mockResolvedValue([{ login: "alice" }, { login: "bob" }]);

    const delta = await client.computeDelta(
      [makeMember("alice@acme.com"), makeMember("bob@acme.com")],
      {}
    );

    expect(delta.toAdd).toEqual([]);
    expect(delta.toRemove).toEqual([]);
    expect(delta.unchanged.sort()).toEqual(["alice", "bob"].sort());
  });

  it("excludes unresolvable members from toAdd", async () => {
    const { client } = makeClient();

    // alice resolves; frank does not
    mockSearchUsers
      .mockResolvedValueOnce({ data: { items: [{ login: "alice" }] } })
      .mockRejectedValueOnce(
        Object.assign(new Error("Forbidden"), { status: 403 })
      );

    mockPaginate.mockResolvedValue([]);

    const delta = await client.computeDelta(
      [makeMember("alice@acme.com"), makeMember("frank@acme.com")],
      {}
    );

    expect(delta.toAdd).toEqual(["alice"]);
  });

  it("username comparison is case-insensitive (both sides lowercased)", async () => {
    const { client } = makeClient();

    // API returns mixed-case login
    mockSearchUsers.mockResolvedValue({
      data: { items: [{ login: "AliceMixed" }] },
    });

    // Current team member stored with uppercase
    mockPaginate.mockResolvedValue([{ login: "ALICEMIXED" }]);

    const delta = await client.computeDelta([makeMember("alice@acme.com")], {});

    // Both sides normalise to "alicemixed" — should be unchanged, not toAdd/toRemove
    expect(delta.unchanged).toContain("alicemixed");
    expect(delta.toAdd).toHaveLength(0);
    expect(delta.toRemove).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// applySync — dry run
// ---------------------------------------------------------------------------

describe("applySync — dry run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // §5.5.6 test 6
  it("makes no API calls and returns all items as skipped", async () => {
    const { client } = makeClient();

    const delta = makeDelta(["alice", "bob"], ["dave"], []);

    const result = await client.applySync(delta, true);

    expect(mockAddMembership).not.toHaveBeenCalled();
    expect(mockRemoveMembership).not.toHaveBeenCalled();

    expect(result.dryRun).toBe(true);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.skipped.sort()).toEqual(["alice", "bob", "dave"].sort());
  });

  it("returns a result with provider set to 'github'", async () => {
    const { client } = makeClient();

    const result = await client.applySync(makeDelta([], [], []), true);

    expect(result.provider).toBe("github");
  });
});

// ---------------------------------------------------------------------------
// applySync — threshold guard
// ---------------------------------------------------------------------------

describe("applySync — threshold guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // §5.5.6 test 8 — threshold triggered
  it("blocks sync and skips all when removals exceed threshold percentage and count > 5", async () => {
    const { client, logger } = makeClient({ removalThresholdPercent: 50 });

    // 15 removals / (15 + 5) = 75% > 50%, and 15 > 5
    const toRemove = Array.from({ length: 15 }, (_, i) => `user${i}`);
    const unchanged = Array.from({ length: 5 }, (_, i) => `stable${i}`);

    const delta = makeDelta([], toRemove, unchanged);

    const result = await client.applySync(delta, false);

    expect(mockAddMembership).not.toHaveBeenCalled();
    expect(mockRemoveMembership).not.toHaveBeenCalled();

    expect(result.skipped).toHaveLength(toRemove.length);
    expect(result.added).toHaveLength(0);
    expect(result.removed).toHaveLength(0);

    const errorEntries = logger
      .getEntries()
      .filter(
        (e) =>
          e.level === "error" &&
          e.action === "threshold_guard" &&
          e.message.includes("Threshold guard triggered")
      );
    expect(errorEntries).toHaveLength(1);
  });

  it("includes toAdd items in skipped when threshold guard fires", async () => {
    const { client } = makeClient({ removalThresholdPercent: 50 });

    const toRemove = Array.from({ length: 15 }, (_, i) => `rem${i}`);
    const delta = makeDelta(["newuser"], toRemove, Array.from({ length: 5 }, (_, i) => `stable${i}`));

    const result = await client.applySync(delta, false);

    expect(result.skipped).toContain("newuser");
  });

  it("logs the computed percentage in the threshold guard error message", async () => {
    const { client, logger } = makeClient({ removalThresholdPercent: 50 });

    // 15/20 = 75%
    const toRemove = Array.from({ length: 15 }, (_, i) => `user${i}`);
    const unchanged = Array.from({ length: 5 }, (_, i) => `stable${i}`);

    await client.applySync(makeDelta([], toRemove, unchanged), false);

    const guardEntries = logger
      .getEntries()
      .filter((e) => e.level === "error" && e.action === "threshold_guard");

    expect(guardEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const guardEntry = guardEntries[0]!;
    expect(guardEntry.message).toContain("75%");
    expect(guardEntry.message).toContain("50%");
  });

  // §5.5.6 test 9 — does NOT trigger when removals <= 5
  it("does NOT trigger threshold guard when removal count is 5 or fewer", async () => {
    const { client, logger } = makeClient({ removalThresholdPercent: 50 });

    // 4 removals / (4 + 1) = 80% but count is <= 5 — guard should be bypassed
    const delta = makeDelta([], ["r1", "r2", "r3", "r4"], ["s1"]);

    mockRemoveMembership.mockResolvedValue(undefined);

    const result = await client.applySync(delta, false);

    expect(mockRemoveMembership).toHaveBeenCalledTimes(4);

    const guardEntries = logger
      .getEntries()
      .filter((e) => e.action === "threshold_guard");
    expect(guardEntries).toHaveLength(0);

    expect(result.removed).toHaveLength(4);
  });

  it("does NOT trigger threshold guard when removal percent is exactly at threshold", async () => {
    const { client } = makeClient({ removalThresholdPercent: 50 });

    // 10 removals / (10 + 10) = exactly 50% — must NOT exceed threshold
    const delta = makeDelta(
      [],
      Array.from({ length: 10 }, (_, i) => `rem${i}`),
      Array.from({ length: 10 }, (_, i) => `stable${i}`)
    );

    mockRemoveMembership.mockResolvedValue(undefined);

    const result = await client.applySync(delta, false);

    // 10 > 5, but 50% is NOT > 50%, so mutations proceed
    expect(mockRemoveMembership).toHaveBeenCalledTimes(10);
    expect(result.removed).toHaveLength(10);
  });

  it("does NOT trigger threshold guard when currentMemberCount is 0", async () => {
    const { client } = makeClient({ removalThresholdPercent: 50 });

    // Edge case: empty team, nothing to remove either
    const delta = makeDelta(["newuser"], [], []);

    mockAddMembership.mockResolvedValue(undefined);

    const result = await client.applySync(delta, false);

    expect(result.added).toEqual(["newuser"]);
  });
});

// ---------------------------------------------------------------------------
// applySync — successful mutations
// ---------------------------------------------------------------------------

describe("applySync — successful mutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("adds all members in delta.toAdd and records them in result.added", async () => {
    const { client } = makeClient();

    mockAddMembership.mockResolvedValue(undefined);

    const delta = makeDelta(["alice", "bob"], [], []);

    const result = await client.applySync(delta, false);

    expect(mockAddMembership).toHaveBeenCalledTimes(2);
    expect(result.added.sort()).toEqual(["alice", "bob"].sort());
    expect(result.failed).toHaveLength(0);
  });

  it("calls addOrUpdateMembershipForUserInOrg with correct parameters", async () => {
    const { client } = makeClient({ org: "myorg", teamSlug: "myteam" });

    mockAddMembership.mockResolvedValue(undefined);

    await client.applySync(makeDelta(["alice"], [], []), false);

    expect(mockAddMembership).toHaveBeenCalledWith(
      expect.objectContaining({
        org: "myorg",
        team_slug: "myteam",
        username: "alice",
        role: "member",
      })
    );
  });

  it("removes all members in delta.toRemove and records them in result.removed", async () => {
    const { client } = makeClient();

    mockRemoveMembership.mockResolvedValue(undefined);

    // 4 removals, 2 unchanged — stays under the >5 removal threshold check
    const delta = makeDelta([], ["dave", "eve", "frank", "grace"], ["stable1", "stable2"]);

    const result = await client.applySync(delta, false);

    expect(mockRemoveMembership).toHaveBeenCalledTimes(4);
    expect(result.removed.sort()).toEqual(["dave", "eve", "frank", "grace"].sort());
    expect(result.failed).toHaveLength(0);
  });

  it("calls removeMembershipForUserInOrg with correct parameters", async () => {
    const { client } = makeClient({ org: "myorg", teamSlug: "myteam" });

    mockRemoveMembership.mockResolvedValue(undefined);

    // 1 removal with enough unchanged members to not trigger threshold
    const delta = makeDelta([], ["dave"], ["s1"]);

    await client.applySync(delta, false);

    expect(mockRemoveMembership).toHaveBeenCalledWith(
      expect.objectContaining({
        org: "myorg",
        team_slug: "myteam",
        username: "dave",
      })
    );
  });

  it("logs an info audit entry for each successful add", async () => {
    const { client, logger } = makeClient();

    mockAddMembership.mockResolvedValue(undefined);

    await client.applySync(makeDelta(["alice"], [], []), false);

    const addEntries = logger
      .getEntries()
      .filter((e) => e.level === "info" && e.action === "add_member");
    expect(addEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(addEntries[0]!.identity).toBe("alice");
  });

  it("logs an info audit entry for each successful remove", async () => {
    const { client, logger } = makeClient();

    mockRemoveMembership.mockResolvedValue(undefined);

    const delta = makeDelta([], ["dave"], ["s1"]);

    await client.applySync(delta, false);

    const removeEntries = logger
      .getEntries()
      .filter((e) => e.level === "info" && e.action === "remove_member");
    expect(removeEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(removeEntries[0]!.identity).toBe("dave");
  });

  it("returns empty failed and skipped arrays on full success", async () => {
    const { client } = makeClient();

    mockAddMembership.mockResolvedValue(undefined);
    mockRemoveMembership.mockResolvedValue(undefined);

    const delta = makeDelta(["alice"], ["dave"], ["bob"]);

    const result = await client.applySync(delta, false);

    expect(result.failed).toHaveLength(0);
    expect(result.skipped).toHaveLength(0);
    expect(result.dryRun).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// applySync — per-user failure isolation
// ---------------------------------------------------------------------------

describe("applySync — failure isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // §5.5.6 test 7 — add failures are isolated per user
  it("isolates add failures: failed user is recorded but other adds still proceed", async () => {
    const { client } = makeClient();

    const addError = Object.assign(new Error("Unprocessable"), { status: 422 });

    // First call rejects, second resolves
    mockAddMembership
      .mockRejectedValueOnce(addError)
      .mockResolvedValueOnce(undefined);

    const delta = makeDelta(["alice", "bob"], [], []);

    const result = await client.applySync(delta, false);

    expect(result.added).toEqual(["bob"]);
    expect(result.failed).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const failed0 = result.failed[0]!;
    expect(failed0.identity).toBe("alice");
    expect(failed0.error).toContain("addOrUpdateMembershipForUserInOrg failed:");
  });

  it("includes the HTTP status code in the failed entry error message for add", async () => {
    const { client } = makeClient();

    const addError = Object.assign(new Error("Not Found"), { status: 404 });
    mockAddMembership.mockRejectedValue(addError);

    const result = await client.applySync(makeDelta(["alice"], [], []), false);

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(result.failed[0]!.error).toContain("404");
  });

  // §5.5.6 test 10 — remove failures
  it("records failed removals with the correct error message prefix", async () => {
    const { client } = makeClient();

    const removeError = Object.assign(new Error("Forbidden"), { status: 403 });
    mockRemoveMembership.mockRejectedValue(removeError);

    // 1 removal — does not trigger threshold guard (count <= 5)
    const delta = makeDelta([], ["dave"], ["s1"]);

    const result = await client.applySync(delta, false);

    expect(result.removed).toHaveLength(0);
    expect(result.failed).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const removeFailed0 = result.failed[0]!;
    expect(removeFailed0.identity).toBe("dave");
    expect(removeFailed0.error).toContain("removeMembershipForUserInOrg failed:");
    expect(removeFailed0.error).toContain("403");
  });

  it("isolates remove failures: failed user is recorded but other removes still proceed", async () => {
    const { client } = makeClient();

    const removeError = Object.assign(new Error("Forbidden"), { status: 403 });

    mockRemoveMembership
      .mockRejectedValueOnce(removeError)
      .mockResolvedValueOnce(undefined);

    // 2 removals, 2 unchanged — stays under threshold
    const delta = makeDelta([], ["dave", "eve"], ["s1", "s2"]);

    const result = await client.applySync(delta, false);

    expect(result.removed).toEqual(["eve"]);
    expect(result.failed).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(result.failed[0]!.identity).toBe("dave");
  });

  it("logs an error audit entry for each failed add", async () => {
    const { client, logger } = makeClient();

    const addError = Object.assign(new Error("Bad Request"), { status: 422 });
    mockAddMembership.mockRejectedValue(addError);

    await client.applySync(makeDelta(["alice"], [], []), false);

    const errorEntries = logger
      .getEntries()
      .filter((e) => e.level === "error" && e.action === "add_member");
    expect(errorEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(errorEntries[0]!.identity).toBe("alice");
  });

  it("logs an error audit entry for each failed remove", async () => {
    const { client, logger } = makeClient();

    const removeError = Object.assign(new Error("Forbidden"), { status: 403 });
    mockRemoveMembership.mockRejectedValue(removeError);

    const delta = makeDelta([], ["dave"], ["s1"]);

    await client.applySync(delta, false);

    const errorEntries = logger
      .getEntries()
      .filter((e) => e.level === "error" && e.action === "remove_member");
    expect(errorEntries).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(errorEntries[0]!.identity).toBe("dave");
  });

  it("marks non-retryable errors without retryable flag on the failed entry", async () => {
    const { client } = makeClient();

    // 403 is NOT in retryableStatuses [429, 500, 502, 503, 408]
    const addError = Object.assign(new Error("Forbidden"), { status: 403 });
    mockAddMembership.mockRejectedValue(addError);

    const result = await client.applySync(makeDelta(["alice"], [], []), false);

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(result.failed[0]!.retryable).toBeUndefined();
  });

  it("marks retryable errors with retryable:true on the failed entry", async () => {
    const { client } = makeClient();

    // 429 IS in retryableStatuses — but withRetry will exhaust retries and re-throw
    const rateLimitError = Object.assign(new Error("Rate Limited"), {
      status: 429,
    });
    // Return a non-retryable error after the first rejection so retries give up
    // immediately. We do this by exhausting maxRetries via repeated rejections.
    mockAddMembership.mockRejectedValue(rateLimitError);

    const result = await client.applySync(makeDelta(["alice"], [], []), false);

    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(result.failed[0]!.retryable).toBe(true);
  }, 30_000 /* allow up to 30 s for retry back-off in tests */);

  it("handles add errors without a status property (uses 'unknown')", async () => {
    const { client } = makeClient();

    // Plain Error with no status field — isRetryableError returns false so thrown immediately
    mockAddMembership.mockRejectedValue(new Error("Network error"));

    const result = await client.applySync(makeDelta(["alice"], [], []), false);

    expect(result.failed).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    const noStatusFailed = result.failed[0]!;
    expect(noStatusFailed.error).toContain("unknown");
    expect(noStatusFailed.error).toContain("Network error");
  });

  it("handles remove errors without a status property (uses 'unknown')", async () => {
    const { client } = makeClient();

    mockRemoveMembership.mockRejectedValue(new Error("Network error"));

    const delta = makeDelta([], ["dave"], ["s1"]);

    const result = await client.applySync(delta, false);

    expect(result.failed).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(result.failed[0]!.error).toContain("unknown");
  });

  it("accumulates multiple failures across both add and remove in a single sync", async () => {
    const { client } = makeClient();

    const addError = Object.assign(new Error("Forbidden"), { status: 403 });
    const removeError = Object.assign(new Error("Not Found"), { status: 404 });

    mockAddMembership.mockRejectedValue(addError);
    mockRemoveMembership.mockRejectedValue(removeError);

    // 1 add + 1 remove, 2 unchanged to stay under threshold
    const delta = makeDelta(["alice"], ["dave"], ["s1", "s2"]);

    const result = await client.applySync(delta, false);

    expect(result.failed).toHaveLength(2);
    const identities = result.failed.map((f) => f.identity).sort();
    expect(identities).toEqual(["alice", "dave"].sort());
  });
});

// ---------------------------------------------------------------------------
// createGitHubClient — construction and provider interface
// ---------------------------------------------------------------------------

describe("createGitHubClient — provider interface", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns an object exposing getCurrentMembers, computeDelta, and applySync", () => {
    const { client } = makeClient();

    expect(typeof client.getCurrentMembers).toBe("function");
    expect(typeof client.computeDelta).toBe("function");
    expect(typeof client.applySync).toBe("function");
  });

  it("each call to createGitHubClient creates an independent Octokit instance with its own cache", async () => {
    // Client A resolves alice via search
    const { client: clientA } = makeClient();
    mockSearchUsers.mockResolvedValueOnce({
      data: { items: [{ login: "alice" }] },
    });
    mockPaginate.mockResolvedValue([]);
    await clientA.computeDelta([makeMember("alice@acme.com")], {});

    const firstCallCount = mockSearchUsers.mock.calls.length;

    // Client B is a fresh instance — should call search again for same email
    const { client: clientB } = makeClient();
    mockSearchUsers.mockResolvedValueOnce({
      data: { items: [{ login: "alice" }] },
    });
    await clientB.computeDelta([makeMember("alice@acme.com")], {});

    expect(mockSearchUsers.mock.calls.length).toBe(firstCallCount + 1);
  });
});
