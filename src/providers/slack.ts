// §5.6 — Slack User Groups Target Provider

import { WebClient, ErrorCode } from "@slack/web-api";
import {
  TargetProvider,
  Config,
  GroupMember,
  NormalizedEmail,
  IdentityMapping,
  SlackUserId,
  SyncDelta,
  SyncResult,
  FailedIdentity,
  castSlackUserId,
} from "../types";
import { AuditLogger } from "../logger";
import {
  withRetry,
  DEFAULT_RETRY_OPTIONS,
  isRetryableError,
} from "../utils/retry";

function isSlackPlatformError(err: unknown, code: string): boolean {
  if (!(err instanceof Error)) return false;
  // WebAPICallError shape: { code: string, data?: { error: string } }
  const webErr = err as unknown as Record<string, unknown>;
  if (webErr["code"] !== ErrorCode.PlatformError) return false;
  const data = webErr["data"] as Record<string, unknown> | undefined;
  return data?.["error"] === code;
}

export function createSlackClient(
  config: Config["slack"] & { removalThresholdPercent: number },
  logger: AuditLogger
): TargetProvider {
  const client = new WebClient(config.token);
  let cachedGroupId: string | undefined;
  const userIdCache = new Map<string, SlackUserId | null>();

  async function getUsergroupId(): Promise<string> {
    if (cachedGroupId !== undefined) {
      return cachedGroupId;
    }

    const response = await withRetry(
      () => client.usergroups.list({ include_disabled: false }),
      DEFAULT_RETRY_OPTIONS
    );

    const groups = response.usergroups;
    if (groups) {
      for (const group of groups) {
        if (group.handle === config.usergroupHandle) {
          const id = group.id;
          if (id) {
            cachedGroupId = id;
            return id;
          }
        }
      }
    }

    throw new Error(
      `Slack user group with handle '${config.usergroupHandle}' not found`
    );
  }

  async function resolveUserId(
    email: NormalizedEmail,
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SlackUserId | null> {
    // Determine lookup email
    const mapping = identityMap[email];
    const lookupEmail = mapping?.slack_email ?? (email as string);

    // Check cache (keyed on lookup email)
    if (userIdCache.has(lookupEmail)) {
      return userIdCache.get(lookupEmail) ?? null;
    }

    try {
      const response = await withRetry(
        () => client.users.lookupByEmail({ email: lookupEmail }),
        DEFAULT_RETRY_OPTIONS
      );

      const userId = response.user?.id;
      if (userId) {
        const result = castSlackUserId(userId);
        userIdCache.set(lookupEmail, result);
        return result;
      }

      userIdCache.set(lookupEmail, null);
      logger.warn(`Failed to resolve: no Slack user found for email`, {
        provider: "slack",
        action: "resolve_identity",
        identity: email,
      });
      return null;
    } catch (err) {
      if (isSlackPlatformError(err, "users_not_found")) {
        userIdCache.set(lookupEmail, null);
        logger.warn(`Failed to resolve: users_not_found`, {
          provider: "slack",
          action: "resolve_identity",
          identity: email,
        });
        return null;
      }
      // Re-throw all other errors (auth, network, etc.)
      throw err;
    }
  }

  async function getCurrentMembers(): Promise<SlackUserId[]> {
    const groupId = await getUsergroupId();
    const response = await withRetry(
      () => client.usergroups.users.list({ usergroup: groupId }),
      DEFAULT_RETRY_OPTIONS
    );

    const users = response.users;
    if (!users) {
      return [];
    }

    return users.map((id) => castSlackUserId(id));
  }

  async function computeDelta(
    sourceMembers: GroupMember[],
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SyncDelta> {
    // Resolve source members to Slack user IDs
    const desiredSet = new Set<SlackUserId>();
    for (const member of sourceMembers) {
      const userId = await resolveUserId(member.email, identityMap);
      if (userId !== null) {
        desiredSet.add(userId);
      }
    }

    // Fetch current members
    const currentList = await getCurrentMembers();
    const currentSet = new Set<SlackUserId>(currentList);

    // Set algebra (§4.4.1)
    const toAdd: string[] = [];
    const toRemove: string[] = [];
    const unchanged: string[] = [];

    for (const userId of desiredSet) {
      if (currentSet.has(userId)) {
        unchanged.push(userId);
      } else {
        toAdd.push(userId);
      }
    }

    for (const userId of currentSet) {
      if (!desiredSet.has(userId)) {
        toRemove.push(userId);
      }
    }

    return { toAdd, toRemove, unchanged };
  }

  async function applySync(
    delta: SyncDelta,
    dryRun: boolean
  ): Promise<SyncResult> {
    const result: SyncResult = {
      provider: "slack",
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
          { provider: "slack", action: "threshold_guard" }
        );
        result.skipped = [...delta.toAdd, ...delta.toRemove];
        return result;
      }
    }

    // Compute final user IDs (desired members = unchanged + toAdd)
    const finalUserIds = [...delta.unchanged, ...delta.toAdd];

    // Minimum member guard (§4.1.3, §5.6.5)
    if (finalUserIds.length === 0) {
      logger.warn(
        "Slack user group must have at least one member — skipping removals",
        { provider: "slack", action: "abort_sync" }
      );
      result.skipped = [...delta.toRemove];
      return result;
    }

    // Atomic set operation
    const groupId = await getUsergroupId();
    try {
      await withRetry(
        () =>
          client.usergroups.users.update({
            usergroup: groupId,
            users: finalUserIds.join(","),
          }),
        DEFAULT_RETRY_OPTIONS
      );
      result.added = [...delta.toAdd];
      result.removed = [...delta.toRemove];
      logger.info(
        `Updated Slack user group: +${delta.toAdd.length} -${delta.toRemove.length}`,
        { provider: "slack", action: "apply_sync" }
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err);
      // Atomic failure — all identities are failed
      const allIdentities = [...delta.toAdd, ...delta.toRemove];
      for (const identity of allIdentities) {
        const failed: FailedIdentity = {
          identity,
          error: `usergroups.users.update failed: ${message}`,
          ...(isRetryableError(err, DEFAULT_RETRY_OPTIONS.retryableStatuses)
            ? { retryable: true }
            : {}),
        };
        result.failed.push(failed);
      }
      logger.error(`usergroups.users.update failed: ${message}`, {
        provider: "slack",
        action: "apply_sync",
      });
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
