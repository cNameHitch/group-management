// §5.4.5 — Google Provider Tests

import { vi, describe, it, expect, beforeEach } from "vitest";

const { mockMembersList } = vi.hoisted(() => ({
  mockMembersList: vi.fn(),
}));

vi.mock("google-auth-library", () => ({
  JWT: vi.fn().mockImplementation(() => ({})),
}));

vi.mock("@googleapis/admin", () => ({
  admin_directory_v1: {
    Admin: vi.fn().mockImplementation(() => ({
      members: {
        list: mockMembersList,
      },
    })),
  },
}));

import { createGoogleClient } from "../providers/google";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Produces a valid base64-encoded service-account key JSON. */
function makeBase64Key(
  clientEmail = "sa@test.iam.gserviceaccount.com",
  privateKey = "fake-key"
): string {
  return Buffer.from(
    JSON.stringify({ client_email: clientEmail, private_key: privateKey })
  ).toString("base64");
}

/** Wraps a raw members array in the shape returned by the googleapis client. */
function apiResponse(
  members: Array<{ email?: string; role?: string; status?: string }>,
  nextPageToken?: string
): { data: { members: typeof members; nextPageToken?: string } } {
  return { data: { members, nextPageToken } };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createGoogleClient — listMembers", () => {
  let client: ReturnType<typeof createGoogleClient>;

  beforeEach(() => {
    mockMembersList.mockReset();
    client = createGoogleClient(makeBase64Key(), "admin@acme.com");
  });

  // §5.4.5 test 1 — active filtering and email normalisation
  it("returns only ACTIVE members with lowercased emails", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([
        { email: "Alice@Acme.COM", role: "OWNER", status: "ACTIVE" },
        { email: "bob@acme.com", role: "MEMBER", status: "SUSPENDED" },
        { email: "carol@acme.com", role: "MEMBER", status: "ACTIVE" },
      ])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([
      { email: "alice@acme.com", role: "OWNER" },
      { email: "carol@acme.com", role: "MEMBER" },
    ]);
  });

  // §5.4.5 test 2 — pagination
  it("paginates correctly and accumulates all pages", async () => {
    mockMembersList
      .mockResolvedValueOnce(
        apiResponse(
          [
            { email: "alice@acme.com", role: "OWNER", status: "ACTIVE" },
            { email: "bob@acme.com", role: "MEMBER", status: "ACTIVE" },
          ],
          "abc" // nextPageToken present → triggers second request
        )
      )
      .mockResolvedValueOnce(
        apiResponse(
          [
            { email: "carol@acme.com", role: "MEMBER", status: "ACTIVE" },
            { email: "dave@acme.com", role: "MANAGER", status: "ACTIVE" },
          ]
          // no nextPageToken → loop ends
        )
      );

    const result = await client.listMembers("group@acme.com");

    // Both pages must be present in order
    expect(result).toEqual([
      { email: "alice@acme.com", role: "OWNER" },
      { email: "bob@acme.com", role: "MEMBER" },
      { email: "carol@acme.com", role: "MEMBER" },
      { email: "dave@acme.com", role: "MANAGER" },
    ]);

    // Verify the second call received the page token
    expect(mockMembersList).toHaveBeenCalledTimes(2);
    expect(mockMembersList).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ groupKey: "group@acme.com", maxResults: 200 })
    );
    expect(mockMembersList).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        groupKey: "group@acme.com",
        maxResults: 200,
        pageToken: "abc",
      })
    );
  });

  // §5.4.5 test 3 — error propagation
  // A plain Error has no `.status` property, so withRetry classifies it as
  // non-retryable and rethrows immediately without invoking setTimeout.
  it("propagates API errors", async () => {
    const apiError = new Error(
      "Request had insufficient authentication scopes"
    );
    mockMembersList.mockRejectedValueOnce(apiError);

    await expect(client.listMembers("group@acme.com")).rejects.toThrow(
      "Request had insufficient authentication scopes"
    );
  });

  // §5.4.5 test 4 — members without email are excluded
  it("excludes members without an email field", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([
        { role: "MEMBER", status: "ACTIVE" }, // no email
      ])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([]);
  });

  // §5.4.5 test 5 — members without role are excluded
  it("excludes members without a role field", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([
        { email: "test@test.com", status: "ACTIVE" }, // no role
      ])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([]);
  });

  // §5.4.5 test 6 — empty group (members field is undefined)
  it("returns an empty array when the group has no members", async () => {
    mockMembersList.mockResolvedValueOnce({ data: { members: undefined } });

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([]);
  });

  // ---------------------------------------------------------------------------
  // Additional edge-case tests for full branch coverage
  // ---------------------------------------------------------------------------

  it("passes the correct groupKey and maxResults on every call", async () => {
    mockMembersList.mockResolvedValueOnce(apiResponse([]));

    await client.listMembers("engineering@acme.com");

    expect(mockMembersList).toHaveBeenCalledOnce();
    expect(mockMembersList).toHaveBeenCalledWith(
      expect.objectContaining({
        groupKey: "engineering@acme.com",
        maxResults: 200,
      })
    );
    // No pageToken on first request
    const [callArgs] = mockMembersList.mock.calls;
    expect(callArgs[0]).not.toHaveProperty("pageToken");
  });

  it("normalises mixed-case email to lowercase", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([
        { email: "USER@EXAMPLE.COM", role: "MANAGER", status: "ACTIVE" },
      ])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result[0].email).toBe("user@example.com");
  });

  it("excludes members with an empty email string", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([{ email: "", role: "MEMBER", status: "ACTIVE" }])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([]);
  });

  it("excludes members with an empty role string", async () => {
    mockMembersList.mockResolvedValueOnce(
      apiResponse([{ email: "test@test.com", role: "", status: "ACTIVE" }])
    );

    const result = await client.listMembers("group@acme.com");

    expect(result).toEqual([]);
  });

  it("handles three pages of results without duplicating members", async () => {
    mockMembersList
      .mockResolvedValueOnce(
        apiResponse(
          [{ email: "a@acme.com", role: "MEMBER", status: "ACTIVE" }],
          "token-1"
        )
      )
      .mockResolvedValueOnce(
        apiResponse(
          [{ email: "b@acme.com", role: "MEMBER", status: "ACTIVE" }],
          "token-2"
        )
      )
      .mockResolvedValueOnce(
        apiResponse([{ email: "c@acme.com", role: "OWNER", status: "ACTIVE" }])
      );

    const result = await client.listMembers("group@acme.com");

    expect(result).toHaveLength(3);
    expect(result.map((m) => m.email)).toEqual([
      "a@acme.com",
      "b@acme.com",
      "c@acme.com",
    ]);
    expect(mockMembersList).toHaveBeenCalledTimes(3);
  });

  it("constructs the JWT with the decoded service-account credentials", async () => {
    const { JWT } = await import("google-auth-library");
    const JWTSpy = JWT as unknown as ReturnType<typeof vi.fn>;

    // The JWT constructor was already called during createGoogleClient in
    // beforeEach — verify it received the correct options.
    expect(JWTSpy).toHaveBeenCalledWith({
      email: "sa@test.iam.gserviceaccount.com",
      key: "fake-key",
      scopes: ["https://www.googleapis.com/auth/admin.directory.group.member.readonly"],
      subject: "admin@acme.com",
    });
  });
});
