import { adv, aspect, count, format, seed, select, toggle } from "../../fields";
import { fal } from "../../requests";
import { request, values } from "../../shared";
import type { CompileContext, ModelCombination } from "../../types";
import type { Parameters } from "../../../domain/types";
import {
  background,
  base,
  maskSupport,
  model,
  ratios,
  search,
  size,
  system,
  thinking,
  validatePng,
  targets,
} from "./shared";
import { mapKind } from "./perception";
import { upscaleInputs } from "./upscale";

const fields = [
  aspect(["auto", ...ratios]),
  size,
  background,
  thinking,
  ...search,
  seed(),
  count("num_images", 4),
  format(),
  select("safety_tolerance", ["Safety tolerance", "审核容忍度", "安全許容度"], ["1", "2", "3", "4", "5", "6"]),
  system,
  adv(toggle("limit_generations", ["Limit generations", "限制生成数量", "生成数を制限"])),
  adv(toggle("sync_mode", ["Inline result", "内嵌结果", "インライン結果"])),
];

export function compileFalTask(context: CompileContext, params: Parameters, controls: Parameters) {
  const { prompt, images } = context;
  const submit = (path: string, body: Parameters) =>
    request("fal", "https://queue.fal.run/google/nano-banana-3/" + path, { ...params, ...body });
  const task = mapKind(controls);
  if (task)
    return submit("dense-perception", {
      task,
      image_url: images[0],
      ...(task === "instance_segmentation" ? { target: prompt.trim() } : { prompt }),
    });
  if (controls.upscale)
    return submit("upsample", { resolution: upscaleInputs(combination, context), image_urls: images });
  if (controls.svg_layering)
    return submit("svg-layering", { prompt, ...(images.length ? { image_urls: images } : {}) });
  if (controls.layer_decomposition)
    return submit("layer-decomposition", {
      image_url: images[0],
      ...(controls.layer_list ? { layers: targets(prompt) } : { prompt, num_layers: controls.num_layers }),
    });
  const objects = targets(prompt);
  return submit("segment", {
    image_url: images[0],
    ...(objects.length ? { objects } : {}),
    placement: controls.placement,
    ...(controls.marked_image ? { marked_image_url: images[1] } : {}),
  });
}

export const combination: ModelCombination = {
  ...base,
  ...maskSupport,
  id: model + ":fal",
  provider: "fal",
  protocol: "fal",
  fields,
  creationControl: "prompt",
  promptLimit: { min: 3, max: 50000 },
  validate(draft) {
    const errors = validatePng(fields, draft);
    if (draft.prompt.length < 3 && (!draft.references.length || draft.creationMode === "auto"))
      errors.push("prompt: 3–50000");
    return errors;
  },
  compile(context) {
    return fal("google/nano-banana-3" + (context.images.length ? "/edit" : ""), values(fields, context.draft), context);
  },
};
