# Group Sync Action — Spec-Driven Development Specification

**Version:** 1.0.0
**Status:** Production-Ready
**Author:** Jon (Hello AI)
**Created:** 2026-03-17
**Last Updated:** 2026-03-17
**Reviewed by:** Product Manager, TypeScript Pro, Deployment Engineer, Documentation Engineer

---

## Table of Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Terminology](#3-terminology)
4. [Cross-Cutting Concerns](#4-cross-cutting-concerns)
   - 4.1 [Safety Mechanisms](#41-safety-mechanisms)
   - 4.2 [Error Handling Philosophy](#42-error-handling-philosophy)
   - 4.3 [Identity Resolution](#43-identity-resolution)
   - 4.4 [Delta Computation](#44-delta-computation)
5. [Module Specifications](#5-module-specifications)
   - 5.1 [types — Shared Type Definitions](#51-types--shared-type-definitions)
   - 5.2 [config — Configuration & Validation](#52-config--configuration--validation)
   - 5.3 [logger — Structured Audit Logging](#53-logger--structured-audit-logging)
   - 5.4 [providers/google — Google Groups Source Provider](#54-providersgoogle--google-groups-source-provider)
   - 5.5 [providers/github — GitHub Teams Target Provider](#55-providersgithub--github-teams-target-provider)
   - 5.6 [providers/slack — Slack User Groups Target Provider](#56-providersslack--slack-user-groups-target-provider)
   - 5.7 [sync — Orchestrator](#57-sync--orchestrator)
   - 5.8 [index — Action Entry Point](#58-index--action-entry-point)
6. [GitHub Actions Integration](#6-github-actions-integration)
7. [Test Plan](#7-test-plan)
8. [Edge Cases & Behavioral Contracts](#8-edge-cases--behavioral-contracts)
9. [API Rate Limits & Pagination](#9-api-rate-limits--pagination)
10. [Security Considerations](#10-security-considerations)
11. [Future Extensions](#11-future-extensions)
12. [Implementation Phases](#12-implementation-phases)

---

## 1. Overview

### 1.1 Purpose

Group Sync Action is a GitHub Action that synchronizes Google Groups membership (the single source of truth) to GitHub Organization Teams and Slack User Groups. It runs on an hourly cron schedule, supports dry-run validation, and produces structured audit logs for every operation.

### 1.2 Problem Statement

Managing team membership across Google Workspace, GitHub, and Slack manually is error-prone, slow to reflect organizational changes, and creates security risk from stale access. Enterprise environments need a deterministic, auditable, automated sync pipeline with safety guards against accidental mass removal.

### 1.3 Design Principles

- **Single source of truth.** Google Groups is the authoritative membership roster. All other platforms are derived state. Changes flow one direction: Google → {GitHub, Slack}.
- **Idempotent execution.** Running the action twice with no membership changes produces zero mutations and identical audit logs. Safe to re-run at any frequency.
- **Graceful degradation.** A failure in one target provider (e.g., GitHub API down) must not prevent the other target (Slack) from syncing. A failure to resolve one identity must not prevent other identities from syncing.
- **Defense in depth.** Zero-member guard, threshold guard, dry-run mode, concurrency lock, per-user error isolation, and Slack minimum-member enforcement all exist to prevent destructive outcomes.
- **Auditability.** Every action (add, remove, skip, fail) is logged with timestamp, provider, identity, and structured metadata. Logs are emitted both as human-readable GitHub Actions annotations and as a machine-parseable JSON blob.

### 1.4 Technology Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 20 (GitHub Actions `node20` runner) |
| Language | TypeScript 5.3+ (strict mode, see §5.1 for compiler flags) |
| Bundler | `@vercel/ncc` → single `dist/index.js` (target: < 5 MB) |
| Google API | `googleapis` (Admin SDK Directory API v1) — use targeted imports to minimize bundle |
| GitHub API | `@octokit/rest` v20 |
| Slack API | `@slack/web-api` v7 |
| Test Framework | Vitest (or Jest with `ts-jest` and `isolatedModules: true`) |
| CI/CD | GitHub Actions (cron + workflow_dispatch) |

**TypeScript Compiler Configuration (`tsconfig.json`):**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "commonjs",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "incremental": true,
    "declaration": true,
    "sourceMap": true,
    "outDir": "./lib",
    "rootDir": "./src"
  }
}
```

A separate `tsconfig.test.json` should extend this configuration with any test-specific relaxations.

### 1.5 Data Flow

```
┌────────────────────────────────────────────────────────────────────────┐
│                         SYNC PIPELINE                                  │
│                                                                        │
│  ┌─────────────┐    ┌──────────────┐    ┌───────────────┐             │
│  │ Google Group │───▶│ Identity     │───▶│ Delta         │             │
│  │ (fetch)      │    │ Resolution   │    │ Computation   │             │
│  └─────────────┘    └──────────────┘    └───────┬───────┘             │
│                                                  │                     │
│                          ┌───────────────────────┼───────────────┐     │
│                          ▼                       ▼               │     │
│                   ┌─────────────┐         ┌─────────────┐        │     │
│                   │ GitHub Team │         │ Slack UG    │        │     │
│                   │ (apply)     │         │ (apply)     │        │     │
│                   └─────────────┘         └─────────────┘        │     │
│                                                                  │     │
│                   ┌──────────────────────────────────────────────┘     │
│                   ▼                                                    │
│            ┌─────────────┐                                            │
│            │ Audit Log   │                                            │
│            │ + Summary   │                                            │
│            └─────────────┘                                            │
└────────────────────────────────────────────────────────────────────────┘

Note: Each run is triggered by the cron schedule (hourly at :15) or manual
workflow_dispatch. There is no continuous monitoring — the action polls the
source of truth on a fixed schedule.
```

---

## 2. Architecture

### 2.1 Module Dependency Graph

```
index.ts
  ├── types.ts           (shared type definitions)
  ├── config.ts          (loadConfig)
  ├── logger.ts          (AuditLogger)
  ├── summary.ts         (formatSummary — pure function)
  └── sync.ts            (runSync orchestrator)
        ├── providers/google.ts   (createGoogleClient)
        ├── providers/github.ts   (createGitHubClient)
        └── providers/slack.ts    (createSlackClient)
```

All provider modules depend on `types.ts` for shared types and on `logger.ts` for the `AuditLogger` instance. Providers do not depend on each other. There are NO circular dependencies — each layer depends only on layers below it.

### 2.2 Provider Interface Contract

Each target provider (GitHub, Slack) exposes the same three-method interface and must explicitly implement it:

```typescript
interface TargetProvider {
  /** Fetch current membership from the target platform. */
  getCurrentMembers(): Promise<string[]>;

  /** Resolve source emails to platform IDs and compute add/remove sets. */
  computeDelta(
    sourceMembers: GroupMember[],
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SyncDelta>;

  /** Apply the delta. Respects dryRun flag. */
  applySync(delta: SyncDelta, dryRun: boolean): Promise<SyncResult>;
}
```

Each provider class/factory MUST use `implements TargetProvider` (or return the `TargetProvider` type from the factory function) to catch interface drift at the declaration site rather than at the call site.

This contract is intentionally identical to allow future providers (e.g., Azure AD, Jira) to plug in without modifying the orchestrator.

**Known limitation:** The interface does not include lifecycle methods (`initialize()` / `dispose()`). Future providers that need initialization or cleanup will require an interface revision.

### 2.3 Execution Model

The action runs as a single-shot process within a GitHub Actions job. There is no persistent state between runs — every execution starts from a clean fetch of Google Group membership and current target state. This makes the system stateless and idempotent by design.

---

## 3. Terminology

These terms are used consistently throughout this specification:

| Term | Meaning | Recorded In |
|---|---|---|
| **Skipped** | Member is present in source but not applied to target (dry-run or safety guard). | `result.skipped[]` |
| **Excluded** | Member is present in source platform's API but filtered out before processing (e.g., suspended Google member). | Not recorded in results — filtered at source. |
| **Unresolvable** | Source member's identity cannot be mapped to the target platform. Results in skip + warning. | `result.skipped[]` + `logger.warn` |
| **Failed** | Member was processed but the target API call failed. | `result.failed[]` |
| **Current members** | Members currently on the target platform (fetched at sync time). | Used in delta computation. |
| **Desired members** | Resolved platform IDs derived from the Google Group source. | Used in delta computation. |
| **Source members** | Raw members fetched from Google Groups. | Input to identity resolution. |

**Variable naming convention in delta computation:**
- `sourceMembers` — fetched from Google Group
- `currentMembers` — fetched from target platform
- `desiredMembers` — resolved from sourceMembers after identity mapping

---

## 4. Cross-Cutting Concerns

These behavioral contracts apply across all modules and should be understood before reading the module specifications in §5.

### 4.1 Safety Mechanisms

| # | Mechanism | Trigger | Effect |
|---|---|---|---|
| S1 | Zero-member guard | Google returns 0 active members | Abort entire sync, return early |
| S2 | Threshold guard | Delta exceeds configurable % of current membership | Abort sync for that provider, log anomaly |
| S3 | Dry run mode | `dry_run: "true"` input | Log all planned changes, apply none |
| S4 | Concurrency lock | GitHub Actions `concurrency` group | Only one sync job runs at a time; queued runs wait |
| S5 | Per-user error isolation (GitHub) | Single `addOrUpdate` / `remove` throws | Error captured, remaining members processed |
| S6 | Minimum member guard (Slack) | Final member set would be empty | Abort Slack update, skip removals |
| S7 | Provider independence | One provider throws | Other provider still runs |
| S8 | Audit trail | Every sync run | Full JSON log emitted in Actions group |
| S9 | Failure alerting | Workflow job fails | Slack notification posted to alerts channel |
| S10 | Token masking | GitHub Actions secrets | Tokens never appear in logs (`core.setSecret` via Actions infra) |

#### 4.1.1 S1 Detail: Zero-Member Guard

**Rationale:** The most dangerous failure mode is an API error that returns an empty member list instead of throwing. If we treated that as "the group is empty," we'd remove every member from GitHub and Slack. The zero-member guard prevents this by treating an empty source list as an anomaly to be investigated, not a valid state to sync.

**Limitation:** This guard also prevents syncing if the Google Group genuinely has zero members. In that scenario, an operator would need to manually clear the target platforms. This is an acceptable trade-off — a group with zero members has no meaningful sync target.

**Implementation:** See §5.7.3.

#### 4.1.2 S2 Detail: Threshold Guard

**Rationale:** The zero-member guard (S1) catches the total-wipe case, but a partial API failure returning a subset of members would bypass it. For example, if Google returns only 10 of 50 members due to a transient error, S1 passes but 40 members would be incorrectly removed.

**Contract:** Before applying mutations for each provider, compute the removal percentage:
- `removalPercent = |toRemove| / |currentMembers| * 100`
- If `removalPercent > threshold` (default: 50%) AND `|toRemove| > 5`:
  - Log at `error` level: `"Threshold guard triggered: {removalPercent}% removal exceeds {threshold}% threshold"`
  - Do NOT apply mutations for this provider
  - Record all delta members in `result.skipped[]`
  - Continue to next provider

The `|toRemove| > 5` minimum prevents the guard from triggering on small teams where removing 3 of 5 members (60%) is a normal reorganization.

**Configuration:** `removal_threshold_percent` input, defaults to `50`. Set to `100` to disable.

#### 4.1.3 S6 Detail: Slack Minimum Member

**Implementation:** See §5.6.5. Slack's API returns an error if you attempt to set a user group's member list to empty. Rather than letting this error propagate, the action detects the condition proactively and skips the removal.

### 4.2 Error Handling Philosophy

#### 4.2.1 Error Categories

| Category | Example | Handling |
|---|---|---|
| **Configuration error** | Missing required input, malformed JSON | Throw immediately. Action fails. No partial sync. |
| **Source provider error** | Google API 403, network timeout | Throw immediately. Action fails. Cannot sync without source data. |
| **Target provider error (systemic)** | GitHub token expired, Slack app uninstalled | Catch at orchestrator level. Record failure. Continue other providers. |
| **Target provider error (per-user)** | GitHub: user not in org; Slack: N/A (atomic) | Catch at per-operation level. Record in `failed[]`. Continue other users. |
| **Identity resolution failure** | Email not found on platform | Log warning. Skip member. Continue others. |

#### 4.2.2 Never-Fail Principle for Identity Resolution

An unresolvable identity is a data quality issue, not a runtime error. It should be visible in audit logs for operators to fix (by adding an `identityMap` entry) but should never prevent other members from syncing.

#### 4.2.3 Error Message Format

Errors captured in `result.failed[]` follow this format:
- `identity`: the platform-specific ID being processed (GitHub username or Slack user ID)
- `error`: `"{method} failed: {httpStatus} {message}"` — a one-line human-readable string suitable for logs and audit output. Do NOT include stack traces.

Example: `"addOrUpdateMembershipForUserInOrg failed: 422 Unprocessable Entity"`

#### 4.2.4 Retry Strategy

All provider API calls implement retry with exponential backoff for transient failures:

| HTTP Status | Retryable | Max Retries | Base Delay |
|---|---|---|---|
| 429 (Rate Limited) | Yes | 3 | 1000ms |
| 500, 502, 503 | Yes | 2 | 500ms |
| 408 (Timeout) | Yes | 2 | 500ms |
| All other errors | No | 0 | — |

Retry delays use exponential backoff with jitter: `delay = baseDelay * 2^attempt + random(0, 100)ms`.

The `FailedIdentity.retryable` field indicates whether the failure was a transient error that was retried and still failed.

### 4.3 Identity Resolution

Identity resolution is the process of mapping a Google email address to a platform-specific identifier (GitHub username or Slack user ID).

#### 4.3.1 Resolution Hierarchy

```
                    ┌─────────────────────────┐
                    │  Google Email Address    │
                    │  (e.g., alice@acme.com)  │
                    └────────────┬────────────┘
                                 │
                    ┌────────────▼────────────┐
                    │  Check identityMap       │
                    │  explicit override       │
                    └────────────┬────────────┘
                          found? │
                    ┌────────yes─┤───no────────┐
                    │            │              │
              ┌─────▼─────┐     │   ┌──────────▼──────────┐
              │ Return     │     │   │ API lookup          │
              │ mapped ID  │     │   │ (GitHub: search     │
              └───────────┘     │   │  Slack: lookupByEmail│
                                │   └──────────┬──────────┘
                                │        found? │
                                │   ┌────yes────┤───no────┐
                                │   │           │         │
                                │ ┌─▼────────┐  │  ┌──────▼──────┐
                                │ │ Cache &  │  │  │ Return null │
                                │ │ return ID│  │  │ Log warning │
                                │ └──────────┘  │  │ Skip member │
                                │               │  └─────────────┘
                                └───────────────┘
```

**Cache behavior:** After each resolution attempt (map lookup or API call), the result is cached using the input email as the key. Subsequent resolutions of the same email use the cached value. The cache lives for the duration of a single action run.

**Partial mappings:** If `identityMap[email]` exists but only contains `{ slack_email: "..." }` (no `github`), the GitHub resolution falls through to API lookup. Each platform resolves independently.

#### 4.3.2 Cross-Platform Identity Table (Example)

| Google Email | identityMap Entry | GitHub Resolved | Slack Resolved |
|---|---|---|---|
| `alice@acme.com` | `{ github: "alice-gh" }` | `alice-gh` (from map) | `U01` (API lookup by `alice@acme.com`) |
| `bob@acme.com` | `{ slack_email: "bob@personal.com" }` | `bobsmith` (API search) | `U02` (API lookup by `bob@personal.com`) |
| `carol@acme.com` | — | `carol` (API search) | `U03` (API lookup by `carol@acme.com`) |
| `dave@acme.com` | `{ github: "dave-dev", slack_email: "d@other.com" }` | `dave-dev` (from map) | `U04` (API lookup by `d@other.com`) |
| `eve@acme.com` | — | `null` (not found) | `null` (not found) |
| `frank@acme.com` | `{ github: "frank" }` | `frank` (from map) | `null` (API lookup fails) |

#### 4.3.3 Unresolvable Identity Contract

When a Google Group member cannot be resolved to a platform identity:
- The member is **skipped** for that platform only
- A `warn`-level log entry is emitted: `"[{provider}] (resolve_identity) <{email}> Failed to resolve: {reason}"`
- The sync continues for all other members
- The sync result does NOT record skipped-due-to-unresolvable separately from skipped-due-to-dry-run (this is a known limitation — see §11 Future Extensions: "Unresolvable tracking")
- The action does NOT fail

#### 4.3.4 Slack Email Override Fallback Behavior

If `slack_email` override is specified but does not resolve, the action does NOT fall back to the Google email. This is intentional — if an operator specifies a `slack_email` override, they must ensure it resolves. This prevents silent resolution to the wrong user.

To fall back to Google email, simply omit the `slack_email` override from identityMap.

### 4.4 Delta Computation

#### 4.4.1 Set Algebra

Given:
- `D` = desired set (resolved platform IDs from Google Group)
- `C` = current set (current members on target platform)

```
toAdd     = D ∖ C    (in desired, not in current)
toRemove  = C ∖ D    (in current, not in desired)
unchanged = D ∩ C    (in both)
```

#### 4.4.2 Invariants

- `toAdd`, `toRemove`, and `unchanged` are disjoint sets
- `toAdd ∪ unchanged = D`
- `toRemove ∪ unchanged = C`
- `|toAdd| + |unchanged| = |D|`
- `|toRemove| + |unchanged| = |C|`

#### 4.4.3 Idempotency Guarantee

If no membership changes occurred since the last run:
- `toAdd = []`, `toRemove = []`, `unchanged = D = C`
- Zero mutations applied
- Audit log shows `+0 -0 =N`

---

## 5. Module Specifications

### 5.1 types — Shared Type Definitions

**File:** `src/types.ts`

All shared types are defined in this module. Other modules import from here.

#### 5.1.1 Branded Types

```typescript
/** A lowercased email address. Enforces normalization at compile time. */
type NormalizedEmail = string & { readonly __brand: "NormalizedEmail" };

function normalizeEmail(raw: string): NormalizedEmail {
  return raw.toLowerCase() as NormalizedEmail;
}

/** A lowercased GitHub username. */
type GitHubUsername = string & { readonly __brand: "GitHubUsername" };

/** An opaque Slack user ID (e.g., "U0123456789"). */
type SlackUserId = string & { readonly __brand: "SlackUserId" };
```

#### 5.1.2 Provider Types

```typescript
type SourceProvider = "google";
type TargetProviderName = "github" | "slack";
type ProviderName = SourceProvider | TargetProviderName;
```

#### 5.1.3 Audit Types

```typescript
type AuditAction =
  | "fetch_members"
  | "resolve_identity"
  | "compute_delta"
  | "add_member"
  | "remove_member"
  | "skip_member"
  | "abort_sync"
  | "apply_sync"
  | "threshold_guard";

interface AuditEntry {
  timestamp: string;       // ISO 8601 (e.g., "2026-03-17T14:30:00.000Z")
  level: "info" | "warn" | "error" | "debug";
  provider?: ProviderName;
  action?: AuditAction;
  identity?: string;       // The email, username, or Slack user ID being acted upon
  message: string;         // Human-readable description
  metadata?: Record<string, unknown>; // Arbitrary structured data
}
```

#### 5.1.4 Core Domain Types

```typescript
interface GroupMember {
  email: NormalizedEmail;
  role: "OWNER" | "MANAGER" | "MEMBER"; // Informational only — not used for authorization.
}

interface IdentityMapping {
  github?: string;       // GitHub username override. Case-insensitive (lowered before comparison).
  slack_email?: string;  // Alternate email for Slack lookup when it differs from Google email.
}

interface SyncDelta<T = string> {
  toAdd: T[];       // Identities present in source but absent from target.
  toRemove: T[];    // Identities present in target but absent from source.
  unchanged: T[];   // Identities present in both. No action taken.
}

interface FailedIdentity {
  identity: string;       // Platform-specific ID
  error: string;          // Human-readable: "{method} failed: {status} {message}"
  code?: string;          // Machine-readable error code (e.g., "users_not_found", "422")
  retryable?: boolean;    // Whether the failure was a transient error
}

interface SyncResult {
  provider: TargetProviderName;
  added: string[];
  removed: string[];
  failed: FailedIdentity[];
  skipped: string[];
  dryRun: boolean;
}

interface SyncSummary {
  sourceGroup: string;
  memberCount: number;
  results: SyncResult[];
  dryRun: boolean;
  durationMs: number;
}

interface Config {
  google: {
    groupEmail: string;
    serviceAccountKey: string; // Base64-encoded GCP service account JSON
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
    usergroupHandle: string; // Without "@" prefix
    enabled: boolean;
  };
  identityMap: Record<NormalizedEmail, IdentityMapping>;
  dryRun: boolean;
  removalThresholdPercent: number; // Default: 50. Set to 100 to disable.
}
```

#### 5.1.5 Provider Client Interfaces

These interfaces define the shapes used for mocking in tests:

```typescript
interface GoogleGroupsClient {
  listMembers(groupEmail: string): Promise<GroupMember[]>;
}

interface GitHubTeamClient {
  getCurrentMembers(): Promise<GitHubUsername[]>;
  resolveUsername(email: NormalizedEmail, identityMap: Record<NormalizedEmail, IdentityMapping>): Promise<GitHubUsername | null>;
  addMember(username: GitHubUsername): Promise<void>;
  removeMember(username: GitHubUsername): Promise<void>;
}

interface SlackUserGroupClient {
  getUsergroupId(): Promise<string>;
  resolveUserId(email: NormalizedEmail, identityMap: Record<NormalizedEmail, IdentityMapping>): Promise<SlackUserId | null>;
  getCurrentMembers(): Promise<SlackUserId[]>;
  updateMembers(userIds: SlackUserId[]): Promise<void>;
}

interface TargetProvider {
  getCurrentMembers(): Promise<string[]>;
  computeDelta(
    sourceMembers: GroupMember[],
    identityMap: Record<NormalizedEmail, IdentityMapping>
  ): Promise<SyncDelta>;
  applySync(delta: SyncDelta, dryRun: boolean): Promise<SyncResult>;
}
```

---

### 5.2 config — Configuration & Validation

**File:** `src/config.ts`

#### 5.2.1 Behavior: `loadConfig(getInput)`

The function accepts an injectable `getInput` parameter for testability:

```typescript
type InputReader = (name: string, options?: { required?: boolean }) => string;

export function loadConfig(getInput: InputReader = core.getInput): Config { ... }
```

| Condition | Behavior |
|---|---|
| `google_group_email` missing | Throws: `Required input 'google_group_email' is not set` |
| `google_service_account_key` missing | Throws: `Required input 'google_service_account_key' is not set` |
| `google_admin_email` missing | Throws: `Required input 'google_admin_email' is not set` |
| `identity_map` is invalid JSON | Throws: `Invalid identity_map JSON: <parse error>` |
| `identity_map` is empty or omitted | Parses to `{}` — all resolution falls through to API lookup |
| `identity_map` keys contain uppercase | Normalize all keys to lowercase via `normalizeEmail()` |
| `identity_map` has duplicate keys after normalization | Throws: `Duplicate identityMap key after normalization: <key>` |
| `sync_github` is not `"false"` AND `github_org` is empty | Throws: `GitHub sync enabled but missing required inputs...` |
| `sync_slack` is not `"false"` AND `slack_token` is empty | Throws: `Slack sync enabled but missing required inputs...` |
| `sync_github` is `"false"` | `config.github.enabled = false`, no validation of GitHub fields |
| `sync_slack` is `"false"` | `config.slack.enabled = false`, no validation of Slack fields |
| `sync_github` is `"false"` AND `sync_slack` is `"false"` | Both disabled. sync.ts returns empty results with warning. |
| `dry_run` is `"true"` | `config.dryRun = true` |
| `dry_run` is anything else (including omitted) | `config.dryRun = false` |
| `removal_threshold_percent` is a valid number | Parsed to `config.removalThresholdPercent` |
| `removal_threshold_percent` is empty or omitted | Defaults to `50` |

**Identity map size limit:** No hard limit enforced by the action. GitHub Actions has a 256 KB limit on variable values, so `identity_map` JSON must fit within that constraint. For typical use cases (50–500 members), this is not a concern.

#### 5.2.2 Test Expectations

```
TEST: loadConfig throws on missing google_group_email
  GIVEN: getInput("google_group_email") returns ""
  WHEN:  loadConfig(getInput) is called
  THEN:  throws Error with message containing "google_group_email"

TEST: loadConfig parses valid identity_map
  GIVEN: getInput("identity_map") returns '{"a@b.com":{"github":"auser"}}'
  WHEN:  loadConfig(getInput) is called
  THEN:  config.identityMap["a@b.com"].github === "auser"

TEST: loadConfig normalizes identityMap keys to lowercase
  GIVEN: getInput("identity_map") returns '{"Alice@Acme.COM":{"github":"alice"}}'
  WHEN:  loadConfig(getInput) is called
  THEN:  config.identityMap has key "alice@acme.com" (NormalizedEmail)
  AND:   config.identityMap["alice@acme.com"].github === "alice"

TEST: loadConfig throws on duplicate keys after normalization
  GIVEN: getInput("identity_map") returns '{"A@b.com":{"github":"x"},"a@b.com":{"github":"y"}}'
  WHEN:  loadConfig(getInput) is called
  THEN:  throws Error with message containing "Duplicate identityMap key after normalization"

TEST: loadConfig defaults identity_map to empty object
  GIVEN: getInput("identity_map") returns ""
  WHEN:  loadConfig(getInput) is called
  THEN:  config.identityMap deep equals {}

TEST: loadConfig skips GitHub validation when disabled
  GIVEN: getInput("sync_github") returns "false"
  AND:   getInput("github_org") returns ""
  WHEN:  loadConfig(getInput) is called
  THEN:  does not throw, config.github.enabled === false

TEST: loadConfig allows disabling both providers
  GIVEN: getInput("sync_github") returns "false"
  AND:   getInput("sync_slack") returns "false"
  WHEN:  loadConfig(getInput) is called
  THEN:  config.github.enabled === false, config.slack.enabled === false

TEST: loadConfig throws on malformed identity_map JSON
  GIVEN: getInput("identity_map") returns "{not valid json"
  WHEN:  loadConfig(getInput) is called
  THEN:  throws Error with message containing "Invalid identity_map JSON"

TEST: loadConfig defaults removal_threshold_percent to 50
  GIVEN: getInput("removal_threshold_percent") returns ""
  WHEN:  loadConfig(getInput) is called
  THEN:  config.removalThresholdPercent === 50
```

---

### 5.3 logger — Structured Audit Logging

**File:** `src/logger.ts`

#### 5.3.1 Behavior

| Method | GitHub Actions Output | Storage |
|---|---|---|
| `info(msg, ctx?)` | `core.info(formatted)` | Appended to internal array |
| `warn(msg, ctx?)` | `core.warning(formatted)` | Appended to internal array |
| `error(msg, ctx?)` | `core.error(formatted)` | Appended to internal array |
| `debug(msg, ctx?)` | `core.debug(formatted)` | Appended to internal array |
| `getEntries()` | — | Returns shallow copy of entries array |
| `emitSummary()` | `core.startGroup` → JSON dump → `core.endGroup` | — |

**Formatting rule:** The human-readable prefix is constructed as `[provider] (action) <identity> message`. Segments with missing context fields are omitted.

The `ctx` parameter accepts fields from `AuditEntry` (`provider`, `action`, `identity`, `metadata`). The logger automatically adds `timestamp` (ISO 8601) and `level`.

#### 5.3.2 Test Expectations

```
TEST: logger.info emits to core.info with formatted prefix
  GIVEN: logger instance
  WHEN:  logger.info("Added member", { provider: "github", action: "add_member", identity: "jdoe" })
  THEN:  core.info called with "[github] (add_member) <jdoe> Added member"

TEST: logger stores entries in order with full context
  GIVEN: logger instance
  WHEN:  logger.info("first")
         logger.warn("second", { provider: "github" })
         logger.error("third", { provider: "slack", identity: "U123" })
  THEN:  getEntries() returns 3 entries where:
         entries[0].message === "first", entries[0].level === "info", entries[0].timestamp matches ISO 8601
         entries[1].message === "second", entries[1].provider === "github"
         entries[2].message === "third", entries[2].provider === "slack", entries[2].identity === "U123"

TEST: logger.emitSummary wraps in group
  GIVEN: logger with 2 entries
  WHEN:  emitSummary() called
  THEN:  core.startGroup called with "Audit Log (JSON)"
  AND:   core.info called with JSON.stringify of entries
  AND:   core.endGroup called
```

---

### 5.4 providers/google — Google Groups Source Provider

**File:** `src/providers/google.ts`

#### 5.4.1 Authentication & Configuration

Uses a GCP service account with domain-wide delegation. The service account key is provided as a Base64-encoded JSON string. Authentication impersonates the provided `adminEmail` with scope `admin.directory.group.member.readonly`.

**Contract:** The caller is responsible for ensuring the service account has been granted the scope in Google Workspace Admin → Security → API Controls → Domain-wide Delegation. If the delegation is missing, the API will return a 403, which surfaces as a thrown error.

**Retry behavior:** Transient failures (429, 500, 502, 503) are retried per §4.2.4. Non-transient errors propagate to the caller.

#### 5.4.2 Scope: Direct Members Only

The Google Groups Directory API `members.list` returns **direct members only**. Nested groups are NOT expanded. If `engineering@acme.com` contains `backend-team@acme.com` as a member, only `backend-team@acme.com` itself appears as a member entry — the backend team's individual members are not included.

#### 5.4.3 Behavior: `listMembers(groupEmail)`

| Condition | Behavior |
|---|---|
| Group has active members | Returns array of `GroupMember` with lowercased emails |
| Group has inactive/suspended members | Excluded (only `status === "ACTIVE"` passes) |
| Group has > 200 members | Paginates via `nextPageToken` until exhausted |
| Group email is invalid / not found | Google API throws → error propagates to caller |
| Service account lacks delegation | Google API returns 403 → error propagates |
| Member has no email field | Excluded (defensive — should not occur in practice) |
| Member has no role field | Excluded |

**Pagination contract:** Uses `maxResults: 200` per page. Continues fetching while `nextPageToken` is non-null. All pages are accumulated before returning.

**Email normalization:** All emails are lowercased via `normalizeEmail()` before returning, producing `NormalizedEmail` values.

**Role passthrough:** The `role` field ("OWNER", "MANAGER", "MEMBER") is captured for informational/audit purposes but is NOT used to determine sync behavior. All active members are synced regardless of role.

#### 5.4.4 Error Messages

- API errors propagate with the original message from `googleapis`
- Log format: `"[google] (fetch_members) Google Groups API error: {status} {message}"`

#### 5.4.5 Test Expectations

```
TEST: listMembers returns only ACTIVE members with lowercased emails
  GIVEN: Google API returns [
    { email: "Alice@Acme.COM", role: "OWNER", status: "ACTIVE" },
    { email: "bob@acme.com", role: "MEMBER", status: "SUSPENDED" },
    { email: "carol@acme.com", role: "MEMBER", status: "ACTIVE" }
  ]
  WHEN:  listMembers("eng@acme.com") called
  THEN:  returns [
    { email: "alice@acme.com", role: "OWNER" },
    { email: "carol@acme.com", role: "MEMBER" }
  ]

TEST: listMembers paginates correctly
  GIVEN: Google API returns page 1 with nextPageToken="abc", page 2 with no token
  WHEN:  listMembers called
  THEN:  both pages' members are accumulated in the result

TEST: listMembers propagates API errors
  GIVEN: Google API throws "Request had insufficient authentication scopes"
  WHEN:  listMembers called
  THEN:  error propagates unchanged

TEST: listMembers excludes members without email
  GIVEN: Google API returns [{ role: "MEMBER", status: "ACTIVE" }] (no email field)
  WHEN:  listMembers called
  THEN:  returns []
```

---

### 5.5 providers/github — GitHub Teams Target Provider

**File:** `src/providers/github.ts`

The factory function returns the `TargetProvider` interface type:

```typescript
export function createGitHubClient(
  config: Config["github"],
  logger: AuditLogger
): TargetProvider { ... }
```

#### 5.5.1 Identity Resolution: `resolveUsername(email, identityMap)`

**Resolution order (first match wins):**

1. `identityMap[email].github` — explicit override, returned as-is (lowercased)
2. GitHub Search API: `GET /search/users?q={email}+in:email&per_page=1` — returns `items[0].login` or null
3. If both fail → returns `null`, logs warning, member is skipped

**Caching contract:** Results are cached in a `Map<NormalizedEmail, GitHubUsername | null>` for the duration of a single action run. The cache key is the email address. Explicit mappings bypass the cache entirely (they're deterministic). Cache prevents redundant API calls when the same email appears in multiple groups (future multi-group support).

**Case normalization:** All resolved usernames are lowercased before storage and comparison.

#### 5.5.2 Behavior: `getCurrentMembers()`

Fetches all members of `{org}/{team_slug}` via paginated `GET /orgs/{org}/teams/{team_slug}/members` (100 per page). Returns lowercased login names.

| Condition | Behavior |
|---|---|
| Team has members | Returns `GitHubUsername[]` of lowercased logins |
| Team is empty | Returns `[]` |
| Team does not exist | Octokit throws 404 → propagates |
| Token lacks required scope | Octokit throws 403 → propagates |
| Pagination (>100 members) | Fetches pages until empty response |

#### 5.5.3 Behavior: `computeDelta(sourceMembers, identityMap)`

1. Resolves each `sourceMembers[].email` → GitHub username via `resolveUsername()`
2. Unresolvable members are skipped (logged at warn level per §4.2.2)
3. Fetches current team members via `getCurrentMembers()`
4. Computes set difference per §4.4.1

**Invariant:** Every identity appears in exactly one bucket (`toAdd`, `toRemove`, or `unchanged`).

#### 5.5.4 Behavior: `applySync(delta, dryRun)`

| Condition | Behavior |
|---|---|
| `dryRun === true` | Returns `SyncResult` with `skipped = [...toAdd, ...toRemove]`, no API calls |
| Threshold guard triggers (§4.1.2) | Returns `SyncResult` with all in `skipped`, no API calls |
| `delta.toAdd` has entries | Calls `addOrUpdateMembershipForUserInOrg` with `role: "member"` for each |
| `delta.toRemove` has entries | Calls `removeMembershipForUserInOrg` for each |
| Single add/remove fails | Error captured in `result.failed[]`, remaining members still processed |
| All adds/removes fail | All failures in `result.failed[]`, result still returned (no throw) |

**Per-user error isolation:** Each `addOrUpdateMembershipForUserInOrg` and `removeMembershipForUserInOrg` call is wrapped in its own try/catch. A failure for user A does not prevent processing user B.

**Role assignment:** All added members receive `role: "member"`. The Google Group role (OWNER/MANAGER) is NOT mapped to GitHub team maintainer role. This is intentional — team maintainer status is a GitHub-specific privilege that should be managed separately.

#### 5.5.5 Error Messages

- Resolution: `"[github] (resolve_identity) <{email}> Failed to resolve: {reason}"`
- getCurrentMembers: `"[github] (fetch_members) GitHub API error: {status} {message}"`
- applySync per-user: `{ identity: "{username}", error: "addOrUpdateMembershipForUserInOrg failed: {status} {message}" }`

#### 5.5.6 Test Expectations

```
TEST: resolveUsername prefers explicit mapping over API
  GIVEN: identityMap = { "alice@acme.com": { github: "alice-gh" } }
  AND:   GitHub search would return "alice-other"
  WHEN:  resolveUsername("alice@acme.com", identityMap) called
  THEN:  returns "alice-gh" (no API call made)

TEST: resolveUsername falls back to GitHub search
  GIVEN: identityMap = {}
  AND:   GitHub search for "bob@acme.com" returns login "bobsmith"
  WHEN:  resolveUsername("bob@acme.com", identityMap) called
  THEN:  returns "bobsmith"

TEST: resolveUsername caches API results
  GIVEN: identityMap = {}
  AND:   GitHub search for "carol@acme.com" returns "carol"
  WHEN:  resolveUsername called twice for "carol@acme.com"
  THEN:  GitHub API called exactly once

TEST: resolveUsername returns null on search failure
  GIVEN: GitHub search API throws network error
  WHEN:  resolveUsername called
  THEN:  returns null, logger.warn called with message containing "resolve_identity"

TEST: computeDelta correctly partitions members
  GIVEN: source emails resolve to ["alice", "bob", "carol"]
  AND:   current GitHub team = ["bob", "dave"]
  WHEN:  computeDelta called
  THEN:  toAdd = ["alice", "carol"], toRemove = ["dave"], unchanged = ["bob"]

TEST: applySync in dry run makes no API calls
  GIVEN: delta = { toAdd: ["alice"], toRemove: ["dave"], unchanged: ["bob"] }
  AND:   dryRun = true
  WHEN:  applySync called
  THEN:  no Octokit methods called
  AND:   result.skipped = ["alice", "dave"]

TEST: applySync isolates per-user failures
  GIVEN: delta = { toAdd: ["alice", "bob"], toRemove: [], unchanged: [] }
  AND:   addOrUpdateMembership throws for "alice" but succeeds for "bob"
  WHEN:  applySync called
  THEN:  result.added = ["bob"]
  AND:   result.failed = [{ identity: "alice", error: "addOrUpdateMembershipForUserInOrg failed: ...", retryable: false }]

TEST: applySync triggers threshold guard on excessive removal
  GIVEN: currentMembers = 20 usernames
  AND:   delta = { toAdd: [], toRemove: 15 usernames, unchanged: 5 }
  AND:   config.removalThresholdPercent = 50
  WHEN:  applySync called
  THEN:  no Octokit mutation methods called
  AND:   result.skipped contains all 15 removals
  AND:   logger.error called with "Threshold guard triggered"
```

---

### 5.6 providers/slack — Slack User Groups Target Provider

**File:** `src/providers/slack.ts`

The factory function returns the `TargetProvider` interface type:

```typescript
export function createSlackClient(
  config: Config["slack"],
  logger: AuditLogger
): TargetProvider { ... }
```

#### 5.6.1 User Group Resolution: `getUsergroupId()`

Fetches all active user groups via `usergroups.list({ include_disabled: false })` and finds the one matching `usergroupHandle`. Result is cached for the run.

| Condition | Behavior |
|---|---|
| Handle found | Returns group ID, caches it |
| Handle not found | Throws: `Slack user group with handle '...' not found` |
| Bot lacks `usergroups:read` | Slack API error → propagates |

#### 5.6.2 Identity Resolution: `resolveUserId(email, identityMap)`

**Resolution order:**

1. Determine lookup email: `identityMap[email].slack_email ?? email`
2. Check `userIdCache` for the lookup email
3. Call `users.lookupByEmail({ email: lookupEmail })`
4. Return `user.id` or null

| Condition | Behavior |
|---|---|
| `slack_email` override exists | Uses override email for lookup |
| No override | Uses Google email directly |
| Slack returns user | Caches and returns user ID |
| Slack returns `users_not_found` error | Logs warning, caches null, returns null |
| Other Slack error | Re-throws (not a resolution failure — likely auth/network) |

**Caching contract:** Cache key is the **lookup email** (not the Google email). This means if `identityMap` maps `alice@acme.com` → `slack_email: "alice@personal.com"`, the cache key is `"alice@personal.com"`.

**Slack error discrimination:** Use the `@slack/web-api` SDK's error types for discrimination:

```typescript
import { ErrorCode, WebAPICallError } from "@slack/web-api";

function isSlackPlatformError(err: unknown, code: string): boolean {
  return (
    err instanceof Error &&
    (err as WebAPICallError).code === ErrorCode.PlatformError &&
    (err as WebAPICallError).data?.error === code
  );
}
```

Only `users_not_found` platform errors are caught and treated as resolution failures. All other errors (including `token_revoked`, network errors, etc.) are re-thrown.

#### 5.6.3 Behavior: `getCurrentMembers()`

Calls `usergroups.users.list({ usergroup: <id> })`. Returns array of Slack user IDs (`SlackUserId[]`).

**Pagination:** The Slack `usergroups.users.list` endpoint does not paginate — it returns all members in a single response. If Slack changes this behavior in the future, pagination should use cursor-based iteration via `response_metadata.next_cursor`.

#### 5.6.4 Behavior: `computeDelta(sourceMembers, identityMap)`

Same set-difference logic as GitHub provider (§4.4.1), but operating on Slack user IDs instead of GitHub usernames.

#### 5.6.5 Behavior: `applySync(delta, dryRun)`

**Critical difference from GitHub:** Slack's `usergroups.users.update` is a **SET operation** — it replaces the entire membership list atomically. There is no per-user add/remove API for user groups.

| Condition | Behavior |
|---|---|
| `dryRun === true` | Returns result with `skipped`, no API call |
| Threshold guard triggers (§4.1.2) | Returns result with all in `skipped`, no API call |
| Normal sync | Computes `finalUserIds = (current + toAdd) - toRemove`, calls `usergroups.users.update` |
| `finalUserIds` is empty | Aborts with warning — Slack requires ≥1 member. `toRemove` entries go to `skipped` |
| `usergroups.users.update` succeeds | `result.added = delta.toAdd`, `result.removed = delta.toRemove` |
| `usergroups.users.update` fails | ALL identities in delta go to `result.failed` (atomic failure) |

**Atomicity implication:** Because Slack's update is all-or-nothing, a failure means zero changes were applied. This is the opposite of GitHub's per-user model. The `result.failed` array reflects this — on failure, every identity in the delta is recorded as failed.

#### 5.6.6 Error Messages

- Resolution: `"[slack] (resolve_identity) <{email}> Failed to resolve: {reason}"`
- getUsergroupId: `"Slack user group with handle '{handle}' not found"`
- applySync atomic failure: `{ identity: "{userId}", error: "usergroups.users.update failed: {error}" }` for each identity

#### 5.6.7 Test Expectations

```
TEST: getUsergroupId resolves handle to ID
  GIVEN: usergroups.list returns [{ handle: "eng", id: "S01", name: "Engineering" }]
  WHEN:  getUsergroupId() called for handle "eng"
  THEN:  returns "S01"

TEST: getUsergroupId throws on unknown handle
  GIVEN: usergroups.list returns [{ handle: "design", id: "S02" }]
  WHEN:  getUsergroupId() called for handle "eng"
  THEN:  throws with message containing "not found"

TEST: resolveUserId uses slack_email override
  GIVEN: identityMap = { "alice@acme.com": { slack_email: "alice@personal.com" } }
  AND:   users.lookupByEmail("alice@personal.com") returns { user: { id: "U01" } }
  WHEN:  resolveUserId("alice@acme.com", identityMap) called
  THEN:  returns "U01"
  AND:   users.lookupByEmail was called with "alice@personal.com", not "alice@acme.com"

TEST: resolveUserId does not fall back to Google email when slack_email fails
  GIVEN: identityMap = { "alice@acme.com": { slack_email: "alice@personal.com" } }
  AND:   users.lookupByEmail("alice@personal.com") throws users_not_found
  WHEN:  resolveUserId("alice@acme.com", identityMap) called
  THEN:  returns null (does NOT try "alice@acme.com")

TEST: resolveUserId handles users_not_found gracefully
  GIVEN: users.lookupByEmail throws WebAPICallError with data.error === "users_not_found"
  WHEN:  resolveUserId called
  THEN:  returns null, logger.warn called

TEST: resolveUserId re-throws non-resolution errors
  GIVEN: users.lookupByEmail throws WebAPICallError with data.error === "token_revoked"
  WHEN:  resolveUserId called
  THEN:  error re-thrown (not caught)

TEST: applySync prevents empty user group
  GIVEN: current members = ["U01"], delta.toRemove = ["U01"], delta.toAdd = []
  WHEN:  applySync called (dryRun = false)
  THEN:  usergroups.users.update NOT called
  AND:   result.skipped = ["U01"]
  AND:   logger.warn called with "at least one member"

TEST: applySync treats Slack failure as atomic
  GIVEN: delta = { toAdd: ["U02", "U03"], toRemove: ["U04"], unchanged: [] }
  AND:   usergroups.users.update throws "channel_not_found"
  WHEN:  applySync called
  THEN:  result.failed has 3 entries (U02, U03, U04), each with error containing "usergroups.users.update failed"
  AND:   result.added = [], result.removed = []
```

---

### 5.7 sync — Orchestrator

**File:** `src/sync.ts`

#### 5.7.1 Pipeline Stages

```
Stage 1: Fetch source of truth (Google Groups)
  → On failure: throw (halts entire run)
  → On zero members: abort with warning (returns early) [S1]

Stage 2a: GitHub sync (if enabled)
  → Identity resolution → Delta → Threshold check [S2] → Apply
  → On failure: capture in results, continue to Stage 2b

Stage 2b: Slack sync (if enabled)
  → Identity resolution → Delta → Threshold check [S2] → Apply
  → On failure: capture in results, continue to Stage 3

Stage 3: Assemble and return SyncSummary
```

#### 5.7.2 Behavior: `runSync(config, logger)`

| Condition | Behavior |
|---|---|
| Google API fails | Throws `Error("Google Groups API failure: ...")` — action fails |
| Google returns 0 members | Logs warning, returns early with empty results. **Does NOT proceed to sync targets.** |
| GitHub sync enabled | Creates client, computes delta, applies sync. Captures result. |
| GitHub sync throws | Logs error, pushes `SyncResult` with `failed: [{ identity: "*", error }]`, continues |
| Slack sync enabled | Creates client, computes delta, applies sync. Captures result. |
| Slack sync throws | Logs error, pushes `SyncResult` with `failed: [{ identity: "*", error }]`, continues |
| Both providers disabled | Returns summary with empty results array and logs warning |

**Return value:** `SyncSummary` with `sourceGroup`, `memberCount`, `results[]`, `dryRun`, `durationMs`.

**Duration tracking:** `Date.now()` captured at start. `durationMs` computed at return.

#### 5.7.3 Zero-Member Guard

This is a critical safety mechanism. If the Google API returns an empty member list, the most likely explanation is an API/permissions issue, NOT that everyone was removed from the group. Proceeding would remove all current members from GitHub and Slack — a catastrophic outcome.

**Contract:** When `sourceMembers.length === 0`:
- Log at `warn` level: `"Google Group has zero active members — aborting sync to prevent accidental mass removal"`
- Return `SyncSummary` with `memberCount: 0` and `results: []`
- Do NOT create GitHub or Slack clients
- Do NOT call any target provider APIs

#### 5.7.4 Provider Independence

**Contract:** A thrown error from the GitHub provider block MUST NOT prevent the Slack provider block from executing, and vice versa. Each provider block is wrapped in its own try/catch. The `results[]` array captures both successes and failures.

#### 5.7.5 Test Expectations

```
TEST: runSync aborts on zero Google Group members
  GIVEN: Google returns [] members
  WHEN:  runSync called
  THEN:  returns { memberCount: 0, results: [] }
  AND:   no GitHub or Slack clients created
  AND:   logger.warn called with "zero active members"

TEST: runSync continues Slack sync after GitHub failure
  GIVEN: Google returns 5 members
  AND:   GitHub client creation throws "Bad credentials"
  AND:   Slack sync would succeed
  WHEN:  runSync called
  THEN:  results has 2 entries
  AND:   results[0].provider === "github", results[0].failed.length === 1
  AND:   results[1].provider === "slack", results[1].added.length > 0

TEST: runSync propagates Google API failure
  GIVEN: Google API throws "Request failed with status 403"
  WHEN:  runSync called
  THEN:  throws Error("Google Groups API failure: Request failed with status 403")

TEST: runSync skips disabled providers
  GIVEN: config.github.enabled = false, config.slack.enabled = true
  AND:   Google returns 3 members
  WHEN:  runSync called
  THEN:  results has exactly 1 entry with provider === "slack"

TEST: runSync warns when both providers disabled
  GIVEN: config.github.enabled = false, config.slack.enabled = false
  WHEN:  runSync called
  THEN:  returns summary with results: []
  AND:   logger.warn called

TEST: runSync captures duration
  GIVEN: sync completes in ~50ms
  WHEN:  runSync called
  THEN:  summary.durationMs is >= 0 and reasonable
```

---

### 5.8 index — Action Entry Point

**File:** `src/index.ts`

#### 5.8.1 Behavior

1. Creates `AuditLogger` instance
2. Calls `loadConfig()` — on failure, sets action as failed
3. Calls `runSync(config, logger)` — on failure, sets action as failed
4. Sets `sync_summary` output as JSON string
5. Calls `formatSummary()` and writes GitHub Actions job summary table
6. Calls `logger.emitSummary()` to dump JSON audit log
7. If any `result.failed` entries exist and NOT a dry run, emits `core.warning`

**Error handling contract:** The entry point's catch block calls `logger.emitSummary()` BEFORE `core.setFailed()`. This ensures the audit log is always emitted, even on crash.

#### 5.8.2 Summary Formatting

The `formatSummary()` function is extracted into `src/summary.ts` as a pure function for independent testability:

```typescript
export function formatSummary(summary: SyncSummary, dryRun: boolean): string { ... }
```

Rendered via `core.summary`. Structure:

```
## Group Sync Results [DRY RUN]

**Source:** engineering@acme.com (24 members) | **Duration:** 3421ms

### github
| Metric   | Count | Details           |
|----------|-------|-------------------|
| Added    | 1     | new-hire          |
| Removed  | 1     | ex-employee       |
| Failed   | 0     | —                 |
| Skipped  | 0     | —                 |
```

---

## 6. GitHub Actions Integration

### 6.1 Workflow Configuration

```yaml
name: Group Sync

on:
  schedule:
    - cron: '15 * * * *'    # Hourly at :15 (avoids :00 congestion)
  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
        default: false

concurrency:
  group: group-sync
  cancel-in-progress: false   # Don't cancel running sync — let it finish

jobs:
  sync:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      - run: npm ci
      - run: npm run build
      - name: Run sync
        uses: ./
        with:
          google_group_email: ${{ vars.GOOGLE_GROUP_EMAIL }}
          google_service_account_key: ${{ secrets.GOOGLE_SA_KEY_BASE64 }}
          google_admin_email: ${{ vars.GOOGLE_ADMIN_EMAIL }}
          github_org: ${{ vars.GITHUB_ORG }}
          github_team_slug: ${{ vars.GITHUB_TEAM_SLUG }}
          github_token: ${{ secrets.GH_TEAM_ADMIN_TOKEN }}
          slack_token: ${{ secrets.SLACK_BOT_TOKEN }}
          slack_usergroup_handle: ${{ vars.SLACK_USERGROUP_HANDLE }}
          identity_map: ${{ vars.IDENTITY_MAP }}
          dry_run: ${{ github.event.inputs.dry_run || 'false' }}
          removal_threshold_percent: '50'
      - name: Notify on failure
        if: failure()
        uses: slackapi/slack-github-action@v1
        with:
          payload: |
            {"text": "Group Sync FAILED: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"}
        env:
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_ALERTS_WEBHOOK }}
```

### 6.2 Concurrency

**Why `cancel-in-progress: false`:** A sync run in progress should complete to avoid leaving state partially applied (especially GitHub, which does per-user mutations). If the cron fires while a sync is running, the new run waits in queue.

### 6.3 Timeout

The timeout is set to 15 minutes. A normal sync for ~50 members should complete in under 60 seconds. The extended timeout accounts for API rate limiting, retries with backoff, and large groups. If it exceeds 15 minutes, something is structurally wrong.

### 6.4 Secrets vs. Variables

| Type | Contains | Rationale |
|---|---|---|
| **Secrets** | `GOOGLE_SA_KEY_BASE64`, `GH_TEAM_ADMIN_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_ALERTS_WEBHOOK` | Auth credentials — must be masked in logs |
| **Variables** | `GOOGLE_GROUP_EMAIL`, `GOOGLE_ADMIN_EMAIL`, `GITHUB_ORG`, `GITHUB_TEAM_SLUG`, `SLACK_USERGROUP_HANDLE`, `IDENTITY_MAP` | Non-sensitive configuration — visible in workflow runs for debugging |

### 6.5 Failure Notification

On job failure, a Slack message is posted to a configurable alerts channel via webhook. The message includes a link to the failed workflow run.

### 6.6 Monitoring

Key metrics to monitor (available in the `sync_summary` output and audit log):

| Metric | Source | Alert Condition |
|---|---|---|
| Run duration | `summary.durationMs` | > 5 minutes |
| Members synced | `summary.memberCount` | Sudden drop > 50% |
| Failed operations | `result.failed.length` | > 0 on non-dry-run |
| Identity resolution rate | Computed from skipped vs. total | < 90% |
| Consecutive failures | Workflow run history | >= 3 |

---

## 7. Test Plan

### 7.1 Unit Test Strategy

Each module is tested in isolation with mocked dependencies.

| Module | Mock Targets | Coverage Goal |
|---|---|---|
| `config.ts` | Injectable `getInput` function | All validation branches, JSON parse, key normalization |
| `logger.ts` | `@actions/core.{info,warning,error,debug,startGroup,endGroup}` | All log levels, formatting, summary emission |
| `summary.ts` | None (pure function) | All summary format variations |
| `providers/google.ts` | `googleapis.admin.members.list` | Pagination, filtering, email normalization, error propagation, retry |
| `providers/github.ts` | `@octokit/rest` methods | Resolution cascade, caching, delta math, per-user isolation, dry run, threshold guard |
| `providers/slack.ts` | `@slack/web-api` methods | Handle resolution, email override, `users_not_found`, atomic failure, min-member guard, threshold guard |
| `sync.ts` | All providers (mock `TargetProvider` interface) | Pipeline order, zero-member guard, provider independence, error aggregation |

### 7.2 Integration Test Strategy

Integration tests require real API credentials and are run manually or in a protected CI environment.

| Test | Setup | Assertion |
|---|---|---|
| Full dry run | Real Google Group with known members | Summary shows correct delta, zero mutations |
| Add member | Add user to Google Group, run sync | User appears in GitHub team AND Slack user group |
| Remove member | Remove user from Google Group, run sync | User removed from both targets |
| Idempotent re-run | Run sync twice with no changes | Second run shows `+0 -0 =N` |
| Partial failure | Use invalid GitHub token, valid Slack token | GitHub fails, Slack succeeds |
| Concurrent modification | Manually remove user from Slack while sync is running | Sync re-adds user (source of truth wins) |

### 7.3 Mock Fixture Patterns

Mock factories use typed generics to maintain type safety:

```typescript
function mockGoogleClient(members: GroupMember[]): GoogleGroupsClient {
  return {
    listMembers: vi.fn<() => Promise<GroupMember[]>>().mockResolvedValue(members),
  };
}

function mockGitHubState(currentMembers: GitHubUsername[]) {
  return {
    getCurrentMembers: vi.fn<() => Promise<GitHubUsername[]>>().mockResolvedValue(currentMembers),
    resolveUsername: vi.fn<(email: NormalizedEmail) => Promise<GitHubUsername | null>>(),
    addMember: vi.fn<(username: GitHubUsername) => Promise<void>>().mockResolvedValue(undefined),
    removeMember: vi.fn<(username: GitHubUsername) => Promise<void>>().mockResolvedValue(undefined),
  };
}

function mockSlackState(currentMembers: SlackUserId[]) {
  return {
    getUsergroupId: vi.fn<() => Promise<string>>().mockResolvedValue("S01"),
    resolveUserId: vi.fn<(email: NormalizedEmail) => Promise<SlackUserId | null>>(),
    getCurrentMembers: vi.fn<() => Promise<SlackUserId[]>>().mockResolvedValue(currentMembers),
    updateMembers: vi.fn<(userIds: SlackUserId[]) => Promise<void>>().mockResolvedValue(undefined),
  };
}
```

---

## 8. Edge Cases & Behavioral Contracts

### 8.1 Email Case Sensitivity

| Platform | Email Handling |
|---|---|
| Google | Emails lowercased on fetch via `normalizeEmail()` |
| GitHub | Usernames lowercased on resolve and on fetch |
| Slack | User IDs are case-sensitive strings (opaque), but lookup emails are case-insensitive per Slack API |
| Identity Map | Keys are normalized to lowercase at config load time (§5.2.1) |

### 8.2 Duplicate Emails in Google Group

Google Groups does not allow duplicate members, but nested groups could cause an email to appear in multiple API pages. The `Map<NormalizedEmail, GroupMember>` in resolution naturally deduplicates by email.

### 8.3 Race Condition: Concurrent External Modification

If an operator manually adds/removes a member on GitHub or Slack between the `getCurrentMembers()` call and the `applySync()` call:

- **GitHub:** `addOrUpdateMembershipForUserInOrg` is idempotent — adding an already-added user succeeds. Removing an already-removed user returns 404, which is caught.
- **Slack:** `usergroups.users.update` replaces the full list — any concurrent change is overwritten. This is intentional and correct behavior under the "Google is source of truth" principle. If User A is manually removed from Slack but is still in the Google Group, the sync re-adds User A. The manual removal is a temporary inconsistency that the sync corrects.

### 8.4 Large Groups (500+ Members)

| API | Rate Limit | Mitigation |
|---|---|---|
| Google Admin SDK | 2,400 requests/min/user | Pagination at 200/page. 500 members = 3 pages. |
| GitHub Search API | 30 requests/min (authenticated) | Cache + identity map + retry. 500 unresolved members would take ~17 minutes — MUST use identity map for large groups. |
| GitHub Teams API | 5,000 requests/hr | Pagination + per-user ops. 500 members = ~502 requests. |
| Slack Web API | Tier 2 (~20 req/min for lookupByEmail) | Cache + identity map + retry. 500 lookups = ~25 minutes without cache. |

**Recommendation for large groups:** Provide a complete `identityMap` to eliminate all API-based identity resolution. This reduces the sync to ~3 API calls total (fetch source, fetch targets, apply deltas).

### 8.5 GitHub Organization Membership Requirement

`addOrUpdateMembershipForUserInOrg` requires the user to be a member (or pending member) of the GitHub organization. If the user is not in the org, the API returns a 422. This is captured in `result.failed[]` with the error message.

**Implication:** The sync action manages **team** membership, not **organization** membership. Users must be invited to the org separately. A future extension could optionally auto-invite (see §11).

### 8.6 Slack Deactivated Users

If a Slack user is deactivated, `users.lookupByEmail` still returns their user ID. However, including a deactivated user in `usergroups.users.update` will either silently skip them or error (behavior varies). The action logs any such failures.

### 8.7 Google Group with Only Suspended Members

If all members have `status !== "ACTIVE"`, the resulting member list is empty. The zero-member guard (§4.1.1) activates and aborts the sync.

### 8.8 Invalid GitHub Username in Identity Map

If `identityMap` specifies a GitHub username that doesn't exist or is not in the organization:
- The resolution passes through (no API lookup occurs for explicit mappings)
- `applySync()` attempts to add the user via `addOrUpdateMembershipForUserInOrg`
- GitHub API returns 422 "Unprocessable Entity"
- Error is captured in `result.failed[]`
- The action does NOT validate identity maps at config load time (see §11: "Identity map validation")

**Mitigation:** Validate identity map usernames manually, or implement the "Identity map validation" future extension.

### 8.9 Slack User Group Temporarily Disabled

If the target user group is disabled in Slack:
- `getUsergroupId()` will not find it (API filters disabled groups via `include_disabled: false`)
- Throws: `"Slack user group with handle '{handle}' not found"`
- Error is caught at the orchestrator level (§5.7.4) — GitHub sync still runs
- Operator must re-enable the group in Slack admin and retry

### 8.10 GitHub Team Deleted or Renamed

If the GitHub team is deleted or the `team_slug` changes:
- `getCurrentMembers()` calls `GET /orgs/{org}/teams/{team_slug}/members`
- GitHub API returns 404 "Not Found"
- Error propagates to `sync.ts` orchestrator
- Result: `{ provider: "github", failed: [{ identity: "*", error: "..." }] }`
- Slack sync still runs (provider independence §5.7.4)

**Mitigation:** Update `GITHUB_TEAM_SLUG` variable and retry.

---

## 9. API Rate Limits & Pagination

### 9.1 Google Admin SDK

- **Endpoint:** `directory.members.list`
- **Page size:** 200 (configurable, max 200)
- **Rate limit:** 2,400 queries/min/user, 150,000 queries/day
- **Pagination:** `nextPageToken` based
- **Retry:** 429/500/503 retried per §4.2.4

### 9.2 GitHub REST API

- **Search users:** 30 req/min (authenticated). Used only for identity resolution. Mitigated by caching, identity map, and retry.
- **List team members:** Part of 5,000 req/hr core rate. Paginated at 100/page.
- **Add/remove membership:** Part of 5,000 req/hr core rate. One request per user.
- **Retry:** 429/500/503 retried per §4.2.4

### 9.3 Slack Web API

- **`usergroups.list`:** Tier 2 (~20 req/min). Called once per run.
- **`usergroups.users.list`:** Tier 2. Called once per run. No pagination (returns all members).
- **`usergroups.users.update`:** Tier 2. Called once per run (atomic set operation).
- **`users.lookupByEmail`:** Tier 2 (~20 req/min). Called once per unresolved member. **This is the bottleneck for large groups without identity maps.**
- **Retry:** 429/500/503 retried per §4.2.4

---

## 10. Security Considerations

### 10.1 Credential Storage

All credentials are stored as GitHub Actions encrypted secrets. They are masked in logs by the Actions runtime and never written to the audit log.

### 10.2 Service Account Principle of Least Privilege

The Google service account should be granted ONLY `admin.directory.group.member.readonly`. It should NOT have write access to Google Groups, user accounts, or any other Admin SDK scope.

### 10.3 GitHub Token Scope

| Token Type | Required Scope | Notes |
|---|---|---|
| Fine-Grained | `Organization: Members: Read and write` | Preferred. Scoped to specific org. |
| Classic | `admin:org` | Broader than needed. Use fine-grained if possible. |

### 10.4 Slack Token Scope

Required bot scopes: `usergroups:read`, `usergroups:write`, `users:read`, `users:read.email`. No admin scopes required.

### 10.5 Identity Map as Attack Surface

The `IDENTITY_MAP` variable is stored as a GitHub Actions variable (NOT a secret). An operator with repo write access could modify it to map a Google email to an attacker-controlled GitHub username, granting that username team access. Mitigation: restrict repo variable write access to trusted operators.

---

## 11. Future Extensions

| Extension | Description | Priority |
|---|---|---|
| **Multi-group support** | Sync multiple Google Groups to multiple teams in a single run (matrix strategy) | Medium |
| **Role mapping** | Map Google Group OWNER/MANAGER roles to GitHub team maintainer / Slack admin | Low |
| **Org invite** | Optionally invite unresolved GitHub users to the org before adding to team | Medium |
| **Webhook trigger** | Trigger sync on Google Group membership change event (via Pub/Sub) instead of polling | High |
| **State persistence** | Store last-known-good member list to detect API anomalies beyond zero-member | Medium |
| **Unresolvable tracking** | Separate `skippedUnresolvable` from `skippedDryRun` in SyncResult | Low |
| **Additional providers** | Azure AD, Jira, Linear group sync | Low |
| **Identity map validation** | Verify that mapped GitHub usernames exist and are org members at config load time | Medium |

---

## 12. Implementation Phases

### Phase 1: Core Pipeline + Safety

**Goal:** End-to-end sync for a single Google Group → single GitHub team + single Slack user group, with all safety mechanisms, dry-run validated.

1. Scaffold project (package.json, tsconfig.json, tsconfig.test.json, action.yml)
2. Implement `src/types.ts` with all shared types per §5.1
3. Implement `src/config.ts` with full validation, key normalization, and injectable `getInput` per §5.2
4. Implement `src/logger.ts` with structured audit logging per §5.3
5. Implement `src/providers/google.ts` with pagination, email normalization, and retry per §5.4
6. Implement `src/providers/github.ts` with identity resolution cascade, delta computation, per-user error isolation, threshold guard, and retry per §5.5
7. Implement `src/providers/slack.ts` with handle resolution, email override, atomic set semantics, min-member guard, threshold guard, and retry per §5.6
8. Implement `src/sync.ts` orchestrator with zero-member guard and provider independence per §5.7
9. Implement `src/summary.ts` with `formatSummary` pure function per §5.8.2
10. Implement `src/index.ts` entry point with job summary table per §5.8
11. Write workflow YAML with cron schedule, workflow_dispatch, and failure notification per §6

**Completion criteria:** `workflow_dispatch` with `dry_run=true` produces correct delta and summary table for a real Google Group.

### Phase 2: Testing & Hardening

**Goal:** Full unit test coverage for all behavioral contracts and edge cases defined in this spec.

1. Unit tests for `config.ts` — all validation branches, key normalization, threshold config per §5.2.2
2. Unit tests for `logger.ts` — all log levels, formatting, summary emission per §5.3.2
3. Unit tests for `summary.ts` — all summary format variations
4. Unit tests for `providers/google.ts` — pagination, ACTIVE filtering, email normalization, error propagation, retry per §5.4.5
5. Unit tests for `providers/github.ts` — resolution cascade, caching, delta math, per-user isolation, dry run, threshold guard per §5.5.6
6. Unit tests for `providers/slack.ts` — handle resolution, `users_not_found` handling, atomic failure, min-member guard, threshold guard per §5.6.7
7. Unit tests for `sync.ts` — pipeline order, zero-member guard, provider independence, error aggregation per §5.7.5
8. Integration test with real credentials against a test Google Group
9. Dry-run validation against production group

**Completion criteria:** All test expectations in §5 and edge cases in §8 are covered. `npm test` passes with >90% branch coverage.

### Phase 3: Production Deployment

**Goal:** Live hourly sync running against production Google Group, GitHub org, and Slack workspace.

1. Configure GCP service account with domain-wide delegation per §10.2
2. Configure GitHub fine-grained PAT with minimum required scopes per §10.3
3. Configure Slack app and bot token with required scopes per §10.4
4. Populate repo secrets (`GOOGLE_SA_KEY_BASE64`, `GH_TEAM_ADMIN_TOKEN`, `SLACK_BOT_TOKEN`, `SLACK_ALERTS_WEBHOOK`) and variables (`GOOGLE_GROUP_EMAIL`, etc.)
5. Build and commit `dist/` bundle via `npm run build`
6. Run `workflow_dispatch` with `dry_run=true` — validate audit log and summary table
7. Run `workflow_dispatch` with `dry_run=false` — confirm actual membership changes
8. Enable cron schedule
9. Monitor initial hourly runs for idempotency (consecutive runs should show `+0 -0`)

**Completion criteria:** Three consecutive hourly runs complete without errors or unintended mutations.

### Phase 4: Enhancements

**Goal:** Address the high-priority items from §11 Future Extensions.

1. Implement webhook trigger via Google Pub/Sub for near-realtime sync
2. Add matrix strategy for multi-group sync
3. Implement identity map validation at config load time

**Completion criteria:** Each enhancement has corresponding unit tests and has been validated via dry-run against production.

---

*End of specification. This document is the behavioral contract for the group-sync-action project. All implementation should conform to the behaviors, edge cases, and test expectations described herein.*
