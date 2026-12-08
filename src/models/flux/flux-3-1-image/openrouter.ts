import { aspect, fluxRatios, format, resolution } from "../../fields";
import { openRouter, take } from "../../requests";
import { validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { safety } from "../shared";
import {
  defaults,
  groundingField,
  maskSupport,
  modeField,
  model,
  nativeBoxes,
  regionErrors,
  standardResolutions,
  versionField,
} from "./shared";

const fields = [
  aspect(fluxRatios),
  resolution(standardResolutions),
  modeField("quality", "low", "high"),
  format("output_format", ["jpeg", "png"]),
  groundingField(),
  safety(7),
  versionField(),
];

export const combination: ModelCombination = {
  ...defaults,
  ...maskSupport,
  id: `${model}:openrouter`,
  provider: "openrouter",
  protocol: "images",
  regions: "bfl",
  fields,
  inputPolicy: { minEdge: 256, maxPixels: 16_777_216 },
  documentationPath: "doc/model/FLUX/flux-3-1-image/OpenRouter.md",
  validate: (draft) => [...validateFields(fields, draft), ...regionErrors(draft)],
  compile: (context) => {
    const p = values(fields, context.draft);
    const options = take(p, { grounding: "grounding", safety_tolerance: "safety_tolerance", version: "version" });
    const boxes = nativeBoxes(context);
    if (boxes.length) options.bounding_boxes = boxes;
    if (context.mask) options.mask = context.mask;
    if (Object.keys(options).length) p.provider = { options: { "black-forest-labs": options } };
    return openRouter("black-forest-labs/flux-3-1-image", p, context);
  },
};
