import { z } from "zod";
import { combinations } from "../../models";
import { initialDraft, referenceLimit, regionLimit } from "../../models/shared";
import type { ModelCombination } from "../../models/types";
import { native } from "../native";
import { identifier, McpError, pageFields, pagination, success, tool } from "./contracts";
import { creationMode, executionMode, modelById, parametersSchema } from "./creation";

const documents = import.meta.glob<string>("/doc/model/**/*.md", { query: "?raw", import: "default" });

function referenceCapacity(combination: ModelCombination, mode?: z.infer<typeof creationMode>, masked = false) {
  if (!combination.referenceLimit || (!mode && !masked)) return combination.maxReferences;
  const draft = initialDraft(combination);
  if (combination.creationControl) draft.creationMode = mode ?? "edit";
  if (masked) draft.mask = { referenceId: "source", assetId: "mask" };
  return referenceLimit(combination, draft);
}

function capabilities(combination: ModelCombination) {
  const { creationControl, regions, mask, maskAspectRatioTolerance, promptLimit } = combination;
  return {
    creationModes: creationControl ? creationMode.options : [],
    creationControl,
    batch: !!combination.batch,
    maxReferences: combination.maxReferences,
    maxReferencesByMode:
      creationControl && combination.referenceLimit
        ? Object.fromEntries(creationMode.options.map((mode) => [mode, referenceCapacity(combination, mode)]))
        : undefined,
    mask: mask
      ? {
          editArea: "white",
          bindTo: creationControl ? "editTargetOrAutoFirst" : "firstReference",
          maxReferences: referenceCapacity(combination, undefined, true),
          size: maskAspectRatioTolerance === undefined ? "sameDimensions" : "matchAspectRatio",
          aspectRatioTolerance: maskAspectRatioTolerance,
        }
      : null,
    regions: regions
      ? {
          max: regionLimit(combination),
          control: regions === "prompt" || regions === "seedream" ? "prompt" : "native",
          targetReferenceId: regions === "seedream",
        }
      : null,
    promptLimit,
    imageTasks: combination.imageTasks?.map(({ label, prompt, ...task }) => ({
      ...task,
      operation: task.operation ?? task.field,
      name: label.en,
      prompt: prompt ?? ("required" as const),
    })),
    layerDecomposition: combination.fields.some((field) => field.key === "layer_decomposition"),
  };
}

export const modelTools = [
  tool(
    "list_models",
    "Find model/provider combinations by capability. Five models per page by default. Use get_model for limits and parameters.",
    z.strictObject({
      query: z.string().optional(),
      provider: identifier.optional(),
      mode: executionMode.optional(),
      creationMode: creationMode.optional().describe("Require explicit creation mode control."),
      minReferences: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Required reference capacity, accounting for the requested mode and mask."),
      supportsMask: z.boolean().optional(),
      supportsRegions: z.boolean().optional(),
      configuredOnly: z.boolean().optional().describe("Show only providers with saved credentials. Defaults to true."),
      ...pagination,
    }),
    z.object({
      models: z.array(z.object({ model: z.string(), name: z.string(), providers: z.record(z.string(), z.string()) })),
      ...pageFields,
    }),
    async ({
      query,
      provider,
      mode,
      creationMode,
      minReferences = 0,
      supportsMask,
      supportsRegions,
      configuredOnly = true,
      offset = 0,
      limit = 5,
    }) => {
      const search = query?.toLowerCase();
      const candidates = combinations.filter(
        (combination) =>
          (!provider || combination.provider === provider) &&
          (mode !== "batch" || !!combination.batch) &&
          (!creationMode || !!combination.creationControl) &&
          (supportsMask === undefined || supportsMask === !!combination.mask) &&
          !(supportsMask && creationMode === "generate") &&
          (supportsRegions === undefined || supportsRegions === !!combination.regions) &&
          (!minReferences || referenceCapacity(combination, creationMode, supportsMask) >= minReferences) &&
          (!search || `${combination.id} ${combination.label} ${combination.family}`.toLowerCase().includes(search)),
      );
      const readiness = configuredOnly
        ? new Map(
            await Promise.all(
              [...new Set(candidates.map((entry) => entry.provider))].map(
                async (provider) => [provider, await native<boolean>("credential_present", { provider })] as const,
              ),
            ),
          )
        : undefined;
      const models = new Map<string, { model: string; name: string; providers: Record<string, string> }>();
      for (const entry of candidates) {
        if (readiness && !readiness.get(entry.provider)) continue;
        let model = models.get(entry.model);
        if (!model) {
          model = { model: entry.model, name: entry.label, providers: {} };
          models.set(entry.model, model);
        }
        model.providers[entry.provider] = entry.id;
      }
      const end = offset + limit;
      return success({
        models: [...models.values()].slice(offset, end),
        total: models.size,
        nextOffset: end < models.size ? end : null,
      });
    },
    { readOnly: true },
  ),
  tool(
    "get_model",
    "Read capabilities and creation.parameters schema. Omit creationMode when creationModes is empty. Null mask or regions means unsupported. Validate exact inputs with validate_creation.",
    z.strictObject({
      combinationId: identifier,
      mode: executionMode.optional(),
      includeDocumentation: z
        .boolean()
        .optional()
        .describe("Include the combination's Markdown document. Defaults to false."),
    }),
    z.object({
      combinationId: z.string(),
      model: z.string(),
      provider: z.string(),
      capabilities: z.object({
        creationModes: z.array(creationMode),
        creationControl: z.enum(["prompt", "native", "context", "style"]).optional(),
        batch: z.boolean(),
        maxReferences: z.number(),
        maxReferencesByMode: z.record(z.string(), z.number()).optional(),
        mask: z
          .object({
            editArea: z.string(),
            bindTo: z.string(),
            maxReferences: z.number(),
            size: z.string(),
            aspectRatioTolerance: z.number().optional(),
          })
          .nullable(),
        regions: z.object({ max: z.number(), control: z.string(), targetReferenceId: z.boolean() }).nullable(),
        promptLimit: z.object({ min: z.number().optional(), max: z.number() }).optional(),
        layerDecomposition: z.boolean(),
        imageTasks: z
          .array(
            z.object({
              field: z.string(),
              value: z.union([z.literal(true), z.string()]),
              operation: z.string(),
              name: z.string(),
              prompt: z.enum(["required", "optional", "none"]),
              promptOptionalWhen: z.string().optional(),
              promptRequiredWhen: z.string().optional(),
              minReferences: z.number(),
              maxReferences: z.number(),
              maxObjects: z.number().optional(),
              resolutions: z.array(z.string()).optional(),
              perImage: z.boolean().optional(),
            }),
          )
          .optional(),
      }),
      parametersSchema: z.looseObject({}),
      documentation: z.object({ name: z.string(), content: z.string() }).optional(),
    }),
    async ({ combinationId, mode, includeDocumentation }) => {
      const combination = modelById(combinationId);
      if (mode === "batch" && !combination.batch)
        throw new McpError("MODEL_MODE_UNSUPPORTED", "This model/provider combination does not support cloud batches.");
      const name = combination.documentationPath;
      const readDocumentation = includeDocumentation === true ? documents[`/${name}`] : undefined;
      return success({
        combinationId,
        model: combination.model,
        provider: combination.provider,
        capabilities: capabilities(combination),
        parametersSchema: z.toJSONSchema(parametersSchema(combination, mode)),
        ...(readDocumentation ? { documentation: { name, content: await readDocumentation() } } : {}),
      });
    },
    { readOnly: true },
  ),
];
