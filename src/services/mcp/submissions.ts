import { z } from "zod";
import type { GenerationBatch } from "../../domain/types";
import { submitCloudBatch, BatchBusyError, BatchValidationError } from "../../batch/service";
import { batchRequestLimit } from "../../batch/capabilities";
import { submitBatch } from "../generation";
import { getState } from "../store";
import { dimensions, identifier, McpError, success, tool } from "./contracts";
import {
  checkedOutput,
  checkCreation,
  creationChecks,
  creationMode,
  creationSchema,
  executionMode,
  outputFields,
  previewCreation,
  requireCreation,
} from "./creation";

interface Submission {
  fingerprint: string;
  batchId: string;
  operation: Promise<GenerationBatch>;
}
const pending = new Map<string, Submission>();
const preparations = new Map<string, Promise<GenerationBatch>>();

export const isPreparing = (batchId: string) => preparations.has(batchId);

async function beforeDeadline(operation: Promise<GenerationBatch>, waitMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), waitMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForPreparation(batchId: string, waitMs = 0) {
  const operation = preparations.get(batchId);
  return !operation || !!(await beforeDeadline(operation, waitMs));
}

async function cloudReceipt({ operation, batchId, reused }: Submission & { reused: boolean }, taskCount: number) {
  const batch = isPreparing(batchId) ? undefined : await beforeDeadline(operation, 10_000);
  if (batch) return success({ batchId: batch.id, taskCount: batch.taskIds.length, reused });

  // A slow local preparation has no durable batch yet. Keep its failure queryable after replying.
  if (!preparations.has(batchId)) {
    preparations.set(batchId, operation);
    void operation.then(
      () => preparations.delete(batchId),
      () => setTimeout(() => preparations.delete(batchId), 60 * 60 * 1000),
    );
  }
  return success({ batchId, taskCount, reused, preparing: true });
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

async function submitOnce(
  name: string,
  input: { requestId: string },
  submit: (request: NonNullable<GenerationBatch["mcpRequest"]>, batchId: string) => Promise<GenerationBatch>,
) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({ name, input })));
  const fingerprint = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const id = input.requestId;
  const active = pending.get(id);
  const existing = getState().batches.find((batch) => batch.mcpRequest?.id === id);
  const known = existing?.mcpRequest ?? active;
  if (known && known.fingerprint !== fingerprint)
    throw new McpError(
      "REQUEST_ID_CONFLICT",
      "This requestId already identifies a different creation request. Use a new ID for intentional new work.",
      existing ? { batchId: existing.id } : undefined,
    );
  if (existing) return { fingerprint, batchId: existing.id, operation: Promise.resolve(existing), reused: true };
  if (active) return { ...active, reused: true };
  const batchId = crypto.randomUUID();
  const operation = submit({ id, fingerprint }, batchId).finally(() => pending.delete(id));
  const submission = { fingerprint, batchId, operation };
  pending.set(id, submission);
  return { ...submission, reused: false };
}

const requestId = identifier
  .regex(/\S/)
  .describe(
    "Caller-generated unique ID. Reuse the same ID and identical input after a lost response; a new ID starts new paid work. Persisted with the batch.",
  );

const batchItems = z
  .array(
    creationSchema.extend({
      itemId: identifier
        .regex(/\S/)
        .optional()
        .describe(
          "Unique within this batch. Returned with each task alongside the zero-based itemIndex and requestIndex.",
        ),
    }),
  )
  .min(1)
  .max(batchRequestLimit)
  .superRefine((items, context) => {
    const seen = new Set<string>();
    for (const [index, { itemId }] of items.entries()) {
      if (!itemId) continue;
      if (seen.has(itemId))
        context.addIssue({ code: "custom", path: [index, "itemId"], message: "Duplicate itemId in batch." });
      seen.add(itemId);
    }
  });

