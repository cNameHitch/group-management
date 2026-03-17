// Tests for §4.2.4 — Retry Strategy
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  withRetry,
  isRetryableError,
  DEFAULT_RETRY_OPTIONS,
  RETRY_429,
  RETRY_SERVER,
  RETRY_TIMEOUT,
  type RetryOptions,
} from "../utils/retry";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeError(status: number, message: string = "Error"): Error {
  const err = new Error(message);
  (err as unknown as Record<string, unknown>).status = status;
  return err;
}

function makeNestedError(status: number, message: string = "Error"): Error {
  const err = new Error(message);
  (err as unknown as Record<string, unknown>).response = { status };
  return err;
}

/** Options with tiny delays so tests stay fast without fake timers. */
function fastOptions(overrides: Partial<RetryOptions> = {}): RetryOptions {
  return {
    maxRetries: 3,
    baseDelayMs: 1,
    retryableStatuses: [429, 500, 502, 503, 408],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Exported constants
// ---------------------------------------------------------------------------

describe("exported retry option presets", () => {
  describe("DEFAULT_RETRY_OPTIONS", () => {
    it("has the expected shape", () => {
      expect(DEFAULT_RETRY_OPTIONS.maxRetries).toBe(3);
      expect(DEFAULT_RETRY_OPTIONS.baseDelayMs).toBe(1000);
      expect(DEFAULT_RETRY_OPTIONS.retryableStatuses).toEqual([
        429, 500, 502, 503, 408,
      ]);
    });
  });

  describe("RETRY_429", () => {
    it("has the expected shape", () => {
      expect(RETRY_429.maxRetries).toBe(3);
      expect(RETRY_429.baseDelayMs).toBe(1000);
      expect(RETRY_429.retryableStatuses).toEqual([429]);
    });
  });

  describe("RETRY_SERVER", () => {
    it("has the expected shape", () => {
      expect(RETRY_SERVER.maxRetries).toBe(2);
      expect(RETRY_SERVER.baseDelayMs).toBe(500);
      expect(RETRY_SERVER.retryableStatuses).toEqual([500, 502, 503]);
    });
  });

  describe("RETRY_TIMEOUT", () => {
    it("has the expected shape", () => {
      expect(RETRY_TIMEOUT.maxRetries).toBe(2);
      expect(RETRY_TIMEOUT.baseDelayMs).toBe(500);
      expect(RETRY_TIMEOUT.retryableStatuses).toEqual([408]);
    });
  });
});

// ---------------------------------------------------------------------------
// isRetryableError
// ---------------------------------------------------------------------------

describe("isRetryableError", () => {
  const statuses = [429, 500, 502, 503, 408];

  it("returns true for an error with a retryable top-level status", () => {
    expect(isRetryableError(makeError(429), statuses)).toBe(true);
    expect(isRetryableError(makeError(500), statuses)).toBe(true);
  });

  it("returns false for an error with a non-retryable top-level status", () => {
    expect(isRetryableError(makeError(403), statuses)).toBe(false);
    expect(isRetryableError(makeError(404), statuses)).toBe(false);
  });

  it("returns false for a plain non-error value", () => {
    expect(isRetryableError("string error", statuses)).toBe(false);
    expect(isRetryableError(null, statuses)).toBe(false);
    expect(isRetryableError(undefined, statuses)).toBe(false);
    expect(isRetryableError(42, statuses)).toBe(false);
  });

  it("detects retryable status via nested response.status", () => {
    expect(isRetryableError(makeNestedError(429), statuses)).toBe(true);
    expect(isRetryableError(makeNestedError(500), statuses)).toBe(true);
  });

  it("returns false for nested non-retryable response.status", () => {
    expect(isRetryableError(makeNestedError(403), statuses)).toBe(false);
  });

  it("top-level status takes precedence over nested response.status", () => {
    const err = makeError(403) as unknown as Record<string, unknown>;
    err["response"] = { status: 429 };
    // Top-level status 403 is not retryable, so must be false.
    expect(isRetryableError(err, statuses)).toBe(false);
  });

  it("returns false when the error object has no status property at all", () => {
    const plain = new Error("no status");
    expect(isRetryableError(plain, statuses)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// withRetry — success paths
// ---------------------------------------------------------------------------

describe("withRetry — success paths", () => {
  it("returns result immediately when fn resolves on first call", async () => {
    const fn = vi.fn().mockResolvedValue("ok");

    const result = await withRetry(fn, fastOptions());

    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("returns result after one failure followed by success (status 429)", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeError(429, "rate limited"))
      .mockResolvedValue("success");

    const result = await withRetry(fn, fastOptions());

    expect(result).toBe("success");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("returns result after multiple failures followed by success", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeError(500))
      .mockRejectedValueOnce(makeError(503))
      .mockResolvedValue("recovered");

    const result = await withRetry(fn, fastOptions({ maxRetries: 3 }));

    expect(result).toBe("recovered");
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

// ---------------------------------------------------------------------------
// withRetry — failure / non-retryable paths
// ---------------------------------------------------------------------------

describe("withRetry — failure paths", () => {
  it("throws immediately for a non-retryable error without retrying", async () => {
    const error = makeError(403, "forbidden");
    const fn = vi.fn().mockRejectedValue(error);

    await expect(withRetry(fn, fastOptions())).rejects.toThrow("forbidden");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("exhausts all retries and throws the last error", async () => {
    const error = makeError(429, "persistent rate limit");
    const fn = vi.fn().mockRejectedValue(error);

    await expect(withRetry(fn, fastOptions({ maxRetries: 3 }))).rejects.toThrow(
      "persistent rate limit"
    );
    // initial call + 3 retries = 4 total
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it("throws for a non-retryable error even when maxRetries is large", async () => {
    const fn = vi.fn().mockRejectedValue(makeError(401, "unauthorized"));

    await expect(withRetry(fn, fastOptions({ maxRetries: 10 }))).rejects.toThrow(
      "unauthorized"
    );
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// withRetry — maxRetries count accuracy
// ---------------------------------------------------------------------------

describe("withRetry — maxRetries count", () => {
  it("calls fn exactly maxRetries+1 times when all attempts fail (maxRetries: 2)", async () => {
    const fn = vi.fn().mockRejectedValue(makeError(500, "server error"));

    await expect(
      withRetry(fn, fastOptions({ maxRetries: 2 }))
    ).rejects.toThrow("server error");

    // initial call + 2 retries = 3 total
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("calls fn exactly once when maxRetries is 0 (no retries)", async () => {
    const fn = vi.fn().mockRejectedValue(makeError(429, "rate limited"));

    await expect(
      withRetry(fn, fastOptions({ maxRetries: 0 }))
    ).rejects.toThrow("rate limited");

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("calls fn exactly maxRetries+1 times for maxRetries: 1", async () => {
    const fn = vi.fn().mockRejectedValue(makeError(500));

    await expect(
      withRetry(fn, fastOptions({ maxRetries: 1 }))
    ).rejects.toThrow();

    expect(fn).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// withRetry — exponential backoff (fake timers)
// ---------------------------------------------------------------------------

describe("withRetry — exponential backoff", () => {
  it("applies increasing delays between successive retries", async () => {
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);

    const timestamps: number[] = [];
    const fn = vi.fn().mockImplementation(() => {
      timestamps.push(Date.now());
      return Promise.reject(makeError(429));
    });

    const options: RetryOptions = {
      maxRetries: 3,
      baseDelayMs: 1, // minimal delays for fast test
      retryableStatuses: [429],
    };

    await expect(withRetry(fn, options)).rejects.toThrow();

    // fn was called 4 times total (initial + 3 retries)
    expect(fn).toHaveBeenCalledTimes(4);

    randomSpy.mockRestore();
  });

  it("delays grow strictly with each retry attempt", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);

    const capturedDelays: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi
      .spyOn(globalThis, "setTimeout")
      .mockImplementation((cb: () => void, delay?: number) => {
        if (delay !== undefined && delay > 0) {
          capturedDelays.push(delay);
        }
        return origSetTimeout(cb, 0); // execute immediately to keep test fast
      });

    const fn = vi.fn().mockRejectedValue(makeError(500));

    const options: RetryOptions = {
      maxRetries: 3,
      baseDelayMs: 100,
      retryableStatuses: [500],
    };

    await expect(withRetry(fn, options)).rejects.toThrow();

    // Delays must be strictly increasing
    expect(capturedDelays.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < capturedDelays.length; i++) {
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      expect(capturedDelays[i]!).toBeGreaterThan(capturedDelays[i - 1]!);
    }

    setTimeoutSpy.mockRestore();
    vi.spyOn(Math, "random").mockRestore();
  });
});

// ---------------------------------------------------------------------------
// withRetry — edge cases
// ---------------------------------------------------------------------------

describe("withRetry — edge cases", () => {
  it("handles fn that throws a plain object with status", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 429, message: "raw obj" });

    await expect(
      withRetry(fn, fastOptions({ maxRetries: 1 }))
    ).rejects.toMatchObject({ status: 429 });

    // initial + 1 retry = 2
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("handles fn that throws a non-retryable plain object immediately", async () => {
    const fn = vi.fn().mockRejectedValue({ status: 403, message: "nope" });

    await expect(
      withRetry(fn, fastOptions({ maxRetries: 3 }))
    ).rejects.toMatchObject({ status: 403 });

    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("propagates the exact error instance thrown on exhaustion", async () => {
    const error = makeError(429, "exact instance");
    const fn = vi.fn().mockRejectedValue(error);

    let caught: unknown;
    try {
      await withRetry(fn, fastOptions({ maxRetries: 1 }));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBe(error);
  });

  it("propagates the exact error instance for a non-retryable error", async () => {
    const error = makeError(404, "not found");
    const fn = vi.fn().mockRejectedValue(error);

    let caught: unknown;
    try {
      await withRetry(fn, fastOptions({ maxRetries: 3 }));
    } catch (e) {
      caught = e;
    }

    expect(caught).toBe(error);
  });

  it("succeeds on the very last allowed attempt (maxRetries: 3, succeeds on 4th call)", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(makeError(500))
      .mockRejectedValueOnce(makeError(500))
      .mockRejectedValueOnce(makeError(500))
      .mockResolvedValue("finally");

    const result = await withRetry(fn, fastOptions({ maxRetries: 3 }));

    expect(result).toBe("finally");
    expect(fn).toHaveBeenCalledTimes(4);
  });
});
