import { klingOfficialRecovery } from "../../providers/kling";
import { klingEndpoints, request } from "../shared";
import { klingImageApi, klingImageBody } from "./imageApi";
import { isPage, klingImage } from "./shared";

export const klingImage40Official = klingImage({
  ...klingImageApi,
  provider: "kling",
  protocol: "kling",
  documentationPath: "doc/model/Kling/Kling-Image-4.0-Official.md",
  initialRecovery: (id, submitUrl) => klingOfficialRecovery(submitUrl, id, "external_task_ids"),
  compile(context, parameters) {
    const endpoint =
      context.configuration.endpoint === klingEndpoints.mainland ? klingEndpoints.mainland : klingEndpoints.global;
    const path = isPage(context.draft) ? "long-image-generation" : "image-generation";
    return request("kling", `${endpoint}/${path}/kling-4.0`, {
      ...klingImageBody(context, parameters),
      options: { external_task_id: context.taskId },
    });
  },
});
