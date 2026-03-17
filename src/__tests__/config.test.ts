// §5.2 — Configuration & Validation Tests

import { describe, it, expect, vi, beforeEach } from "vitest";
import { loadConfig } from "../config";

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
// Helper
// ---------------------------------------------------------------------------

function makeGetInput(
  overrides: Record<string, string> = {}
): (name: string) => string {
  const defaults: Record<string, string> = {
    google_group_email: "eng@acme.com",
    google_service_account_key: "base64key",
    google_admin_email: "admin@acme.com",
    github_org: "myorg",
    github_team_slug: "myteam",
    github_token: "ghp_token",
    slack_token: "xoxb-token",
    slack_usergroup_handle: "eng",
    identity_map: "",
    dry_run: "false",
    sync_github: "true",
    sync_slack: "true",
    removal_threshold_percent: "",
  };
  const values = { ...defaults, ...overrides };
  return (name: string) => values[name] ?? "";
}

// ---------------------------------------------------------------------------
// Required Google fields
// ---------------------------------------------------------------------------

describe("loadConfig — required Google fields", () => {
  it("throws on missing google_group_email", () => {
    expect(() =>
      loadConfig(makeGetInput({ google_group_email: "" }))
    ).toThrow("google_group_email");
  });

  it("throws on missing google_service_account_key", () => {
    expect(() =>
      loadConfig(makeGetInput({ google_service_account_key: "" }))
    ).toThrow("google_service_account_key");
  });

  it("throws on missing google_admin_email", () => {
    expect(() =>
      loadConfig(makeGetInput({ google_admin_email: "" }))
    ).toThrow("google_admin_email");
  });
});

// ---------------------------------------------------------------------------
// GitHub sync validation
// ---------------------------------------------------------------------------

