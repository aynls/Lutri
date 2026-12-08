import type { Json, Parameters, Recovery } from "../domain/types";
import { t } from "../i18n";
import { request } from "../models/shared";
import { resultMediaType } from "./media";
import { responseMetadata, type RemoteImage } from "./results";
import { array, object, ProviderTaskFailed, string } from "./transport";

export const comfyKlingRequest = (url: string, body: Json) => ({
  ...request("comfy", url, body),
  authHeader: "X-API-Key",
  authPrefix: "",
});

export class KlingSubmissionRejected extends Error {}

export function klingOfficialRecovery(submitUrl: string, id: string, key: "task_ids" | "external_task_ids"): Recovery {
  const url = new URL("/tasks", submitUrl);
  url.searchParams.set(key, id);
  return { remoteId: id, statusUrl: url.href };
}

function responseError(response: Parameters): string {
  if (response.code === 0) return t("invalidProviderResponse");
  const message = string(response.message) || t("invalidProviderResponse");
  return typeof response.code === "number" ? `${response.code}: ${message}` : message;
}

export function klingOfficialSubmission(raw: Json, submitUrl: string): Recovery {
  const response = object(raw);
  const id = string(object(response.data).id);
  if (response.code === 0 && id) return klingOfficialRecovery(submitUrl, id, "task_ids");
  if (typeof response.code === "number" && response.code >= 1000 && response.code < 5000)
    throw new KlingSubmissionRejected(responseError(response));
  throw new Error(responseError(response));
}

export function klingTaskResult(raw: Json, officialTaskId?: string) {
  const response = object(raw);
  if (response.error_type) throw new Error(String(response.error_type));
  if (response.status === "IN_QUEUE" || response.status === "IN_PROGRESS") return { done: false, images: [] };
  if (response.code !== 0) throw new Error(responseError(response));

  const tasks = array(response.data).map(object);
  const task = officialTaskId
    ? tasks.find((entry) => entry.id === officialTaskId || entry.external_id === officialTaskId)
    : tasks[0];
  if (!task) throw new Error(t("providerTaskNotFound"));
  if (task.status === "submitted" || task.status === "processing") return { done: false, images: [] };
  if (task.status === "failed") throw new ProviderTaskFailed(string(task.message) || t("failed"));
  if (task.status !== "succeeded") throw new Error(t("invalidProviderResponse"));

  const images = array(task.outputs).flatMap((entry): RemoteImage[] => {
    const output = object(entry);
    const url = string(output.url);
    if (!url || output.type !== "image" || output.status === "deleted") return [];
    const group = string(output.group_id);
    return [
      {
        remoteId: string(output.id),
        url,
        mediaType: resultMediaType(output),
        ...(group ? { metadata: { group_id: group } } : {}),
      },
    ];
  });
  if (!images.length) throw new Error(t("missingProviderImages"));
  return { done: true, images, metadata: responseMetadata(raw) };
}
