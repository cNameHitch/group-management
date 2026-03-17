// §5.5 — GitHub Teams Target Provider

import { Octokit } from "@octokit/rest";
import {
  TargetProvider,
  Config,
  GroupMember,
  NormalizedEmail,
  IdentityMapping,
  GitHubUsername,
  SyncDelta,
  SyncResult,
  FailedIdentity,
  castGitHubUsername,
} from "../types";
import { AuditLogger } from "../logger";
import {
  withRetry,
  DEFAULT_RETRY_OPTIONS,
  isRetryableError,
} from "../utils/retry";

export function createGitHubClient(
  config: Config["github"] & { removalThresholdPercent: number },
  logger: AuditLogger
): TargetProvider {
  const octokit = new Octokit({ auth: config.token });
  const { org, teamSlug: team_slug } = config;
  const resolveCache = new Map<NormalizedEmail, GitHubUsername | null>();

  async function resolveUsername(
    email: NormalizedEmail,
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<GitHubUsername | null> {
    // 1. Check explicit identity map
    const mapping = identityMap[email];
    if (mapping?.github) {
      return castGitHubUsername(mapping.github);
    }

    // 2. Check cache
    if (resolveCache.has(email)) {
      return resolveCache.get(email) ?? null;
    }

    // 3. API lookup
    try {
      const response = await withRetry(
        () =>
          octokit.rest.search.users({
            q: `${email}+in:email`,
            per_page: 1,
          }),
        DEFAULT_RETRY_OPTIONS
      );

      const firstItem = response.data.items[0];
      const result = firstItem
        ? castGitHubUsername(firstItem.login)
        : null;

      resolveCache.set(email, result);

      if (result === null) {
        logger.warn(`Failed to resolve: no GitHub user found for email`, {
          provider: "github",
          action: "resolve_identity",
          identity: email,
        });
      }

      return result;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err);
      logger.warn(`Failed to resolve: ${message}`, {
        provider: "github",
        action: "resolve_identity",
        identity: email,
      });
      resolveCache.set(email, null);
      return null;
    }
  }

  async function getCurrentMembers(): Promise<GitHubUsername[]> {
    const members = await withRetry(
      () =>
        octokit.paginate(octokit.rest.teams.listMembersInOrg, {
          org,
          team_slug,
          per_page: 100,
        }),
      DEFAULT_RETRY_OPTIONS
    );

    return members.map((m) => castGitHubUsername(m.login));
  }

  async function computeDelta(
    sourceMembers: GroupMember[],
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SyncDelta> {
    // Resolve source members to GitHub usernames
    const desiredSet = new Set<GitHubUsername>();
    for (const member of sourceMembers) {
      const username = await resolveUsername(member.email, identityMap);
      if (username !== null) {
        desiredSet.add(username);
      }
    }

    // Fetch current team members
    const currentList = await getCurrentMembers();
    const currentSet = new Set<GitHubUsername>(currentList);

    // Set algebra (§4.4.1)
    const toAdd: string[] = [];
    const toRemove: string[] = [];
    const unchanged: string[] = [];

    for (const username of desiredSet) {
      if (currentSet.has(username)) {
        unchanged.push(username);
      } else {
        toAdd.push(username);
      }
    }

    for (const username of currentSet) {
      if (!desiredSet.has(username)) {
        toRemove.push(username);
      }
    }

    return { toAdd, toRemove, unchanged };
  }

  async function applySync(
    delta: SyncDelta,
    dryRun: boolean
  ): Promise<SyncResult> {
    const result: SyncResult = {
      provider: "github",
      added: [],
      removed: [],
      failed: [],
      skipped: [],
      dryRun,
    };

    // Dry run: skip all
    if (dryRun) {
      result.skipped = [...delta.toAdd, ...delta.toRemove];
      return result;
    }

    // Threshold guard (§4.1.2)
    const currentMemberCount = delta.toRemove.length + delta.unchanged.length;
    if (currentMemberCount > 0 && delta.toRemove.length > 5) {
      const removalPercent =
        (delta.toRemove.length / currentMemberCount) * 100;
      if (removalPercent > config.removalThresholdPercent) {
        logger.error(
          `Threshold guard triggered: ${removalPercent.toFixed(0)}% removal exceeds ${config.removalThresholdPercent}% threshold`,
          { provider: "github", action: "threshold_guard" }
        );
        result.skipped = [...delta.toAdd, ...delta.toRemove];
        return result;
      }
    }

    // Per-user adds
    for (const username of delta.toAdd) {
      try {
        await withRetry(
          () =>
            octokit.rest.teams.addOrUpdateMembershipForUserInOrg({
              org,
              team_slug,
              username,
              role: "member",
            }),
          DEFAULT_RETRY_OPTIONS
        );
        result.added.push(username);
        logger.info(`Added member`, {
          provider: "github",
          action: "add_member",
          identity: username,
        });
      } catch (err) {
        // Octokit error shape: { status: number, message: string }
        const status = (err as { status?: number }).status ?? "unknown";
        const message =
          err instanceof Error ? err.message : String(err);
        const retryable = isRetryableError(
          err,
          DEFAULT_RETRY_OPTIONS.retryableStatuses
        );
        const failed: FailedIdentity = {
          identity: username,
          error: `addOrUpdateMembershipForUserInOrg failed: ${status} ${message}`,
          ...(retryable ? { retryable } : {}),
        };
        result.failed.push(failed);
        logger.error(
          `addOrUpdateMembershipForUserInOrg failed: ${status} ${message}`,
          { provider: "github", action: "add_member", identity: username }
        );
      }
    }

    // Per-user removes
    for (const username of delta.toRemove) {
      try {
        await withRetry(
          () =>
            octokit.rest.teams.removeMembershipForUserInOrg({
              org,
              team_slug,
              username,
            }),
          DEFAULT_RETRY_OPTIONS
        );
        result.removed.push(username);
        logger.info(`Removed member`, {
          provider: "github",
          action: "remove_member",
          identity: username,
        });
      } catch (err) {
        // Octokit error shape: { status: number, message: string }
        const status = (err as { status?: number }).status ?? "unknown";
        const message =
          err instanceof Error ? err.message : String(err);
        const retryable = isRetryableError(
          err,
          DEFAULT_RETRY_OPTIONS.retryableStatuses
        );
        const failed: FailedIdentity = {
          identity: username,
          error: `removeMembershipForUserInOrg failed: ${status} ${message}`,
          ...(retryable ? { retryable } : {}),
        };
        result.failed.push(failed);
        logger.error(
          `removeMembershipForUserInOrg failed: ${status} ${message}`,
          { provider: "github", action: "remove_member", identity: username }
        );
      }
    }

    return result;
  }

  const provider: TargetProvider = {
    getCurrentMembers: async () =>
      (await getCurrentMembers()) as string[],
    computeDelta,
    applySync,
  };

  return provider;
}
