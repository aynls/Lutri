import { z } from "zod";
import type { GenerationDraft, Parameters } from "../../domain/types";
import { combinationById } from "../../models";
import { initialDraft, maxRequestCount, referenceLimit } from "../../models/shared";
import { editTargetId, orderedCreationDraft } from "../../models/creation";
import type { DraftIssue, FieldDefinition, ModelCombination } from "../../models/types";
import { draftIssues } from "../../models/validateDraft";
import { batchDraftIssues, compileBatchRequest } from "../../batch/capabilities";
import { MaskDimensionError, prepareCompileContext } from "../../create/prepareInputs";
import { submittedPrompt } from "../../providers/submittedPrompt";
import { sanitizeDiagnostic } from "../../providers/diagnostics";
import { missingPromptReferences } from "../../domain/references";
import { parameterAssetIds, resolveParameterAssets } from "../parameterAssets";
import { assetExists, native } from "../native";
import { getState } from "../store";
import { resolveOutputs } from "../outputs";
import { identifier, McpError } from "./contracts";

const coordinate = z.number().min(0).max(1000);
const rectangle = z
  .tuple([coordinate, coordinate, coordinate, coordinate])
  .describe("[top, left, bottom, right] in normalized 0–1000 coordinates; top < bottom and left < right.");
export const outputFields = {
  autoSave: z.boolean().optional().describe("Save an additional copy. Defaults to this creation mode's page setting."),
  destination: z
    .string()
    .min(1)
    .optional()
    .describe("Existing absolute folder. Enables autoSave unless autoSave is false."),
};
export const creationMode = z.enum(["generate", "edit", "auto"]);
export const creationSchema = z.strictObject({
  combinationId: identifier.describe("Model/provider combination from list_models."),
  prompt: z.string().optional().describe("Use [[ref:REFERENCE_ID]] to refer to an image by its reference id."),
  creationMode: creationMode
    .optional()
    .describe(
      "Only with creation control. Default generate. Edit requires editTargetId. Auto uses the first image as source when present.",
    ),
  editTargetId: identifier.optional().describe("The references[].id of the image to edit, not its assetId."),
  parameters: z
    .record(z.string(), z.json())
    .optional()
    .describe("Model parameters from get_model; supplied values override model defaults."),
  requestCount: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Number of independent requests. Distinct from the model's per-request image count. Use validate_creation to check the limit.",
    ),
  references: z
    .array(
      z.strictObject({
        id: identifier
          .regex(/^[A-Za-z0-9_-]+$/)
          .describe("Unique reference identity used by the prompt, regions, mask and editTargetId."),
        assetId: identifier,
        name: z.string().optional(),
      }),
    )
    .optional()
    .describe("Ordered reference images. Use import_image or an existing result/gallery asset ID."),
  regions: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[A-Za-z0-9_]+$/),
        description: z.string(),
        operation: z.enum(["place", "move", "anchor", "remove"]).optional(),
        referenceId: identifier.optional(),
        source: rectangle.optional(),
        target: rectangle.optional(),
        targetReferenceId: identifier.optional(),
      }),
    )
    .optional()
    .describe(
      "Model-dependent regions. Source rectangles require referenceId. Seedream targets can use targetReferenceId to select the target image.",
    ),
  mask: z
    .strictObject({ assetId: identifier, referenceId: identifier })
    .optional()
    .describe(
      "Black-and-white mask: white edits, black preserves. Bind to the edit target or first input. Lutri converts to provider format.",
    ),
  inputPreparation: z
    .strictObject({ maxEdge: z.number().int().min(256).max(8192) })
    .optional()
    .describe("Resize request copies to this longest edge; stored originals remain unchanged."),
  layerOutputDirectory: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Existing absolute folder required for layer_decomposition=true; delivers composite.png and layers.psd in a Lutri-<result ID> subfolder.",
    ),
});
export type CreationInput = z.infer<typeof creationSchema>;
export const executionMode = z.enum(["regular", "batch"]);
export type ExecutionMode = z.infer<typeof executionMode>;

function fieldSchema(field: FieldDefinition): z.ZodType {
  let schema: z.ZodType;
  if (field.kind === "number" || field.kind === "seed") {
    let number = z.number();
    if (field.integer !== false) number = number.int();
    if (field.min !== undefined) number = number.min(field.min);
    if (field.max !== undefined) number = number.max(field.max);
    if (field.step && field.step >= 1) number = number.multipleOf(field.step);
    schema = number;
  } else if (field.kind === "select" && field.options?.length) {
    schema = z.literal(field.options.map((option) => (field.integer ? Number(option) : option)));
  } else if (field.kind === "toggle") schema = z.boolean();
  else if (field.kind === "json") schema = z.json();
  else schema = field.maxLength ? z.string().max(field.maxLength) : z.string();
  return (field.required ? schema : schema.nullish()).meta({ description: field.label.en, default: field.default });
}

