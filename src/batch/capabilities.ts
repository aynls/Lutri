import type { GenerationDraft, Parameters } from "../domain/types";
import { combinations, combinationById } from "../models";
import type { CompileContext, ModelCombination } from "../models/types";
import { initialDraft, validateFields, values } from "../models/shared";
import { draftIssues } from "../models/validateDraft";
import { activeImageTask, missingRequiredPrompt, selectImageTask } from "../models/creation";
import { inlineData } from "../models/requests";
import { submittedPrompt } from "../providers/submittedPrompt";
import { b } from "./messages";

export const batchCombinations = combinations.filter((entry) => entry.batch);
export const batchRequestLimit = 50_000;

/** Keep unavailable fields visible when populated so the user can explicitly clear them. */
export function batchForm(combination: ModelCombination): ModelCombination {
  const unsupported = new Set(combination.batch?.unsupportedFields);
  return {
    ...combination,
    fields: combination.fields.map((field) =>
      unsupported.has(field.key)
        ? { ...field, visible: (draft: GenerationDraft) => !!draft.parameters[field.key] }
        : field,
    ),
  };
}

export function validateBatchDraft(draft: GenerationDraft, requirePrompt = true, targets?: Map<string, string>) {
  return [...new Set(batchDraftIssues(draft, requirePrompt, targets).map((issue) => issue.message))];
}

export function batchDraftIssues(draft: GenerationDraft, requirePrompt = true, targets?: Map<string, string>) {
  const combination = combinationById(draft.combinationId);
  const errors = draftIssues(draft, batchRequestLimit, targets);
  if (!combination.batch)
    errors.push({ code: "MODEL_MODE_UNSUPPORTED", path: "combinationId", message: b("unsupported") });
  if (requirePrompt && missingRequiredPrompt(draft, combination))
    errors.push({ code: "PROMPT_REQUIRED", path: "prompt", message: b("promptRequired") });
  for (const key of combination.batch?.unsupportedFields ?? []) {
    if (
      draft.parameters[key] !== undefined &&
      draft.parameters[key] !== null &&
      draft.parameters[key] !== "" &&
      draft.parameters[key] !== false
    )
      errors.push({
        code: "PARAMETER_UNAVAILABLE",
        path: `parameters.${key}`,
        message: `${b("unavailableField")}: ${key}`,
      });
  }
  return errors;
}

/** Copy fields when their schemas agree; keep combination conflicts visible for correction. */
export function transferDraft(current: GenerationDraft, next: ModelCombination, remembered?: GenerationDraft) {
  const previous = combinationById(current.combinationId);
  let base = remembered ?? initialDraft(next);
  if (next.imageTasks) {
    // A remembered batch operation must not survive a different selection in the current draft.
    const selected = activeImageTask(current, previous);
    const operation = selected?.operation ?? selected?.field;
    base = selectImageTask(
      base,
      next,
      next.imageTasks.find((task) => (task.operation ?? task.field) === operation),
    );
  }
  const parameters: Parameters = { ...base.parameters };
  for (const field of next.fields) {
    const source = previous.fields.find((entry) => entry.key === field.key && entry.kind === field.kind);
    if (!source || !(field.key in current.parameters)) continue;
    const candidate = { ...base, parameters: { ...parameters, [field.key]: current.parameters[field.key] } };
    if (!validateFields([field], candidate).length) parameters[field.key] = current.parameters[field.key];
  }
  const draft: GenerationDraft = {
    ...base,
    combinationId: next.id,
    prompt: current.prompt,
    references: current.references,
    parameters,
    requestCount: current.requestCount,
    inputPreparation: current.inputPreparation,
    creationMode: next.creationControl ? (current.creationMode ?? base.creationMode) : undefined,
    editTargetId: next.creationControl ? current.editTargetId : undefined,
    mask: current.mask,
    layerOutputDirectory: parameters.layer_decomposition ? current.layerOutputDirectory : undefined,
    regions: current.regions,
  };
  return draft;
}

export function compileBatchRequest(combination: ModelCombination, context: CompileContext) {
  if (combination.batch?.protocol === "openai") {
    const request = combination.compile(context);
    return { endpoint: new URL(request.url).pathname, body: request.body!, prompt: submittedPrompt(request) };
  }
  if (combination.batch?.protocol !== "google") throw new Error(b("unsupported"));
  context = combination.batch.prepare?.(context) ?? context;
  const p = values(combination.fields, context.draft);
  const images = context.images.map((image, index) => ({
    inlineData: inlineData(image),
    ...(index === 0 && context.mask ? { imageMetadata: { referenceType: "BASE_IMAGE" } } : {}),
  }));
  if (context.mask) images.push({ inlineData: inlineData(context.mask), imageMetadata: { referenceType: "MASK" } });
  return {
    endpoint: `models/${combination.model}:batchGenerateContent`,
    prompt: context.prompt,
    body: {
      contents: [
        {
          role: "user",
          parts: p.upscale ? images : [{ text: context.prompt }, ...images],
        },
      ],
      generationConfig: {
        responseModalities: p.upscale ? ["IMAGE"] : ["TEXT", "IMAGE"],
        imageConfig: {
          ...(p.svg_layering ? { task: "SVG_LAYERING" } : {}),
          ...(p.upscale ? { task: "UPSCALE" } : {}),
          ...(p.aspect_ratio ? { aspectRatio: p.aspect_ratio } : {}),
          ...(p.resolution ? { imageSize: p.resolution } : {}),
          ...(p.background ? { background: String(p.background).toUpperCase() } : {}),
        },
        ...(p.thinking_level ? { thinkingConfig: { thinkingLevel: String(p.thinking_level).toUpperCase() } } : {}),
      },
      ...(p.enable_image_search
        ? {
            tools: [
              { googleSearch: { searchTypes: { imageSearch: {}, ...(p.enable_web_search ? { webSearch: {} } : {}) } } },
            ],
          }
        : p.enable_web_search
          ? { tools: [{ googleSearch: {} }] }
          : {}),
    },
  };
}
