import type { GenerationDraft, Json } from "../domain/types";
import { compilePrompt } from "../domain/references";
import { c } from "../create/messages";
import type { DraftIssue, ImageTask, ModelCombination } from "./types";

export const creationMode = (draft: GenerationDraft) => draft.creationMode ?? "auto";

export function activeImageTask(draft: GenerationDraft, combination: ModelCombination) {
  return combination.imageTasks?.find(({ field, value }) => draft.parameters[field] === value);
}

export function outputsPerRequest(draft: GenerationDraft, combination: ModelCombination) {
  if (activeImageTask(draft, combination)?.perImage) return Math.max(1, draft.references.length);
  return combination.outputCount(draft.parameters, draft.prompt);
}

export function missingRequiredPrompt(draft: GenerationDraft, combination: ModelCombination) {
  const { parameters } = draft;
  if (draft.prompt.trim() || parameters.structured_prompt) return false;
  const task = activeImageTask(draft, combination);
  if (!task) return !parameters.layer_decomposition;
  if (task.promptRequiredWhen && parameters[task.promptRequiredWhen] === true) return true;
  return !task.prompt && !(task.promptOptionalWhen && parameters[task.promptOptionalWhen] === true);
}

export function selectImageTask(draft: GenerationDraft, combination: ModelCombination, next?: ImageTask) {
  const parameters = { ...draft.parameters };
  for (const { field, value } of combination.imageTasks ?? [])
    if (parameters[field] === value) delete parameters[field];
  if (next) parameters[next.field] = next.value;
  if (!next && combination.exclusiveDimensions && (parameters.width || parameters.height)) delete parameters.resolution;
  if (next?.resolutions && !next.resolutions.includes(String(parameters.resolution)))
    parameters.resolution = next.resolutions[0];
  return { ...draft, parameters };
}

export function editTargetId(draft: GenerationDraft, combination: ModelCombination): string | undefined {
  if (activeImageTask(draft, combination)) return undefined;
  if (!combination.creationControl) return combination.primaryReference ? draft.references[0]?.id : undefined;
  if (creationMode(draft) === "generate") return undefined;
  return creationMode(draft) === "edit" ? draft.editTargetId : draft.references[0]?.id;
}

/** Providers bind masks and source-image semantics to the first transmitted image. */
export function orderedCreationDraft(draft: GenerationDraft, combination: ModelCombination): GenerationDraft {
  const target = editTargetId(draft, combination);
  const source = draft.references.find((reference) => reference.id === target);
  return source && draft.references[0] !== source
    ? { ...draft, references: [source, ...draft.references.filter((reference) => reference.id !== target)] }
    : draft;
}

export function creationPrompt(
  draft: GenerationDraft,
  prompt: string,
  control?: ModelCombination["creationControl"],
): string {
  if (control === "native" || !draft.references.length || creationMode(draft) === "auto") return prompt;
  if (control === "style" && creationMode(draft) === "generate") return prompt;
  const instruction =
    creationMode(draft) === "generate"
      ? "Create a new image using the supplied images only as visual references. No input image is designated as the canvas to edit. Follow the requested subjects, style and composition below."
      : "Edit Image 1 as the source image. Use any other input images as references. Preserve the source image except for the changes requested below.";
  return `${instruction}\n\n${prompt}`;
}

