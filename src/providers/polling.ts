import type { Json, PollingWindow } from "../domain/types";
import type { CompiledRequest } from "../models/types";
import { HttpError, NetworkError, retryAfterTime, send } from "./transport";

export const POLL_INTERVAL_MS = 2_000;
const POLL_WINDOW_MS = 20 * 60_000;
const QUERY_TIMEOUT_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;

export class PollingTimeoutError extends Error {}

export type StatusQuery = (request: CompiledRequest) => Promise<Json>;

export function queryStatus(request: CompiledRequest, timeoutMs = QUERY_TIMEOUT_MS, staged?: string[]): Promise<Json> {
  return send({ ...request, timeoutMs }, staged);
}

export function newPollingWindow(previous?: PollingWindow): PollingWindow {
  return { deadlineAt: Date.now() + POLL_WINDOW_MS, retryAfterAt: previous?.retryAfterAt };
}

function isTransient(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  if (!(error instanceof HttpError)) return false;
  const { status } = error;
  return status === 408 || status === 429 || (status >= 500 && status < 600 && status !== 501 && status !== 505);
}

export async function pollUntilComplete(
  window: PollingWindow,
  check: (query: StatusQuery) => Promise<boolean>,
  saveRetryAfter: (time: number) => Promise<void>,
  staged?: string[],
): Promise<void> {
  const remaining = () => {
    const ms = window.deadlineAt - Date.now();
    if (ms <= 0) throw new PollingTimeoutError();
    return ms;
  };
  const query: StatusQuery = (request) => queryStatus(request, Math.min(QUERY_TIMEOUT_MS, remaining()), staged);
  let delay = Math.max(POLL_INTERVAL_MS, (window.retryAfterAt ?? 0) - Date.now());
  let backoff = POLL_INTERVAL_MS;
  for (;;) {
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(delay, remaining())));
    remaining();
    try {
      if (await check(query)) return;
      delay = POLL_INTERVAL_MS;
      backoff = POLL_INTERVAL_MS;
    } catch (error) {
      if (!isTransient(error)) throw error;
      const retryAt = error instanceof HttpError ? retryAfterTime(error.retryAfter, Date.now()) : undefined;
      if (retryAt !== undefined && retryAt > Date.now()) await saveRetryAfter(retryAt);
      delay = Math.max(backoff, (retryAt ?? 0) - Date.now());
      backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
    }
  }
}
