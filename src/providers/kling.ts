import type { Json } from "../domain/types";
import { t } from "../i18n";
import { request } from "../models/shared";
import { resultMediaType } from "./media";
import { responseMetadata, type RemoteImage } from "./results";
import { array, object, string } from "./transport";

export const comfyKlingRequest = (url: string, body: Json) => ({
  ...request("comfy", url, body),
  authHeader: "X-API-Key",
  authPrefix: "",
});

export function klingTaskResult(raw: Json) {
  const response = object(raw);
  if (response.error_type) throw new Error(String(response.error_type));
  if (response.status === "IN_QUEUE" || response.status === "IN_PROGRESS") return { done: false, images: [] };
  if (response.code !== 0) throw new Error(string(response.message) || t("invalidProviderResponse"));

  const task = object(array(response.data)[0]);
  if (task.status === "submitted" || task.status === "processing") return { done: false, images: [] };
  if (task.status === "failed") throw new Error(string(task.message) || t("failed"));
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
