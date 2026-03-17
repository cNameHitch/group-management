// §5.7 — Orchestrator

import { Config, SyncSummary, SyncResult } from "./types";
import { AuditLogger } from "./logger";
import { createGoogleClient } from "./providers/google";
import { createGitHubClient } from "./providers/github";
import { createSlackClient } from "./providers/slack";

export async function runSync(
  config: Config,
  logger: AuditLogger
): Promise<SyncSummary> {
  const startMs = Date.now();
  const results: SyncResult[] = [];

  // Stage 1: Fetch source of truth
  let sourceMembers;
  try {
    const googleClient = createGoogleClient(
      config.google.serviceAccountKey,
      config.google.adminEmail
    );
    sourceMembers = await googleClient.listMembers(config.google.groupEmail);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Google Groups API failure: ${message}`);
  }

  // Zero-member guard (§4.1.1, §5.7.3)
  if (sourceMembers.length === 0) {
    logger.warn(
      "Google Group has zero active members — aborting sync to prevent accidental mass removal"
    );
    return {
      sourceGroup: config.google.groupEmail,
      memberCount: 0,
      results: [],
      dryRun: config.dryRun,
      durationMs: Date.now() - startMs,
    };
  }

  // Both providers disabled (§5.7.2)
  if (!config.github.enabled && !config.slack.enabled) {
    logger.warn("Both GitHub and Slack sync are disabled — nothing to do");
    return {
      sourceGroup: config.google.groupEmail,
      memberCount: sourceMembers.length,
      results: [],
      dryRun: config.dryRun,
      durationMs: Date.now() - startMs,
    };
  }

  // Stage 2a: GitHub sync
  if (config.github.enabled) {
    try {
      const gh = createGitHubClient(
        { ...config.github, removalThresholdPercent: config.removalThresholdPercent },
        logger
      );
      const delta = await gh.computeDelta(
        sourceMembers,
        config.identityMap
      );
      const result = await gh.applySync(delta, config.dryRun);
      results.push(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`GitHub sync failed: ${message}`, {
        provider: "github",
        action: "apply_sync",
      });
      results.push({
        provider: "github",
        added: [],
        removed: [],
        skipped: [],
        dryRun: config.dryRun,
        failed: [{ identity: "*", error: String(err), retryable: false }],
      });
    }
  }

  // Stage 2b: Slack sync
  if (config.slack.enabled) {
    try {
      const slack = createSlackClient(
        { ...config.slack, removalThresholdPercent: config.removalThresholdPercent },
        logger
      );
      const delta = await slack.computeDelta(
        sourceMembers,
        config.identityMap
      );
      const result = await slack.applySync(delta, config.dryRun);
      results.push(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Slack sync failed: ${message}`, {
        provider: "slack",
        action: "apply_sync",
      });
      results.push({
        provider: "slack",
        added: [],
        removed: [],
        skipped: [],
        dryRun: config.dryRun,
        failed: [{ identity: "*", error: String(err), retryable: false }],
      });
    }
  }

  return {
    sourceGroup: config.google.groupEmail,
    memberCount: sourceMembers.length,
    results,
    dryRun: config.dryRun,
    durationMs: Date.now() - startMs,
  };
}
