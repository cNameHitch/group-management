// §5.8.1 — Action Entry Point

import * as core from "@actions/core";
import { loadConfig } from "./config";
import { AuditLogger } from "./logger";
import { runSync } from "./sync";
import { formatSummary } from "./summary";

async function run(): Promise<void> {
  const logger = new AuditLogger();
  try {
    const config = loadConfig();
    const summary = await runSync(config, logger);
    core.setOutput("sync_summary", JSON.stringify(summary));
    await core.summary.addRaw(formatSummary(summary)).write();
    logger.emitSummary();
    const hasFailures = summary.results.some((r) => r.failed.length > 0);
    if (hasFailures && !config.dryRun) {
      core.warning(
        "One or more sync operations failed. Check the audit log."
      );
    }
  } catch (err) {
    logger.emitSummary();
    core.setFailed(err instanceof Error ? err.message : String(err));
  }
}

run();
