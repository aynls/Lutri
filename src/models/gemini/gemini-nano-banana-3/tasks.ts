import { c } from "../../../create/messages";
import { compilePrompt } from "../../../domain/references";
import type { GenerationDraft } from "../../../domain/types";
import { t } from "../../../i18n";
import { number, toggle } from "../../fields";
import { request, validateFields, values } from "../../shared";
import type { CompileContext, FieldDefinition, ModelCombination } from "../../types";

const separating = (draft: GenerationDraft) => draft.parameters.layer_decomposition === true;
const taskFields = new Set([
  "aspect_ratio",
  "resolution",
  "thinking_level",
  "seed",
  "safety_tolerance",
  "sync_mode",
  "uploadImagesToStorage",
]);

function layerPrompt(count: number, instructions: string) {
  return [
    `Separate this image into exactly ${count} full-canvas PNG layers, returned individually from back to front.`,
    "First return the opaque background with foreground elements removed and the missing areas filled in.",
    "Then return each foreground group on a transparent canvas. Preserve its original position and scale. Do not crop, recenter or include a composite.",
    instructions,
  ]
    .filter(Boolean)
    .join("\n");
}

export function withImageTasks(combination: ModelCombination): ModelCombination {
  if (combination.provider === "openrouter") return combination;
  const controls: FieldDefinition[] = [
    toggle("layer_decomposition", ["Separate layers", "图层拆分", "レイヤー分離"], {
      default: false,
      allowDefault: false,
    }),
    {
      ...number("num_layers", ["Layers", "图层数", "レイヤー数"], 3, 6),
      default: 4,
      allowDefault: false,
      visible: separating,
    },
  ];
  const fields = [
    ...controls,
    ...combination.fields.map((field) =>
      taskFields.has(field.key)
        ? field
        : {
            ...field,
            visible: (draft: GenerationDraft) => !separating(draft) && (!field.visible || field.visible(draft)),
          },
    ),
  ];

  function prepare(context: CompileContext): CompileContext {
    if (!separating(context.draft)) return context;
    const { num_layers, ...parameters } = values(fields, context.draft);
    parameters.thinking_level ??= "high";
    if (combination.provider === "runware") parameters.outputFormat = "PNG";
    else parameters.mime_type = "image/png";
    return {
      ...context,
      prompt: layerPrompt(Number(num_layers), context.prompt),
      draft: { ...context.draft, parameters },
    };
  }

  return {
    ...combination,
    fields,
    groups: combination.groups?.map((group) =>
      group.id === "generation"
        ? { ...group, fields: [...controls.map((field) => field.key), ...group.fields] }
        : group,
    ),
    layerDecomposition: { maxLayers: 5, fullCanvas: true },
    batch: combination.batch ? { ...combination.batch, prepare } : undefined,
    outputCount: (p) => (p.layer_decomposition ? 1 : combination.outputCount(p)),
    validate(draft) {
      if (!separating(draft)) return combination.validate(draft);
      const errors = validateFields(fields, draft);
      if (draft.references.length !== 1) errors.push(c("singleLayerSource"));
      if (draft.mask) errors.push(t("unsupportedMask"));
      if (combination.promptLimit && draft.prompt.length > combination.promptLimit.max)
        errors.push(`${c("promptLimit")}: ≤ ${combination.promptLimit.max}`);
      return errors;
    },
    compile(context) {
      if (!separating(context.draft)) return combination.compile(context);
      if (combination.provider === "fal") {
        const { layer_decomposition, ...params } = values(fields, context.draft);
        return request("fal", "https://queue.fal.run/google/nano-banana-3/layer-decomposition", {
          ...params,
          image_url: context.images[0],
          prompt: compilePrompt(context.draft, context.draft.references),
        });
      }
      return combination.compile(prepare(context));
    },
  };
}
