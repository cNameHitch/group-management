// §4.2.4 — Retry Strategy

export interface RetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  retryableStatuses: number[];
}

export const RETRY_429: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1000,
  retryableStatuses: [429],
};

export const RETRY_SERVER: RetryOptions = {
  maxRetries: 2,
  baseDelayMs: 500,
  retryableStatuses: [500, 502, 503],
};

export const RETRY_TIMEOUT: RetryOptions = {
  maxRetries: 2,
  baseDelayMs: 500,
  retryableStatuses: [408],
};

export const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1000,
  retryableStatuses: [429, 500, 502, 503, 408],
};

function getErrorStatus(error: unknown): number | undefined {
  if (typeof error === "object" && error !== null) {
    // Octokit error shape: { status: number, message: string }
    const err = error as Record<string, unknown>;
    if (typeof err["status"] === "number") {
      return err["status"] as number;
    }
    // Nested response status
    if (
      typeof err["response"] === "object" &&
      err["response"] !== null &&
      typeof (err["response"] as Record<string, unknown>)["status"] === "number"
    ) {
      return (err["response"] as Record<string, unknown>)["status"] as number;
    }
  }
  return undefined;
}

export function isRetryableError(
  error: unknown,
  retryableStatuses: number[]
): boolean {
  const status = getErrorStatus(error);
  return status !== undefined && retryableStatuses.includes(status);
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions
): Promise<T> {
  let lastError: unknown;

  for (let attempt = -1; attempt < options.maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < options.maxRetries - 1 && isRetryableError(error, options.retryableStatuses)) {
        const delay =
          options.baseDelayMs * Math.pow(2, attempt + 1) + Math.random() * 100;
        await new Promise((resolve) => setTimeout(resolve, delay));
      } else if (!isRetryableError(error, options.retryableStatuses)) {
        throw error;
      }
    }
  }

  throw lastError;
}
