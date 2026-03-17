// §5.3 — Structured Audit Logging

import * as core from "@actions/core";
import { AuditEntry, ProviderName, AuditAction } from "./types";

type LogContext = {
  provider?: ProviderName;
  action?: AuditAction;
  identity?: string;
  metadata?: Record<string, unknown>;
};

export class AuditLogger {
  private entries: AuditEntry[] = [];

  info(message: string, ctx?: LogContext): void {
    this.log("info", message, ctx);
  }

  warn(message: string, ctx?: LogContext): void {
    this.log("warn", message, ctx);
  }

  error(message: string, ctx?: LogContext): void {
    this.log("error", message, ctx);
  }

  debug(message: string, ctx?: LogContext): void {
    this.log("debug", message, ctx);
  }

  getEntries(): AuditEntry[] {
    return [...this.entries];
  }

  emitSummary(): void {
    core.startGroup("Audit Log (JSON)");
    core.info(JSON.stringify(this.entries, null, 2));
    core.endGroup();
  }

  private log(
    level: AuditEntry["level"],
    message: string,
    ctx?: LogContext
  ): void {
    const formatted = this.format(level, message, ctx);

    const entry: AuditEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...(ctx?.provider !== undefined ? { provider: ctx.provider } : {}),
      ...(ctx?.action !== undefined ? { action: ctx.action } : {}),
      ...(ctx?.identity !== undefined ? { identity: ctx.identity } : {}),
      ...(ctx?.metadata !== undefined ? { metadata: ctx.metadata } : {}),
    };

    this.entries.push(entry);

    switch (level) {
      case "info":
        core.info(formatted);
        break;
      case "warn":
        core.warning(formatted);
        break;
      case "error":
        core.error(formatted);
        break;
      case "debug":
        core.debug(formatted);
        break;
    }
  }

  private format(
    _level: AuditEntry["level"],
    message: string,
    ctx?: LogContext
  ): string {
    let prefix = "";
    if (ctx?.provider) {
      prefix += `[${ctx.provider}] `;
    }
    if (ctx?.action) {
      prefix += `(${ctx.action}) `;
    }
    if (ctx?.identity) {
      prefix += `<${ctx.identity}> `;
    }
    return `${prefix}${message}`;
  }
}