export const submissionTools = [
  tool(
    "validate_creation",
    "Validate locally and preview request count, expected images, reference order and outputs. By default also prepare image copies and compile the prompt. No provider request is sent.",
    z.strictObject({
      creation: creationSchema,
      mode: executionMode.optional(),
      ...outputFields,
      prepare: z
        .boolean()
        .optional()
        .describe("Set false for a quick check without decoding images or compiling the request."),
    }),
    z.object({
      valid: z.boolean(),
      issues: z
        .array(
          z.object({
            code: z.string(),
            path: z.string(),
            message: z.string(),
            assetIds: z.array(z.string()).optional(),
            allowed: z.array(z.union([z.string(), z.number()])).optional(),
            maximum: z.number().optional(),
            actual: z.number().optional(),
          }),
        )
        .optional(),
      execution: z
        .object({
          provider: z.string(),
          mode: executionMode,
          creationMode: creationMode.optional(),
          editTargetId: z.string().optional(),
          orderedReferences: z.array(z.string()),
          maxReferences: z.number(),
          maskTarget: z.string().optional(),
          requestCount: z.number(),
          expectedImages: z.number(),
          autoSave: z.boolean(),
          destination: z.string().optional(),
          layerOutputDirectory: z.string().optional(),
          imageDimensions: z.array(z.object(dimensions)).optional(),
          compiledPrompt: z.string().optional(),
        })
        .optional(),
    }),
    async (input) => {
      const mode = input.mode ?? "regular";
      const { draft, issues } = await checkCreation(input.creation, mode);
      try {
        const output = await checkedOutput(mode, input);
        if (!issues.length) {
          const execution = await previewCreation(draft, mode, output, input.prepare ?? true);
          return success({ valid: true, execution });
        }
      } catch (error) {
        if (!(error instanceof McpError)) throw error;
        const path =
          error.code === "MASK_DIMENSION_MISMATCH"
            ? "creation.mask"
            : error.code === "INPUT_PREPARATION_FAILED"
              ? "creation"
              : "destination";
        issues.push({ code: error.code, path, message: error.message });
      }
      return success({ valid: false, issues });
    },
    { readOnly: true },
  ),
  tool(
    "generate",
    "Submit regular creation independently of the user's current draft. Returns durable batch/task IDs without waiting for generation. Each requestCount starts a separate provider request; model image-count parameters control outputs per request. Retry lost responses with the same requestId and identical input.",
    z.strictObject({ requestId, creation: creationSchema, ...outputFields }),
    z.object({ batchId: z.string(), reused: z.boolean(), taskIds: z.array(z.string()) }),
    async (input) => {
      const { operation, reused } = await submitOnce("generate", input, async (request) => {
        const draft = await requireCreation(input.creation, "regular");
        const output = await checkedOutput("regular", input);
        return submitBatch(draft, "mcp", output, request);
      });
      const batch = await operation;
      return success({ batchId: batch.id, taskIds: batch.taskIds, reused });
    },
    { idempotent: true, external: true },
  ),
  tool(
    "submit_batch",
    "Submit up to 50,000 cloud requests independently of the user's batch draft. Returns a batch ID and task count. If preparing, wait with get_batch before refreshing. Use refresh_batch for cloud status, get_batch for saved progress, and list_tasks for task IDs. Retry lost responses with the same requestId and identical input.",
    z.strictObject({ requestId, items: batchItems, ...outputFields }),
    z.object({ batchId: z.string(), reused: z.boolean(), taskCount: z.number(), preparing: z.boolean().optional() }),
    async (input) => {
      const taskCount = input.items.reduce((sum, item) => sum + (item.requestCount ?? 1), 0);
      if (taskCount > batchRequestLimit)
        throw new McpError("INVALID_CREATION", `A cloud batch supports at most ${batchRequestLimit} total requests.`);
      const submission = await submitOnce("submit_batch", input, async (request, batchId) => {
        const items = [];
        const checks = creationChecks();
        let lastYield = performance.now();
        for (const [index, item] of input.items.entries()) {
          // Cached checks can otherwise keep the WebView's microtask queue busy for the entire batch.
          if (performance.now() - lastYield > 50) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            lastYield = performance.now();
          }
          items.push({
            id: crypto.randomUUID(),
            clientItemId: item.itemId,
            draft: await requireCreation(item, "batch", `items.${index}`, checks),
          });
        }
        const output = await checkedOutput("batch", input);
        try {
          return await submitCloudBatch({ batchId, checkedItems: items, output, mcpRequest: request });
        } catch (error) {
          if (error instanceof BatchBusyError)
            throw new McpError(
              "BATCH_BUSY",
              "Another batch is being prepared. Retry with the same requestId.",
              undefined,
              true,
            );
          if (error instanceof BatchValidationError) {
            const issues = items.flatMap((item, index) =>
              (error.issues[item.id] ?? []).map((message) => ({
                code: "INPUT_PREPARATION_FAILED",
                path: `items.${index}`,
                itemId: item.clientItemId,
                message,
              })),
            );
            throw new McpError("INVALID_CREATION", "Correct the batch items before submitting.", issues);
          }
          throw error;
        }
      });
      return cloudReceipt(submission, taskCount);
    },
    { idempotent: true, external: true },
  ),
];
