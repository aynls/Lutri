import { localize, t } from "../../../i18n";
import { resolution } from "../../fields";
import { dimensionErrors, request, validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import {
  defaults,
  maskSupport,
  matchFirstImageLabel,
  maxOutputPixels,
  model,
  nativeFrame,
  nativeInput,
  nativeResolutions,
  nativeSettings,
  regionErrors,
} from "./shared";

const preset = resolution(["auto", "match_first_image", ...nativeResolutions]);
const fields = [
  ...nativeFrame(),
  { ...preset, optionLabels: { ...preset.optionLabels, match_first_image: matchFirstImageLabel } },
  ...nativeSettings(),
];

export const combination: ModelCombination = {
  ...defaults,
  ...maskSupport,
  id: `${model}:bfl`,
  provider: "bfl",
  protocol: "bfl",
  regions: "bfl",
  fields,
  inputPolicy: { maxBytes: 20_000_000 },
  documentationPath: "doc/model/FLUX/flux-3-1-image/BFL.md",
  validate: (draft) => {
    const p = values(fields, draft);
    const errors = [...validateFields(fields, draft), ...regionErrors(draft)];
    errors.push(...dimensionErrors(p, 250_000, maxOutputPixels, 8));
    if (
      !p.width &&
      !p.height &&
      !draft.references.length &&
      (p.aspect_ratio === "match_first_image" || p.resolution === "match_first_image")
    )
      errors.push(`${localize(matchFirstImageLabel)}: ${t("references")} ≥ 1`);
    return errors;
  },
  compile: (context) => {
    const p = values(fields, context.draft);
    if (p.width && p.height) {
      delete p.resolution;
      delete p.aspect_ratio;
    }
    return request("bfl", "https://api.bfl.ai/v1/flux-3.1-image", { ...p, ...nativeInput(context) });
  },
};
