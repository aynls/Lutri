import { c } from "../../create/messages";
import { comfyKlingRequest } from "../../providers/kling";
import { klingImageApi, klingImageBody } from "./imageApi";
import { isPage, klingImage } from "./shared";

const bodyLimit = 100 * 1024 * 1024;

export const klingImage40Comfy = klingImage({
  ...klingImageApi,
  provider: "comfy",
  protocol: "kling",
  documentationPath: "doc/model/Kling/Kling-Image-4.0-Comfy.md",
  compile(context, parameters) {
    const model = isPage(context.draft) ? "kling-long-image-4.0" : "kling-image-4.0";
    const body = klingImageBody(context, parameters);
    if (new TextEncoder().encode(JSON.stringify(body)).byteLength > bodyLimit)
      throw new Error(`${c("inputLimit")}: 100 MiB`);
    return {
      ...comfyKlingRequest(`https://api.comfy.org/v2/models/kling/${model}/requests`, body),
      headers: { "Idempotency-Key": context.taskId },
    };
  },
});
