import { aspect } from "../../fields";
import { openRouter } from "../../requests";
import { validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { background, base, model, ratios, size } from "./shared";

const fields = [aspect(ratios), size, background];
export const combination: ModelCombination = {
  ...base,
  id: model + ":openrouter",
  provider: "openrouter",
  protocol: "images",
  fields,
  validate: (draft) => validateFields(fields, draft),
  compile: (context) => openRouter("google/" + model, values(fields, context.draft), context),
};
