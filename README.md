# Group Sync Action

Syncs Google Groups membership to GitHub Organization Teams and Slack User Groups.

Group Sync Action is a GitHub Action that keeps your team membership synchronized across platforms. It treats your Google Group as the single source of truth and automatically syncs membership to GitHub and Slack on an hourly schedule or on demand.

## How It Works

- **Single source of truth**: Google Groups is the authoritative roster. All other platforms are derived state.
- **Hourly sync**: Runs automatically at the 15-minute mark of every hour (`:15 * * * *`) or on manual dispatch.
- **Dry-run support**: Test changes before applying them.
- **Safety guards**: Zero-member guard, threshold guard, per-user error isolation, Slack minimum-member enforcement, and provider independence ensure safe operation.

## Quick Start

### Prerequisites

Before setting up Group Sync Action, you need:

1. **Google Cloud**: A service account with domain-wide delegation enabled and scope `admin.directory.group.member.readonly`
2. **GitHub**: A fine-grained personal access token with `Organization: Members: Read and write` scope
3. **Slack**: A bot token with scopes `usergroups:read`, `usergroups:write`, `users:read`, `users:read.email`

### Configuration

1. Add repository secrets:

| Secret | Description |
|--------|-------------|
| `GOOGLE_SA_KEY_BASE64` | Base64-encoded GCP service account JSON key |
| `GH_TEAM_ADMIN_TOKEN` | GitHub PAT with org team admin access |
| `SLACK_BOT_TOKEN` | Slack bot OAuth token |
| `SLACK_ALERTS_WEBHOOK` | Slack webhook URL for failure notifications |

2. Add repository variables:

| Variable | Description | Example |
|----------|-------------|---------|
| `GOOGLE_GROUP_EMAIL` | Email of the Google Group to sync from | `engineering@acme.com` |
| `GOOGLE_ADMIN_EMAIL` | Admin email for impersonation (used with service account) | `admin@acme.com` |
| `GITHUB_ORG` | GitHub organization slug | `my-org` |
| `GITHUB_TEAM_SLUG` | Target team slug within the organization | `engineers` |
| `SLACK_USERGROUP_HANDLE` | Slack user group handle (without `@` prefix) | `engineering` |
| `IDENTITY_MAP` | JSON mapping Google emails to platform IDs | See below |

### Using in Your Workflow

To use Group Sync Action in a GitHub Actions workflow:

```yaml
name: Group Sync

on:
  schedule:
    - cron: '15 * * * *'  # Run hourly at :15
  workflow_dispatch:
    inputs:
      dry_run:
        type: boolean
        default: false

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: group-management@v1  # Replace with actual action path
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
```

## Identity Mapping

Google email addresses must be mapped to your GitHub usernames and/or Slack email addresses. If a Google email matches exactly to a GitHub username or Slack user email, no mapping is needed. For mismatches, use the `identity_map` variable.

### Identity Map Format

The `identity_map` is a JSON object. Keys are Google email addresses, values are objects with optional `github` and `slack_email` fields:

```json
{
  "alice@acme.com": { "github": "alice-gh" },
  "bob@acme.com": { "slack_email": "bob@personal.com" },
  "carol@acme.com": { "github": "carol-dev", "slack_email": "c@other.com" }
}
```

### Large Groups and the GitHub Search API

For groups with 50 or more members, the GitHub Search API rate limit (30 requests/minute) becomes a bottleneck. Without an identity map, resolving 50 users takes approximately 2 minutes.

To eliminate API-based resolution entirely, provide a complete identity map for all users. This dramatically speeds up sync times for large organizations.

## Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `google_group_email` | Email address of the Google Group to sync from | Yes | — |
| `google_service_account_key` | Base64-encoded GCP service account JSON with domain-wide delegation | Yes | — |
| `google_admin_email` | Admin email to impersonate for Google Admin SDK access | Yes | — |
| `github_org` | GitHub organization slug | No | — |
| `github_team_slug` | GitHub team slug within the organization | No | — |
| `github_token` | GitHub token with org:members read/write scope | No | — |
| `slack_token` | Slack bot token with usergroups:read/write and users:read.email scopes | No | — |
| `slack_usergroup_handle` | Slack user group handle (without @ prefix) | No | — |
| `identity_map` | JSON object mapping Google emails to platform identifiers | No | `{}` |
| `dry_run` | If true, log planned changes without applying them | No | `false` |
| `sync_github` | Set to `"false"` to disable GitHub sync entirely | No | `true` |
| `sync_slack` | Set to `"false"` to disable Slack sync entirely | No | `true` |
| `removal_threshold_percent` | Abort sync if removal percentage exceeds this value (set to 100 to disable) | No | `50` |