const parameterSchemas = new Map<string, z.ZodObject>();
export function parametersSchema(combination: ModelCombination, mode: ExecutionMode = "regular") {
  const key = `${mode}:${combination.id}`;
  const existing = parameterSchemas.get(key);
  if (existing) return existing;
  const unsupported = mode === "batch" ? (combination.batch?.unsupportedFields ?? []) : [];
  const fields = combination.fields.filter((field) => !unsupported.includes(field.key));
  const schema = z.strictObject(Object.fromEntries(fields.map((field) => [field.key, fieldSchema(field)])));
  parameterSchemas.set(key, schema);
  return schema;
}

export function modelById(id: string, path = "combinationId") {
  try {
    return combinationById(id);
  } catch {
    throw new McpError("MODEL_NOT_FOUND", `Unknown model/provider combination: ${id}`, { path });
  }
}

function creationDraft(input: CreationInput, combination: ModelCombination): GenerationDraft {
  const base = initialDraft(combination);
  return {
    ...base,
    prompt: input.prompt ?? base.prompt,
    creationMode: input.creationMode ?? base.creationMode,
    editTargetId: input.editTargetId,
    parameters: { ...base.parameters, ...input.parameters } as Parameters,
    requestCount: input.requestCount ?? 1,
    references: (input.references ?? []).map((reference) => ({
      ...reference,
      name: reference.name ?? reference.id,
      purpose: "reference",
    })),
    regions: input.regions ?? [],
    mask: input.mask,
    inputPreparation: input.inputPreparation ? { version: 1, ...input.inputPreparation } : undefined,
    layerOutputDirectory: input.layerOutputDirectory,
  };
}

export interface CreationIssue extends DraftIssue {
  assetIds?: string[];
  allowed?: (string | number)[];
}

function creationIssues(
  input: CreationInput,
  draft: GenerationDraft,
  mode: ExecutionMode,
  combination: ModelCombination,
): CreationIssue[] {
  const parameters = parametersSchema(combination, mode).safeParse(input.parameters ?? {});
  if (!parameters.success) {
    return parameters.error.issues.flatMap((issue) => {
      if (issue.code === "unrecognized_keys")
        return issue.keys.map((key) => ({
          code: "UNKNOWN_PARAMETER",
          path: `parameters.${key}`,
          message: `Unsupported parameter: ${key}`,
        }));
      return [
        {
          code: "INVALID_PARAMETER",
          path: ["parameters", ...issue.path].join("."),
          allowed:
            issue.code === "invalid_value"
              ? issue.values.filter(
                  (value): value is string | number => typeof value === "number" || typeof value === "string",
                )
              : undefined,
          message: issue.message,
        },
      ];
    });
  }
  const issues =
    mode === "batch" ? batchDraftIssues(draft) : draftIssues(draft, maxRequestCount(getState().preferences));
  if (combination.creationControl && draft.editTargetId && draft.creationMode !== "edit")
    issues.push({
      code: "EDIT_TARGET_REQUIRES_EDIT",
      path: "editTargetId",
      message: "Set creationMode to edit to select a source image, or omit editTargetId.",
    });
  if (
    mode === "regular" &&
    !draft.prompt.trim() &&
    !draft.parameters.layer_decomposition &&
    !draft.parameters.structured_prompt
  )
    issues.push({
      code: "PROMPT_REQUIRED",
      path: "prompt",
      message: "A prompt is required unless layer_decomposition or structured_prompt supplies the request.",
    });
  const missing = missingPromptReferences(draft);
  if (missing.length)
    issues.push({
      code: "UNKNOWN_REFERENCE",
      path: "prompt",
      message: `Unknown prompt reference IDs: ${missing.join(", ")}`,
    });
  for (const field of combination.fields) {
    const value = input.parameters?.[field.key];
    if (
      value !== undefined &&
      value !== null &&
      value !== "" &&
      value !== false &&
      value !== field.default &&
      field.visible &&
      !field.visible(draft)
    )
      issues.push({
        code: "PARAMETER_UNAVAILABLE",
        path: `parameters.${field.key}`,
        message: `Parameter is unavailable for these inputs: ${field.key}`,
      });
  }
  return issues;
}

function checkOnce(check: (key: string) => Promise<boolean>) {
  const results = new Map<string, Promise<boolean>>();
  return (key: string) => {
    const result = results.get(key) ?? check(key);
    results.set(key, result);
    return result;
  };
}

const checkCredential = (provider: string) => native<boolean>("credential_present", { provider });
export function creationChecks() {
  return { assetExists: checkOnce(assetExists), checkCredential: checkOnce(checkCredential) };
}

