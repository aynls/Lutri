import type { Json } from "../domain/types";
import type { CompiledRequest } from "../models/types";
import { native } from "../services/native";
import { streamEvents } from "./events";
import { sanitizeDiagnostic } from "./diagnostics";

export class NetworkError extends Error {}
export class ProviderTaskFailed extends Error {}

export class HttpError extends Error {
  readonly providerStatus?: string;

  constructor(
    public status: number,
    body: string,
    public retryAfter?: string,
  ) {
    super(`${status}: ${sanitizeDiagnostic(body)}`);
    try {
      this.providerStatus = string(object(JSON.parse(body) as Json).status);
    } catch {
      // HTTP error bodies can be plain text or HTML.
    }
  }
}

export function retryAfterTime(header: string | undefined, now: number): number | undefined {
  const value = header?.trim();
  if (!value) return;
  const time = /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value);
  return Number.isFinite(time) ? Math.max(now, time) : undefined;
}

export async function send(request: CompiledRequest, staged?: string[]): Promise<Json> {
  if (object(request.body).stream === true) {
    const images: Json[] = [];
    await streamEvents(request, (event) => {
      const value = object(event);
      if (value.error) {
        images.push(value);
        return;
      }
      const type = string(value.type);
      if (
        type === "image_generation.completed" ||
        type === "image_edit.completed" ||
        type === "image_generation.partial_succeeded"
      ) {
        if (value.b64_json || value.url) images.push(value);
      }
    });
    if (!images.length) throw new Error("Stream ended without a completed image");
    images.sort((a, b) => Number(object(a).image_index ?? 0) - Number(object(b).image_index ?? 0));
    return { data: images };
  }
  const response = await native<{ status: number; body: string; retryAfter?: string; staged?: string[] }>(
    "http_request",
    {
      request: staged ? { ...request, stageImages: true } : request,
    },
  ).catch((error: Json) => {
    const message = string(object(error).networkError);
    if (message) throw new NetworkError(sanitizeDiagnostic(message));
    throw error;
  });
  if (response.status < 200 || response.status >= 300)
    throw new HttpError(response.status, response.body, response.retryAfter);
  if (response.staged) staged?.push(...response.staged);
  return JSON.parse(response.body) as Json;
}

// The native side checks persisted result and layer references before unlinking.
export async function discardUnclaimed(staged?: string[]) {
  if (staged?.length) await native("result_discard", { urls: staged }).catch(() => {});
}

export function object(value: Json | undefined): Record<string, Json> {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
export function array(value: Json | undefined): Json[] {
  return Array.isArray(value) ? value : [];
}
export function string(value: Json | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
