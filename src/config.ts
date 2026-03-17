// §5.2 — Configuration & Validation

import * as core from "@actions/core";
import {
  Config,
  NormalizedEmail,
  IdentityMapping,
  normalizeEmail,
} from "./types";

type InputReader = (name: string, options?: { required?: boolean }) => string;

export function loadConfig(getInput: InputReader = core.getInput): Config {
  // Required Google fields
  const googleGroupEmail = getInput("google_group_email");
  if (!googleGroupEmail) {
    throw new Error("Required input 'google_group_email' is not set");
  }

  const googleServiceAccountKey = getInput("google_service_account_key");
  if (!googleServiceAccountKey) {
    throw new Error("Required input 'google_service_account_key' is not set");
  }

  const googleAdminEmail = getInput("google_admin_email");
  if (!googleAdminEmail) {
    throw new Error("Required input 'google_admin_email' is not set");
  }

  // GitHub sync
  const syncGitHub = getInput("sync_github") !== "false";
  if (syncGitHub) {
    const org = getInput("github_org");
    const teamSlug = getInput("github_team_slug");
    const token = getInput("github_token");
    if (!org || !teamSlug || !token) {
      throw new Error(
        "GitHub sync enabled but missing required inputs: github_org, github_team_slug, github_token"
      );
    }
  }

  // Slack sync
  const syncSlack = getInput("sync_slack") !== "false";
  if (syncSlack) {
    const slackToken = getInput("slack_token");
    const handle = getInput("slack_usergroup_handle");
    if (!slackToken || !handle) {
      throw new Error(
        "Slack sync enabled but missing required inputs: slack_token, slack_usergroup_handle"
      );
    }
  }

  // Identity map
  const identityMapRaw = getInput("identity_map");
  let parsedMap: Record<string, IdentityMapping> = {};
  if (identityMapRaw && identityMapRaw.trim() !== "") {
    try {
      parsedMap = JSON.parse(identityMapRaw) as Record<string, IdentityMapping>;
    } catch (e) {
      throw new Error(
        `Invalid identity_map JSON: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  // Normalize keys and detect duplicates
  const identityMap: Record<NormalizedEmail, IdentityMapping> = {};
  for (const [key, value] of Object.entries(parsedMap)) {
    const normalized = normalizeEmail(key);
    if (normalized in identityMap) {
      throw new Error(
        `Duplicate identityMap key after normalization: ${normalized}`
      );
    }
    identityMap[normalized] = value;
  }

  // Dry run
  const dryRun = getInput("dry_run") === "true";

  // Removal threshold
  const thresholdRaw = getInput("removal_threshold_percent");
  const removalThresholdPercent =
    thresholdRaw && thresholdRaw.trim() !== "" ? parseInt(thresholdRaw, 10) : 50;

  return {
    google: {
      groupEmail: googleGroupEmail,
      serviceAccountKey: googleServiceAccountKey,
      adminEmail: googleAdminEmail,
    },
    github: {
      org: getInput("github_org"),
      teamSlug: getInput("github_team_slug"),
      token: getInput("github_token"),
      enabled: syncGitHub,
    },
    slack: {
      token: getInput("slack_token"),
      usergroupHandle: getInput("slack_usergroup_handle"),
      enabled: syncSlack,
    },
    identityMap,
    dryRun,
    removalThresholdPercent,
  };
}