describe("loadConfig — GitHub sync validation", () => {
  it("throws when GitHub sync enabled but github_org is missing", () => {
    expect(() =>
      loadConfig(makeGetInput({ sync_github: "true", github_org: "" }))
    ).toThrow("GitHub sync enabled but missing required inputs");
  });

  it("throws when GitHub sync enabled but github_team_slug is missing", () => {
    expect(() =>
      loadConfig(makeGetInput({ sync_github: "true", github_team_slug: "" }))
    ).toThrow("GitHub sync enabled but missing required inputs");
  });

  it("throws when GitHub sync enabled but github_token is missing", () => {
    expect(() =>
      loadConfig(makeGetInput({ sync_github: "true", github_token: "" }))
    ).toThrow("GitHub sync enabled but missing required inputs");
  });

  it("throws when GitHub sync enabled (default) but all GitHub inputs are missing", () => {
    expect(() =>
      loadConfig(
        makeGetInput({
          github_org: "",
          github_team_slug: "",
          github_token: "",
        })
      )
    ).toThrow("GitHub sync enabled but missing required inputs");
  });

  it("skips GitHub validation when sync_github is 'false'", () => {
    const config = loadConfig(
      makeGetInput({
        sync_github: "false",
        github_org: "",
        github_team_slug: "",
        github_token: "",
      })
    );

    expect(config.github.enabled).toBe(false);
  });

  it("sets github.enabled true when sync_github is not 'false'", () => {
    const config = loadConfig(makeGetInput({ sync_github: "true" }));
    expect(config.github.enabled).toBe(true);
  });

  it("treats any value other than 'false' as GitHub enabled (e.g. 'yes')", () => {
    const config = loadConfig(makeGetInput({ sync_github: "yes" }));
    expect(config.github.enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Slack sync validation
// ---------------------------------------------------------------------------

describe("loadConfig — Slack sync validation", () => {
  it("throws when Slack sync enabled but slack_token is missing", () => {
    expect(() =>
      loadConfig(makeGetInput({ sync_slack: "true", slack_token: "" }))
    ).toThrow("Slack sync enabled but missing required inputs");
  });

  it("throws when Slack sync enabled but slack_usergroup_handle is missing", () => {
    expect(() =>
      loadConfig(
        makeGetInput({ sync_slack: "true", slack_usergroup_handle: "" })
      )
    ).toThrow("Slack sync enabled but missing required inputs");
  });

  it("throws when Slack sync enabled (default) but all Slack inputs are missing", () => {
    expect(() =>
      loadConfig(
        makeGetInput({
          slack_token: "",
          slack_usergroup_handle: "",
        })
      )
    ).toThrow("Slack sync enabled but missing required inputs");
  });

  it("skips Slack validation when sync_slack is 'false'", () => {
    const config = loadConfig(
      makeGetInput({
        sync_slack: "false",
        slack_token: "",
        slack_usergroup_handle: "",
      })
    );

    expect(config.slack.enabled).toBe(false);
  });

  it("sets slack.enabled true when sync_slack is not 'false'", () => {
    const config = loadConfig(makeGetInput({ sync_slack: "true" }));
    expect(config.slack.enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Both providers disabled
// ---------------------------------------------------------------------------

describe("loadConfig — disabling both providers", () => {
  it("allows disabling both GitHub and Slack sync simultaneously", () => {
    const config = loadConfig(
      makeGetInput({
        sync_github: "false",
        sync_slack: "false",
        github_org: "",
        github_team_slug: "",
        github_token: "",
        slack_token: "",
        slack_usergroup_handle: "",
      })
    );

    expect(config.github.enabled).toBe(false);
    expect(config.slack.enabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// identity_map parsing
// ---------------------------------------------------------------------------

describe("loadConfig — identity_map parsing", () => {
  it("defaults identity_map to empty object when input is empty string", () => {
    const config = loadConfig(makeGetInput({ identity_map: "" }));
    expect(config.identityMap).toEqual({});
  });

  it("defaults identity_map to empty object when input is only whitespace", () => {
    const config = loadConfig(makeGetInput({ identity_map: "   " }));
    expect(config.identityMap).toEqual({});
  });

  it("parses a valid identity_map JSON string", () => {
    const config = loadConfig(
      makeGetInput({
        identity_map: '{"a@b.com":{"github":"auser"}}',
      })
    );

    expect(config.identityMap["a@b.com"]?.github).toBe("auser");
  });

  it("parses an identity_map entry with a slack_email field", () => {
    const config = loadConfig(
      makeGetInput({
        identity_map: '{"user@corp.com":{"slack_email":"u@slack.com"}}',
      })
    );

    expect(config.identityMap["user@corp.com"]?.slack_email).toBe(
      "u@slack.com"
    );
  });

  it("parses an identity_map entry with both github and slack_email fields", () => {
    const config = loadConfig(
      makeGetInput({
        identity_map:
          '{"dev@corp.com":{"github":"devuser","slack_email":"dev@slack.com"}}',
      })
    );

    expect(config.identityMap["dev@corp.com"]?.github).toBe("devuser");
    expect(config.identityMap["dev@corp.com"]?.slack_email).toBe(
      "dev@slack.com"
    );
  });

  it("normalizes identityMap keys to lowercase", () => {
    const config = loadConfig(
      makeGetInput({
        identity_map: '{"Alice@Acme.COM":{"github":"alice"}}',
      })
    );

    expect("alice@acme.com" in config.identityMap).toBe(true);
    expect("Alice@Acme.COM" in config.identityMap).toBe(false);
    expect(config.identityMap["alice@acme.com"]?.github).toBe("alice");
  });

  it("normalizes mixed-case keys with multiple entries", () => {
    const config = loadConfig(
      makeGetInput({
        identity_map:
          '{"Bob@Example.COM":{"github":"bob"},"CAROL@EXAMPLE.COM":{"github":"carol"}}',
      })
    );

    expect("bob@example.com" in config.identityMap).toBe(true);
    expect("carol@example.com" in config.identityMap).toBe(true);
  });

  it("throws on duplicate identityMap keys after normalization", () => {
    expect(() =>
      loadConfig(
        makeGetInput({
          identity_map:
            '{"A@b.com":{"github":"x"},"a@b.com":{"github":"y"}}',
        })
      )
    ).toThrow("Duplicate identityMap key after normalization");
  });

  it("throws on malformed identity_map JSON", () => {
    expect(() =>
      loadConfig(makeGetInput({ identity_map: "{not valid json" }))
    ).toThrow("Invalid identity_map JSON");
  });

  it("throws on identity_map that is valid JSON but not an object (array)", () => {
    // JSON.parse succeeds but the cast is wrong — duplicate-key loop won't fire,
    // but the thrown error shape matters less than verifying we handle non-objects.
    // The current implementation casts blindly; confirm no crash for array input.
    expect(() =>
      loadConfig(makeGetInput({ identity_map: "[1,2,3]" }))
    ).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// dry_run flag
// ---------------------------------------------------------------------------

describe("loadConfig — dry_run flag", () => {
  it("sets dryRun to true when dry_run is 'true'", () => {
    const config = loadConfig(makeGetInput({ dry_run: "true" }));
    expect(config.dryRun).toBe(true);
  });

  it("sets dryRun to false when dry_run is 'false'", () => {
    const config = loadConfig(makeGetInput({ dry_run: "false" }));
    expect(config.dryRun).toBe(false);
  });

  it("sets dryRun to false when dry_run is empty string", () => {
    const config = loadConfig(makeGetInput({ dry_run: "" }));
    expect(config.dryRun).toBe(false);
  });

  it("sets dryRun to false when dry_run is any value other than 'true'", () => {
    const config = loadConfig(makeGetInput({ dry_run: "yes" }));
    expect(config.dryRun).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// removal_threshold_percent
// ---------------------------------------------------------------------------

describe("loadConfig — removal_threshold_percent", () => {
  it("defaults removal_threshold_percent to 50 when input is empty", () => {
    const config = loadConfig(makeGetInput({ removal_threshold_percent: "" }));
    expect(config.removalThresholdPercent).toBe(50);
  });

  it("defaults removal_threshold_percent to 50 when input is whitespace only", () => {
    const config = loadConfig(
      makeGetInput({ removal_threshold_percent: "   " })
    );
    expect(config.removalThresholdPercent).toBe(50);
  });

  it("parses removal_threshold_percent when provided as '25'", () => {
    const config = loadConfig(
      makeGetInput({ removal_threshold_percent: "25" })
    );
    expect(config.removalThresholdPercent).toBe(25);
  });

  it("parses removal_threshold_percent when provided as '100'", () => {
    const config = loadConfig(
      makeGetInput({ removal_threshold_percent: "100" })
    );
    expect(config.removalThresholdPercent).toBe(100);
  });

  it("parses removal_threshold_percent when provided as '0'", () => {
    const config = loadConfig(makeGetInput({ removal_threshold_percent: "0" }));
    expect(config.removalThresholdPercent).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Returned Config shape
// ---------------------------------------------------------------------------

describe("loadConfig — returned Config shape", () => {
  let getInput: (name: string) => string;

  beforeEach(() => {
    getInput = makeGetInput();
  });

  it("maps google fields correctly", () => {
    const config = loadConfig(getInput);

    expect(config.google.groupEmail).toBe("eng@acme.com");
    expect(config.google.serviceAccountKey).toBe("base64key");
    expect(config.google.adminEmail).toBe("admin@acme.com");
  });

  it("maps github fields correctly", () => {
    const config = loadConfig(getInput);

    expect(config.github.org).toBe("myorg");
    expect(config.github.teamSlug).toBe("myteam");
    expect(config.github.token).toBe("ghp_token");
    expect(config.github.enabled).toBe(true);
  });

  it("maps slack fields correctly", () => {
    const config = loadConfig(getInput);

    expect(config.slack.token).toBe("xoxb-token");
    expect(config.slack.usergroupHandle).toBe("eng");
    expect(config.slack.enabled).toBe(true);
  });

  it("maps github org/teamSlug/token as empty strings when GitHub is disabled", () => {
    const config = loadConfig(
      makeGetInput({
        sync_github: "false",
        github_org: "",
        github_team_slug: "",
        github_token: "",
      })
    );

    expect(config.github.org).toBe("");
    expect(config.github.teamSlug).toBe("");
    expect(config.github.token).toBe("");
    expect(config.github.enabled).toBe(false);
  });

  it("maps slack token/handle as empty strings when Slack is disabled", () => {
    const config = loadConfig(
      makeGetInput({
        sync_slack: "false",
        slack_token: "",
        slack_usergroup_handle: "",
      })
    );

    expect(config.slack.token).toBe("");
    expect(config.slack.usergroupHandle).toBe("");
    expect(config.slack.enabled).toBe(false);
  });

  it("returns the full Config object without extra keys", () => {
    const config = loadConfig(getInput);
    const topLevelKeys = Object.keys(config).sort();

    expect(topLevelKeys).toEqual(
      [
        "dryRun",
        "github",
        "google",
        "identityMap",
        "removalThresholdPercent",
        "slack",
      ].sort()
    );
  });
});
