import { adv, aspect, fluxRatios, format, resolution, toggle } from "../../fields";
import { request, validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { falBoundingBoxes, safety } from "../shared";
import { defaults, modeField, model, regionErrors, versionField } from "./shared";

const fields = [
  aspect(fluxRatios.filter((ratio) => ratio !== "9:21")),
  resolution(["1k", "2k", "4k"]),
  modeField(),
  toggle("enable_prompt_expansion", ["Expand prompt", "扩展提示词", "プロンプト拡張"]),
  safety(4),
  format("output_format", ["jpeg", "png"]),
  adv(toggle("sync_mode", ["Inline result", "内嵌结果", "インライン結果"])),
  versionField(),
];

export const combination: ModelCombination = {
  ...defaults,
  id: `${model}:fal`,
  provider: "fal",
  protocol: "fal",
  regions: "fal",
  fields,
  inputPolicy: { minEdge: 256, maxPixels: 4_000_000 },
  documentationPath: "doc/model/FLUX/flux-3-1-image/fal.md",
  validate: (draft) => [...validateFields(fields, draft), ...regionErrors(draft, 500)],
  compile: (context) => {
    const { mode, ...p } = values(fields, context.draft);
    const variant = mode === "fast" ? "/fast" : "";
    const action = context.images.length ? "edit-image" : "text-to-image";
    const boxes = falBoundingBoxes(context);
    return request("fal", `https://queue.fal.run/blackforestlabs/flux-3.1${variant}/${action}`, {
      ...p,
      prompt: context.prompt,
      ...(context.images.length ? { image_urls: context.images } : {}),
      ...(boxes.length ? { bounding_boxes: boxes } : {}),
    });
  },
};