export async function checkCreation(
  input: CreationInput,
  mode: ExecutionMode,
  root = "creation",
  checks = creationChecks(),
) {
  const combination = modelById(input.combinationId, `${root}.combinationId`);
  const draft = creationDraft(input, combination);
  const issues = creationIssues(input, draft, mode, combination);
  if (
    draft.parameters.layer_decomposition === true &&
    draft.layerOutputDirectory &&
    !(await native<boolean>("layer_directory_available", { directory: draft.layerOutputDirectory }))
  )
    issues.push({
      code: "OUTPUT_DIRECTORY_UNAVAILABLE",
      path: "layerOutputDirectory",
      message: "layerOutputDirectory must be an existing absolute folder.",
    });
  const images = [
    ...(draft.references.length <= combination.maxReferences
      ? draft.references.map(({ assetId }, index) => ({ assetId, path: `references.${index}.assetId` }))
      : []),
    ...(draft.mask ? [{ assetId: draft.mask.assetId, path: "mask.assetId" }] : []),
    ...Object.entries(draft.parameters).flatMap(([key, value]) =>
      [...new Set(parameterAssetIds(value))].map((assetId) => ({ assetId, path: `parameters.${key}` })),
    ),
  ];
  const available = await Promise.all(images.map(({ assetId }) => checks.assetExists(assetId)));
  for (const [index, { assetId, path }] of images.entries()) {
    if (available[index]) continue;
    issues.push({
      code: "ASSET_UNAVAILABLE",
      path,
      message: "The referenced image asset is missing.",
      assetIds: [assetId],
    });
  }
  const { provider } = combination;
  if (!(await checks.checkCredential(provider)))
    issues.push({
      code: "CREDENTIAL_REQUIRED",
      path: "combinationId",
      message: `Configure ${provider} in Lutri Settings before submitting.`,
    });
  return { draft, issues: issues.map((issue) => ({ ...issue, path: issue.path ? `${root}.${issue.path}` : root })) };
}

export async function requireCreation(
  input: CreationInput,
  mode: ExecutionMode,
  root?: string,
  checks?: ReturnType<typeof creationChecks>,
) {
  const { draft, issues } = await checkCreation(input, mode, root, checks);
  const first = issues[0];
  if (first) {
    const code = ["ASSET_UNAVAILABLE", "CREDENTIAL_REQUIRED", "MODEL_MODE_UNSUPPORTED"].includes(first.code)
      ? first.code
      : "INVALID_CREATION";
    throw new McpError(code, first.message, issues);
  }
  return draft;
}

export async function checkedOutput(mode: ExecutionMode, options: z.infer<z.ZodObject<typeof outputFields>>) {
  let output;
  try {
    output = resolveOutputs(mode === "batch" ? "batch" : "generation", options);
  } catch (error) {
    throw new McpError("OUTPUT_DIRECTORY_REQUIRED", String(error));
  }
  if (output.directory && !(await native<boolean>("layer_directory_available", { directory: output.directory })))
    throw new McpError("OUTPUT_DIRECTORY_UNAVAILABLE", "The output directory must be an existing absolute folder.");
  return { autoSave: !!output.directory, destination: output.directory };
}

export async function previewCreation(
  draft: GenerationDraft,
  mode: ExecutionMode,
  output: Awaited<ReturnType<typeof checkedOutput>>,
  prepare: boolean,
) {
  const combination = modelById(draft.combinationId);
  const execution = {
    provider: combination.provider,
    mode,
    creationMode: draft.creationMode,
    editTargetId: editTargetId(draft, combination),
    orderedReferences: orderedCreationDraft(draft, combination).references.map((reference) => reference.id),
    maxReferences: referenceLimit(combination, draft),
    maskTarget: draft.mask?.referenceId,
    requestCount: draft.requestCount,
    expectedImages: draft.requestCount * combination.outputCount(draft.parameters, draft.prompt),
    ...output,
    layerOutputDirectory: draft.parameters.layer_decomposition ? draft.layerOutputDirectory : undefined,
  };
  if (!prepare) return execution;
  try {
    const regular = mode === "regular";
    const context = await prepareCompileContext(
      regular ? { ...draft, parameters: (await resolveParameterAssets(draft.parameters)) as Parameters } : draft,
      combination,
      crypto.randomUUID(),
      regular ? getState().preferences.providers[combination.provider] : undefined,
    );
    const prompt = regular
      ? submittedPrompt(combination.compile(context))
      : compileBatchRequest(combination, context).prompt;
    return { ...execution, imageDimensions: context.imageDimensions, compiledPrompt: sanitizeDiagnostic(prompt) };
  } catch (error) {
    if (error instanceof MaskDimensionError) throw new McpError("MASK_DIMENSION_MISMATCH", error.message);
    throw new McpError("INPUT_PREPARATION_FAILED", sanitizeDiagnostic(error));
  }
}