## Outputs

| Output | Description |
|--------|-------------|
| `sync_summary` | JSON-encoded SyncSummary object containing sync results |

### Sync Summary Structure

The `sync_summary` output is a JSON object with this structure:

```json
{
  "timestamp": "2026-03-17T12:15:00Z",
  "dryRun": false,
  "googleGroup": "engineering@acme.com",
  "providers": {
    "github": {
      "enabled": true,
      "added": ["alice", "bob"],
      "removed": ["eve"],
      "skipped": [],
      "failed": [],
      "timestamp": "2026-03-17T12:15:05Z"
    },
    "slack": {
      "enabled": true,
      "added": ["U1234567890", "U0987654321"],
      "removed": [],
      "skipped": ["alice@acme.com"],
      "failed": [],
      "timestamp": "2026-03-17T12:15:08Z"
    }
  }
}
```

## Safety Mechanisms

Group Sync Action includes multiple safety mechanisms to prevent destructive bulk changes:

| Mechanism | Trigger | Effect |
|-----------|---------|--------|
| Zero-member guard (S1) | Google Group returns 0 active members | Abort entire sync |
| Threshold guard (S2) | Removal % exceeds threshold (default 50%) and > 5 members | Abort sync for that provider, log error |
| Dry run mode (S3) | `dry_run: "true"` | Log all changes without applying them |
| Concurrency lock (S4) | Multiple sync jobs queued | Only one job runs at a time |
| Per-user error isolation (S5) | Single member add/remove fails | Error captured, other members continue |
| Slack minimum member guard (S6) | Final member set would be empty | Abort Slack removal, keep at least one member |
| Provider independence (S7) | One provider fails | Other providers still run |
| Audit trail (S8) | Every sync run | Full JSON log emitted |
| Failure alerting (S9) | Workflow job fails | Slack notification posted to alerts webhook |
| Token masking (S10) | GitHub Actions runtime | Secrets never appear in logs |

## Selective Syncing

By default, Group Sync Action syncs to both GitHub and Slack. To disable one or both providers:

```yaml
- uses: group-management@v1
  with:
    # ... other inputs ...
    sync_github: 'false'   # Skip GitHub sync
    sync_slack: 'true'     # Still sync Slack
```

This is useful when testing, scaling rollout, or temporarily pausing sync to one platform.

## Dry Run Mode

Test changes before applying them using dry run mode:

```yaml
- uses: group-management@v1
  with:
    # ... other inputs ...
    dry_run: 'true'
```

In dry run mode, the action logs all planned changes to the job summary and GitHub Actions annotations but does not apply any changes. This is safe to run against production credentials.

## Development

### Prerequisites

- Node.js 20+
- npm

### Setup

```bash
npm install
```

### Testing

Run tests with coverage:

```bash
npm test
```

Type-check the codebase:

```bash
npm run typecheck
```

### Building

Bundle the action for distribution:

```bash
npm run build
```

This creates `dist/index.js`, a single bundled file that contains all dependencies.

## Integration Testing

Unit tests use mocks for all API calls. To test against real APIs:

1. Create a test Google Group with known members
2. Configure secrets and variables for a test organization or Slack workspace
3. Run the workflow using `workflow_dispatch` with `dry_run: true`
4. Verify the job summary shows the correct delta (members to add/remove)
5. Run again with `dry_run: false` and confirm changes are applied correctly

## Troubleshooting

### Sync is not running

Check that:
- The workflow file exists at `.github/workflows/group-sync.yml` or your configured path
- All required secrets and variables are set in the repository
- The cron schedule is correct (check Actions tab to see last run time)

### Identity resolution is slow

If you see a message about GitHub Search API rate limiting, provide a complete `identity_map` for all users. This eliminates API-based resolution and speeds up syncs.

### Threshold guard triggered

The action logged an error about removal percentage exceeding the threshold. This means the number of members to be removed from a platform exceeded the configured percentage of current members. To investigate:

1. Check the job summary for the exact percentage and threshold
2. Verify Google Group membership is correct in Google Workspace
3. If the change is intentional, increase `removal_threshold_percent` in the action inputs or set it to `100` to disable the guard

### Some members not synced

Check the job summary for "skipped" or "failed" members:

- **Skipped**: Member was not applied due to dry run mode, safety guard, or identity resolution failure. Check identity map.
- **Failed**: Member was processed but the API call failed. Check that credentials have correct permissions.

## License

This project is licensed under the [MIT License](LICENSE).
