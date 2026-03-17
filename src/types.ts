// §5.1 — Shared Type Definitions

// §5.1.1 — Branded Types

export type NormalizedEmail = string & { readonly __brand: "NormalizedEmail" };

export function normalizeEmail(raw: string): NormalizedEmail {
  return raw.toLowerCase() as NormalizedEmail;
}

export type GitHubUsername = string & { readonly __brand: "GitHubUsername" };

export function castGitHubUsername(raw: string): GitHubUsername {
  return raw.toLowerCase() as GitHubUsername;
}

export type SlackUserId = string & { readonly __brand: "SlackUserId" };

export function castSlackUserId(raw: string): SlackUserId {
  return raw as SlackUserId;
}

// §5.1.2 — Provider Types

export type SourceProvider = "google";
export type TargetProviderName = "github" | "slack";
export type ProviderName = SourceProvider | TargetProviderName;

// §5.1.3 — Audit Types

export type AuditAction =
  | "fetch_members"
  | "resolve_identity"
  | "compute_delta"
  | "add_member"
  | "remove_member"
  | "skip_member"
  | "abort_sync"
  | "apply_sync"
  | "threshold_guard";

export interface AuditEntry {
  timestamp: string;
  level: "info" | "warn" | "error" | "debug";
  provider?: ProviderName;
  action?: AuditAction;
  identity?: string;
  message: string;
  metadata?: Record<string, unknown>;
}

// §5.1.4 — Core Domain Types

export interface GroupMember {
  email: NormalizedEmail;
  role: "OWNER" | "MANAGER" | "MEMBER";
}

export interface IdentityMapping {
  github?: string;
  slack_email?: string;
}

export interface SyncDelta<T = string> {
  toAdd: T[];
  toRemove: T[];
  unchanged: T[];
}

export interface FailedIdentity {
  identity: string;
  error: string;
  code?: string;
  retryable?: boolean;
}

export interface SyncResult {
  provider: TargetProviderName;
  added: string[];
  removed: string[];
  failed: FailedIdentity[];
  skipped: string[];
  dryRun: boolean;
}

export interface SyncSummary {
  sourceGroup: string;
  memberCount: number;
  results: SyncResult[];
  dryRun: boolean;
  durationMs: number;
}

export interface Config {
  google: {
    groupEmail: string;
    serviceAccountKey: string;
    adminEmail: string;
  };
  github: {
    org: string;
    teamSlug: string;
    token: string;
    enabled: boolean;
  };
  slack: {
    token: string;
    usergroupHandle: string;
    enabled: boolean;
  };
  identityMap: Record<NormalizedEmail, IdentityMapping>;
  dryRun: boolean;
  removalThresholdPercent: number;
}

// §5.1.5 — Provider Client Interfaces

export interface GoogleGroupsClient {
  listMembers(groupEmail: string): Promise<GroupMember[]>;
}

export interface GitHubTeamClient {
  getCurrentMembers(): Promise<GitHubUsername[]>;
  resolveUsername(
    email: NormalizedEmail,
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<GitHubUsername | null>;
  addMember(username: GitHubUsername): Promise<void>;
  removeMember(username: GitHubUsername): Promise<void>;
}

export interface SlackUserGroupClient {
  getUsergroupId(): Promise<string>;
  resolveUserId(
    email: NormalizedEmail,
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SlackUserId | null>;
  getCurrentMembers(): Promise<SlackUserId[]>;
  updateMembers(userIds: SlackUserId[]): Promise<void>;
}

export interface TargetProvider {
  getCurrentMembers(): Promise<string[]>;
  computeDelta(
    sourceMembers: GroupMember[],
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SyncDelta>;
  applySync(delta: SyncDelta, dryRun: boolean): Promise<SyncResult>;
}