export function creationIssues(draft: GenerationDraft, combination: ModelCombination): DraftIssue[] {
  const errors: DraftIssue[] = [];
  if (combination.creationControl && activeImageTask(draft, combination)) return errors;
  const add = (code: string, path: string, message: string) => errors.push({ code, path, message });
  if (!combination.creationControl) {
    if (draft.creationMode !== undefined || draft.editTargetId !== undefined)
      add(
        "CREATION_MODE_UNSUPPORTED",
        draft.creationMode ? "creationMode" : "editTargetId",
        c("unsupportedCreationMode"),
      );
    return errors;
  }
  const mode = creationMode(draft);
  if (!["auto", "generate", "edit"].includes(mode)) add("INVALID_CREATION_MODE", "creationMode", c("creationMode"));
  if (mode === "edit" && (!draft.editTargetId || !draft.references.some((ref) => ref.id === draft.editTargetId)))
    add("EDIT_TARGET_REQUIRED", "editTargetId", c("chooseEditTarget"));
  if (mode === "generate" && draft.mask) add("MASK_REQUIRES_EDIT", "creationMode", c("maskNeedsEdit"));
  else if (draft.mask && draft.mask.referenceId !== editTargetId(draft, combination))
    add("MASK_TARGET_MISMATCH", "mask.referenceId", c("maskTargetMismatch"));
  if (combination.creationControl === "style") {
    const editing = mode !== "generate" && (mode === "edit" || draft.references.length > 0);
    if (editing && draft.references.length !== 1)
      errors.push({
        code: "SINGLE_EDIT_IMAGE_REQUIRED",
        path: "references",
        message: c("singleEditImage"),
        maximum: 1,
        actual: draft.references.length,
      });
    if (!editing && draft.references.length && draft.parameters.style_id)
      add("STYLE_INPUT_CONFLICT", "parameters.style_id", c("styleInputConflict"));
    if (editing && (draft.parameters.style_id || draft.parameters.style_match))
      add("STYLE_REQUIRES_GENERATE", "creationMode", c("styleNeedsGenerate"));
  }
  if (combination.creationControl === "context") {
    const context = draft.parameters.context;
    if (context !== undefined && !Array.isArray(context))
      add("INVALID_IMAGE_CONTEXT", "parameters.context", c("invalidImageContext"));
    const contextImages = Array.isArray(context)
      ? context.filter((part) => part && typeof part === "object" && !Array.isArray(part) && part.type === "image")
          .length
      : 0;
    if (draft.references.length + contextImages > combination.maxReferences)
      add("CONTEXT_LIMIT_EXCEEDED", "parameters.context", c("tooMany"));
  }
  if (
    combination.promptLimit &&
    creationPrompt(draft, compilePrompt(draft, draft.references), combination.creationControl).length >
      combination.promptLimit.max
  )
    add("PROMPT_LIMIT_EXCEEDED", "prompt", `${c("promptLimit")}: ≤ ${combination.promptLimit.max}`);
  return errors;
}

export function validateCreation(draft: GenerationDraft, combination: ModelCombination) {
  return creationIssues(draft, combination).map((issue) => issue.message);
}

/** Shared intent handling; each combination retains its own native request compiler. */
export function withCreationControl(combination: ModelCombination): ModelCombination {
  if (!combination.creationControl) return combination;
  return {
    ...combination,
    referenceLimit:
      combination.creationControl === "style"
        ? (draft) => (creationMode(draft) === "generate" ? combination.maxReferences : 1)
        : combination.referenceLimit,
    compile(context) {
      // Dedicated image tasks use the supplied order and their own prompt protocol.
      if (activeImageTask(context.draft, combination)) return combination.compile(context);
      const errors = validateCreation(context.draft, combination);
      if (errors.length) throw new Error(errors.join("\n"));
      const draft = orderedCreationDraft(context.draft, combination);
      const order = draft.references.map((reference) =>
        context.draft.references.findIndex((ref) => ref.id === reference.id),
      );
      const images = order.map((index) => context.images[index]);
      const { imageDimensions } = context;
      const prompt = creationPrompt(draft, compilePrompt(draft, draft.references), combination.creationControl);
      if (combination.creationControl === "context" && creationMode(draft) === "generate") {
        const previous = (draft.parameters.context ?? []) as Json[];
        return combination.compile({
          ...context,
          draft: {
            ...draft,
            parameters: {
              ...draft.parameters,
              context: [...images.map((image_url) => ({ type: "image", image_url })), ...previous],
            },
          },
          images: [],
          imageDimensions: undefined,
          prompt,
        });
      }
      return combination.compile({
        ...context,
        draft,
        images,
        imageDimensions: imageDimensions && order.map((index) => imageDimensions[index]),
        prompt,
      });
    },
  };
}
