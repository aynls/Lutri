import { z } from "zod";
import type { GenerationBatch, GenerationDraft, GenerationTask, GalleryEntry } from "../../domain/types";
import { cancelCloudBatch, canRefreshCloudBatch, isCloudBusy, resumeCloudBatch } from "../../batch/service";
import { cancelBatch, execute, isTaskScheduled } from "../generation";
import { POLL_INTERVAL_MS } from "../../providers/polling";
import { sanitizeDiagnostic } from "../../providers/diagnostics";
import { getState, subscribeApplication } from "../store";
import { assetExists, native } from "../native";
import { identifier, McpError, pageFields, pagination, success, tool } from "./contracts";
import { creationSchema, executionMode } from "./creation";
import { isPreparing, waitForPreparation } from "./submissions";
import { combinationById } from "../../models";

const statuses = z.enum([
  "queued",
  "submitting",
  "submission-unknown",
  "submission-failed",
  "generating",
  "retrieval-failed",
  "downloading",
  "download-failed",
  "completed",
  "cancelled",
  "failed",
]);

const identityFields = {
  taskId: z.string(),
  batchId: z.string(),
  status: statuses,
  busy: z.boolean(),
  createdAt: z.number(),
  updatedAt: z.number(),
  mode: executionMode,
  origin: z.enum(["manual", "mcp"]).optional(),
  requestId: z.string().optional(),
  combinationId: z.string(),
  itemId: z.string().optional(),
  itemIndex: z.number().optional(),
  requestIndex: z.number().optional(),
};
const taskResult = z.object({
  index: z.number(),
  status: z.enum(["pending", "downloading", "saved", "failed"]),
  assetId: z.string().optional(),
  available: z.boolean(),
  mediaType: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  path: z.string().optional(),
  error: z.string().optional(),
  exportError: z.string().optional(),
  layerDelivery: z
    .object({
      status: z.string(),
      compositePath: z.string().optional(),
      psdPath: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
});
const counts = z.record(z.string(), z.number());
const batchFields = {
  batchId: z.string(),
  mode: executionMode,
  busy: z.boolean(),
  canRefresh: z.boolean(),
  preparing: z.boolean().optional(),
  taskCounts: counts,
  cloudGroupCounts: counts.optional(),
  groups: z
    .array(
      z.object({
        groupId: z.string(),
        provider: z.string(),
        model: z.string(),
        status: z.string(),
        requestCount: z.number(),
        lastCheckedAt: z.number().optional(),
        statusCheckError: z.string().optional(),
        error: z.string().optional(),
        processed: z.number().optional(),
        failed: z.number().optional(),
      }),
    )
    .optional(),
};
const acceptedFields = { accepted: z.boolean(), reason: z.string().optional() };

const waitMs = z
  .number()
  .int()
  .min(0)
  .max(30000)
  .optional()
  .describe(
    "Wait up to this many milliseconds for current local work to finish. Default 0. Does not wait for remote processing between refreshes.",
  );

async function waitWhile(busy: () => boolean, timeout = 0) {
  if (!timeout || !busy()) return;
  await new Promise<void>((resolve) => {
    function done() {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    }
    const timer = setTimeout(done, timeout);
    const unsubscribe = subscribeApplication(() => {
      if (!busy()) done();
    });
  });
}

function taskBusy(task: GenerationTask) {
  if (["completed", "cancelled", "failed"].includes(task.status)) return false;
  return task.cloudGroupId ? isCloudBusy(task.batchId) : isTaskScheduled(task.id);
}

function batchBusy(batch: GenerationBatch) {
  return batch.cloud ? isCloudBusy(batch.id) : batch.taskIds.some(isTaskScheduled);
}

const batchQuery = z.strictObject({
  batchId: identifier,
  waitMs,
  includeGroups: z.boolean().optional().describe("Include individual cloud group states and errors."),
});

function requireTask(id: string) {
  const task = getState().tasks.find((entry) => entry.id === id && !entry.historyDeletedAt);
  if (!task) throw new McpError("TASK_NOT_FOUND", `Task not found: ${id}`);
  return task;
}

function requireBatch(id: string) {
  const batch = getState().batches.find((entry) => entry.id === id);
  if (!batch && isPreparing(id))
    throw new McpError("BATCH_BUSY", "Check the local preparation with get_batch.", { batchId: id }, true);
  if (!batch) throw new McpError("BATCH_NOT_FOUND", `Batch not found: ${id}`);
  return batch;
}

function resumable(task: GenerationTask) {
  if (["completed", "cancelled", "failed"].includes(task.status)) return false;
  if (task.cloudGroupId) {
    const group = getState()
      .batches.find((batch) => batch.id === task.batchId)
      ?.cloud?.groups.find((group) => group.id === task.cloudGroupId);
    return !!group && (!!group.remoteId || group.status === "submission-unknown");
  }
  return (
    !["queued", "submitting"].includes(task.status) &&
    (!!task.recovery || task.results.some((result) => result.layerSources || (!result.assetId && result.url)))
  );
}

function clientItemId(task: GenerationTask, batch: GenerationBatch | undefined) {
  return task.itemIndex === undefined ? undefined : batch?.cloud?.items[task.itemIndex]?.clientItemId;
}

function taskIdentity(task: GenerationTask, batch: GenerationBatch | undefined) {
  return {
    taskId: task.id,
    batchId: task.batchId,
    status: task.status,
    busy: taskBusy(task),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    mode: task.cloudGroupId ? "batch" : "regular",
    origin: batch?.origin,
    requestId: batch?.mcpRequest?.id,
    combinationId: task.draft.combinationId,
    itemId: clientItemId(task, batch),
    itemIndex: task.itemIndex,
    requestIndex: task.requestIndex,
  } as const;
}

function taskSummary(task: GenerationTask, batch: GenerationBatch | undefined) {
  const assetIds = task.results.flatMap((result) => (result.assetId ? [result.assetId] : []));
  return {
    ...taskIdentity(task, batch),
    prompt: Array.from(task.draft.prompt).slice(0, 160).join(""),
    ...(assetIds.length ? { assetIds } : {}),
  };
}

function countByStatus<Status extends string>(entries: readonly { status: Status }[]) {
  const counts: Partial<Record<Status, number>> = {};
  for (const { status } of entries) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

function batchProgress(batch: GenerationBatch, includeGroups: boolean) {
  const tasks = getState().tasks.filter((task) => task.batchId === batch.id && !task.historyDeletedAt);
  const groups = batch.cloud?.groups;
  const busy = batchBusy(batch);
  return {
    batchId: batch.id,
    busy,
    canRefresh: !busy && canRefreshCloudBatch(batch, tasks),
    mode: batch.cloud ? ("batch" as const) : ("regular" as const),
    taskCounts: countByStatus(tasks),
    cloudGroupCounts: groups ? countByStatus(groups) : undefined,
    groups: includeGroups
      ? groups?.map((group) => ({
          groupId: group.id,
          provider: group.provider,
          model: group.model,
          status: group.status,
          requestCount: group.taskIds.length,
          lastCheckedAt: group.lastCheckedAt,
          statusCheckError: group.statusCheckError,
          processed: group.processed,
          failed: group.failed,
          error: group.error,
        }))
      : undefined,
  };
}

function creationInput(draft: GenerationDraft) {
  const parameters = { ...draft.parameters };
  for (const field of combinationById(draft.combinationId).fields) {
    if (field.visible && !field.visible(draft)) delete parameters[field.key];
  }
  return {
    combinationId: draft.combinationId,
    prompt: draft.prompt,
    creationMode: draft.creationMode,
    editTargetId: draft.creationMode === "edit" ? draft.editTargetId : undefined,
    parameters,
    requestCount: 1,
    references: draft.references.map(({ id, assetId, name }) => ({ id, assetId, name })),
    regions: draft.regions,
    mask: draft.mask,
    inputPreparation: draft.inputPreparation?.maxEdge ? { maxEdge: draft.inputPreparation.maxEdge } : undefined,
    layerOutputDirectory: draft.layerOutputDirectory,
  };
}

export const taskTools = [
  tool(
    "list_tasks",
    "Find creation tasks, including the last task after reconnecting. Defaults: all origins, newest submitted first, limit 20. For latest successful results use status=completed, orderBy=updatedAt, limit=1; use origin=mcp to exclude manual creation.",
    z.strictObject({
      batchId: identifier.optional(),
      itemId: identifier
        .optional()
        .describe("Caller-supplied cloud batch item ID. Combine with batchId to scope the search."),
      requestId: identifier.optional(),
      origin: z.enum(["manual", "mcp"]).optional(),
      mode: executionMode.optional(),
      status: statuses.optional(),
      hasResults: z
        .boolean()
        .optional()
        .describe(
          "Filter tasks by whether at least one result has a saved asset ID, including partially successful tasks.",
        ),
      orderBy: z.enum(["createdAt", "updatedAt"]).optional(),
      ...pagination,
    }),
    z.object({
      tasks: z.array(
        z.object({
          ...identityFields,
          prompt: z.string(),
          assetIds: z.array(z.string()).optional(),
        }),
      ),
      ...pageFields,
    }),
    async (input) => {
      const batches = new Map(getState().batches.map((batch) => [batch.id, batch]));
      const tasks = getState()
        .tasks.filter((task) => {
          const batch = batches.get(task.batchId);
          return (
            !task.historyDeletedAt &&
            (!input.batchId || task.batchId === input.batchId) &&
            (!input.itemId || clientItemId(task, batch) === input.itemId) &&
            (!input.requestId || batch?.mcpRequest?.id === input.requestId) &&
            (!input.origin || batch?.origin === input.origin) &&
            (!input.status || task.status === input.status) &&
            (input.hasResults === undefined || task.results.some((result) => !!result.assetId) === input.hasResults) &&
            (!input.mode || (input.mode === "batch") === !!task.cloudGroupId)
          );
        })
        .sort(
          (a, b) =>
            b[input.orderBy ?? "createdAt"] - a[input.orderBy ?? "createdAt"] ||
            b.createdAt - a.createdAt ||
            b.batchId.localeCompare(a.batchId) ||
            (a.itemIndex ?? 0) - (b.itemIndex ?? 0) ||
            (a.requestIndex ?? 0) - (b.requestIndex ?? 0) ||
            b.id.localeCompare(a.id),
        );
      const offset = input.offset ?? 0,
        limit = input.limit ?? 20;
      return success({
        tasks: tasks.slice(offset, offset + limit).map((task) => taskSummary(task, batches.get(task.batchId))),
        total: tasks.length,
        nextOffset: offset + limit < tasks.length ? offset + limit : null,
      });
    },
    { readOnly: true },
  ),
  tool(
    "get_task",
    "Read a task's status and results. Use waitMs=30000 to reduce polling. Use result asset IDs with get_image or a subsequent creation.",
    z.strictObject({
      taskId: identifier,
      waitMs,
      includeCreation: z
        .boolean()
        .optional()
        .describe("Include reusable creation settings, outputs and the recorded compiled prompt when available."),
    }),
    z.object({
      ...identityFields,
      canResume: z.boolean(),
      pollAfterMs: z.number().nullable(),
      error: z.string().optional(),
      httpStatus: z.number().optional(),
      compiledPrompt: z.string().optional(),
      results: z.array(taskResult).optional(),
      creation: creationSchema.optional(),
      outputs: z.object({ autoSave: z.boolean(), destination: z.string().optional() }).optional(),
    }),
    async ({ taskId, includeCreation, waitMs }) => {
      const initial = requireTask(taskId);
      await waitWhile(() => taskBusy(initial), waitMs);
      const task = requireTask(taskId);
      // Read scheduler state alongside this task snapshot, before asset I/O can race task completion.
      const identity = taskIdentity(
        task,
        getState().batches.find((batch) => batch.id === task.batchId),
      );
      const canResume = !identity.busy && resumable(task);
      const ids = task.results.flatMap((result) => (result.assetId ? [result.assetId] : []));
      const entries = ids.length ? await native<GalleryEntry[]>("gallery_entries", { ids }) : [];
      const assets = new Map(entries.map((entry) => [entry.asset.id, entry]));
      const results = await Promise.all(
        task.results.map(async (result) => {
          const entry = result.assetId ? assets.get(result.assetId) : undefined;
          return {
            index: result.index,
            status: result.status,
            assetId: result.assetId,
            available: result.assetId ? await assetExists(result.assetId) : false,
            mediaType: entry?.asset.mediaType ?? result.mediaType,
            width: entry?.asset.width,
            height: entry?.asset.height,
            error: result.error,
            exportError: result.exportError,
            path: entry?.path,
            layerDelivery: result.layerDelivery,
          };
        }),
      );
      return success({
        ...identity,
        error: task.error,
        httpStatus: task.httpStatus,
        canResume,
        ...(results.length ? { results } : {}),
        ...(includeCreation
          ? {
              creation: creationInput(task.draft),
              compiledPrompt: task.compiledPrompt === undefined ? undefined : sanitizeDiagnostic(task.compiledPrompt),
              outputs: { autoSave: !!task.draft.outputDirectory, destination: task.draft.outputDirectory },
            }
          : {}),
        pollAfterMs: identity.busy ? POLL_INTERVAL_MS : null,
      });
    },
    { readOnly: true },
  ),
  tool(
    "get_batch",
    "Read local progress. Use refresh_batch for cloud updates and list_tasks with batchId to find results.",
    batchQuery,
    z.object(batchFields),
    async ({ batchId, includeGroups = false, waitMs }) => {
      if (isPreparing(batchId)) {
        if (!(await waitForPreparation(batchId, waitMs)))
          return success({
            batchId,
            mode: "batch" as const,
            preparing: true,
            busy: true,
            canRefresh: false,
            taskCounts: {},
          });
        return success(batchProgress(requireBatch(batchId), includeGroups));
      }
      const batch = requireBatch(batchId);
      await waitWhile(() => batchBusy(batch), waitMs);
      return success(batchProgress(requireBatch(batchId), includeGroups));
    },
    { readOnly: true },
  ),
  tool(
    "refresh_batch",
    "Refresh a cloud batch once and save available results. Never resubmits. Set waitMs to wait for this operation, or use get_batch later.",
    batchQuery,
    z.object({ ...batchFields, ...acceptedFields }),
    async ({ batchId, includeGroups = false, waitMs }) => {
      const batch = requireBatch(batchId);
      if (!batch.cloud) throw new McpError("NOT_CLOUD_BATCH", "Regular tasks update automatically. Use get_batch.");
      const reason = isCloudBusy(batchId)
        ? "already_running"
        : canRefreshCloudBatch(batch, getState().tasks)
          ? undefined
          : "not_refreshable";
      if (!reason) void resumeCloudBatch(batchId).catch(() => {});
      await waitWhile(() => isCloudBusy(batchId), waitMs);
      return success({ ...batchProgress(requireBatch(batchId), includeGroups), accepted: !reason, reason });
    },
    { external: true },
  ),
  tool(
    "resume_task",
    "Resume retrieval or download for the existing task. For a cloud task, refresh its batch once and fetch available results. Returns whether retrieval was scheduled.",
    z.strictObject({ taskId: identifier }),
    z.object({ taskId: z.string(), batchId: z.string().optional(), ...acceptedFields }),
    async ({ taskId }) => {
      const task = requireTask(taskId);
      const receipt = { taskId, batchId: task.cloudGroupId ? task.batchId : undefined };
      if (["completed", "cancelled", "failed"].includes(task.status))
        return success({ ...receipt, accepted: false, reason: "terminal" });
      if (taskBusy(task)) return success({ ...receipt, accepted: false, reason: "already_running" });
      if (!resumable(task))
        throw new McpError(
          "TASK_NOT_RESUMABLE",
          "This task has no original result to retrieve. Resume never creates a new request.",
          { taskId, status: task.status },
        );
      const operation = task.cloudGroupId ? resumeCloudBatch(task.batchId) : execute(taskId);
      void operation.catch(() => {});
      return success({ ...receipt, accepted: true });
    },
    { idempotent: true, external: true },
  ),
  tool(
    "cancel_batch",
    "For regular creation, cancel only requests still queued; submitted requests continue. For a cloud batch, request provider cancellation. Returns BATCH_BUSY when a cloud operation is in progress; query get_batch before retrying.",
    z.strictObject({ batchId: identifier }),
    z.object({
      batchId: z.string(),
      scope: z.string(),
      cancelled: z.number().optional(),
      cancellingGroups: z.number().optional(),
      cancelledGroups: z.number().optional(),
    }),
    async ({ batchId }) => {
      const batch = requireBatch(batchId);
      if (batch.cloud) {
        if (isCloudBusy(batchId))
          throw new McpError(
            "BATCH_BUSY",
            "The cloud batch is busy. Query its state and retry cancellation later.",
            { batchId },
            true,
          );
        await cancelCloudBatch(batchId);
        const counts = countByStatus(requireBatch(batchId).cloud?.groups ?? []);
        return success({
          batchId,
          scope: "cloud",
          cancellingGroups: counts.cancelling ?? 0,
          cancelledGroups: counts.cancelled ?? 0,
        });
      }
      const cancelled = await cancelBatch(batchId);
      return success({ batchId, scope: "queued_requests", cancelled });
    },
    { idempotent: true, external: true, destructive: true },
  ),
];
