import { adv, aspect, count, format, seed, select, toggle } from "../../fields";
import { fal } from "../../requests";
import { values } from "../../shared";
import type { ModelCombination } from "../../types";
import { background, base, maskSupport, model, ratios, search, size, system, thinking, validatePng } from "./shared";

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
