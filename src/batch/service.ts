import type {
  BatchDraftItem,
  CloudBatchGroup,
  CloudBatchStatus,
  GenerationBatch,
  GenerationTask,
  Json,
} from "../domain/types";
import { combinationById } from "../models";
import { c } from "../create/messages";
import { request } from "../models/shared";
import { prepareCompileContext } from "../create/prepareInputs";
import { assetExists, commit, native } from "../services/native";
import {
  flushWrites,
  getState,
  mutateBatch,
  mutateTasks,
  refreshGallery,
  saveCreation,
  saveTask,
  updateState,
} from "../services/store";
import { receive, downloadResults } from "../services/generation";
import { resolveOutputs, type OutputOptions } from "../services/outputs";
import { imageResults, responseMetadata } from "../providers/results";
import { array, object, send, string, discardUnclaimed } from "../providers/transport";
import { queryStatus } from "../providers/polling";
import { sanitizeDiagnostic } from "../providers/diagnostics";
import { batchCombinations, compileBatchRequest, validateBatchDraft } from "./capabilities";
import { b, type BatchMessage } from "./messages";

export class BatchValidationError extends Error {
  constructor(public issues: Record<string, string[]>) {
    super(Object.values(issues).flat().join("\n"));
  }
}

const busy = new Map<string, Promise<void>>();
export class BatchBusyError extends Error {}
let submitting = false;
export const isCloudBusy = (id: string) => busy.has(id);
const remoteActive = new Set<CloudBatchStatus>(["queued", "running", "cancelling"]);
const terminal = new Set<CloudBatchStatus>(["completed", "failed", "cancelled", "expired"]);
const canRefreshGroup = (group: CloudBatchGroup) =>
  group.status === "submission-unknown" ||
  (!!group.remoteId && (remoteActive.has(group.status) || ["retrieving", "retrieval-failed"].includes(group.status)));
const needsBatchResults = (task: GenerationTask) =>
  ["queued", "generating", "downloading", "download-failed", "retrieval-failed"].includes(task.status);
export const canRefreshCloudBatch = (batch: GenerationBatch, tasks: GenerationTask[]) =>
  !!batch.cloud?.groups.some(
    (group) =>
      canRefreshGroup(group) ||
      (terminal.has(group.status) && tasks.some((task) => task.cloudGroupId === group.id && needsBatchResults(task))),
  );
const remoteTerminal = new Set([
  "completed",
  "failed",
  "cancelled",
  "expired",
  "BATCH_STATE_SUCCEEDED",
  "BATCH_STATE_FAILED",
  "BATCH_STATE_CANCELLED",
  "BATCH_STATE_EXPIRED",
  "JOB_STATE_SUCCEEDED",
  "JOB_STATE_FAILED",
  "JOB_STATE_CANCELLED",
  "JOB_STATE_EXPIRED",
]);
export const canDeleteCloudBatch = (batch: GenerationBatch) =>
  !isCloudBusy(batch.id) &&
  !!batch.cloud &&
  batch.cloud.groups.every(
    (group) =>
      terminal.has(group.status) ||
      group.status === "submission-failed" ||
      (group.status === "retrieval-failed" && remoteTerminal.has(group.remoteState ?? "")),
  );

export function cloudSummary(batch: GenerationBatch, tasks: GenerationTask[]): BatchMessage {
  const groups = batch.cloud?.groups ?? [];
  if (
    groups.some((group) => ["submission-failed", "submission-unknown"].includes(group.status)) &&
    groups.some((group) => group.remoteId)
  )
    return "partial-submission";
  for (const status of [
    "submitting",
    "uploading",
    "prepared",
    "submission-unknown",
    "submission-failed",
    "cancelling",
    "retrieval-failed",
    "retrieving",
    "running",
    "queued",
  ] as const)
    if (groups.some((group) => group.status === status)) return status;
  if (tasks.some((task) => ["download-failed", "retrieval-failed"].includes(task.status))) return "retrieval-failed";
  if (tasks.length && tasks.every((task) => task.status === "completed")) return "completed";
  if (tasks.some((task) => task.results.some((result) => result.assetId))) return "partial";
  if (groups.some((group) => group.status === "expired")) return "expired";
  if (groups.some((group) => group.status === "cancelled")) return "cancelled";
  return "failed";
}

function groupById(batchId: string, groupId: string) {
  return getState()
    .batches.find((batch) => batch.id === batchId)
    ?.cloud?.groups.find((group) => group.id === groupId);
}
async function patchGroup(batchId: string, groupId: string, patch: Partial<CloudBatchGroup>) {
  await mutateBatch(batchId, (batch) => ({
    ...batch,
    cloud: {
      ...batch.cloud!,
      groups: batch.cloud!.groups.map((group) =>
        group.id === groupId ? { ...group, ...patch, updatedAt: Date.now() } : group,
      ),
    },
  }));
}
async function groupTasks(group: CloudBatchGroup, status: GenerationTask["status"], error?: string) {
  const ids = new Set(group.taskIds);
  await mutateTasks((tasks) => ({
    tasks: tasks.map((task) =>
      ids.has(task.id) && !["completed", "cancelled"].includes(task.status)
        ? { ...task, status, error, providerTaskId: group.remoteId, updatedAt: Date.now() }
        : task,
    ),
    result: undefined,
  }));
}

async function validateWorkspaceItems(items: BatchDraftItem[], directory?: string) {
  if (directory && !(await native<boolean>("layer_directory_available", { directory }))) throw new Error(directory);
  const credentials = new Map(
    await Promise.all(
      [...new Set(items.map((item) => combinationById(item.draft.combinationId).provider))].map(
        async (provider) => [provider, await native<boolean>("credential_present", { provider })] as const,
      ),
    ),
  );
  const issues: Record<string, string[]> = {};
  for (const item of items) {
    const errors = validateBatchDraft(item.draft);
    if (
      item.draft.parameters.layer_decomposition &&
      item.draft.layerOutputDirectory &&
      !(await native<boolean>("layer_directory_available", { directory: item.draft.layerOutputDirectory }))
    )
      errors.push(c("layerDirectoryUnavailable"));
    const combination = combinationById(item.draft.combinationId);
    if (!credentials.get(combination.provider)) errors.push(`${combination.provider}: ${b("credentials")}`);
    const ids = [
      ...item.draft.references.map((reference) => reference.assetId),
      ...(item.draft.mask ? [item.draft.mask.assetId] : []),
    ];
    if ((await Promise.all(ids.map(assetExists))).some((exists) => !exists)) errors.push(b("missingAsset"));
    if (errors.length) issues[item.id] = errors;
  }
  if (Object.keys(issues).length) throw new BatchValidationError(issues);
}

/** MCP supplies its own checked drafts. Both paths prepare all files before any upload. */
export async function submitCloudBatch(options?: {
  batchId: string;
  checkedItems: BatchDraftItem[];
  output: OutputOptions;
  mcpRequest: NonNullable<GenerationBatch["mcpRequest"]>;
}): Promise<GenerationBatch> {
  if (submitting) throw new BatchBusyError(b("submitting"));
  submitting = true;
  const fileIds: string[] = [];
  let persisted = false;
  try {
    if (!options) await flushWrites();
    const workspace = getState().creation;
    if (!options && workspace.editing) throw new Error(b("pendingEdit"));
    const items = options?.checkedItems ?? structuredClone(workspace.items);
    if (!items.length) throw new Error(b("empty"));
    const output = resolveOutputs("batch", options?.output);
    if (!options) await validateWorkspaceItems(items, output.directory);
    const now = Date.now();
    const batch: GenerationBatch = {
      id: options?.batchId ?? crypto.randomUUID(),
      createdAt: now,
      origin: options ? "mcp" : "manual",
      mcpRequest: options?.mcpRequest,
      taskIds: [],
      cloud: { items, groups: [] },
    };
    const tasks: GenerationTask[] = [];
    const sizes = new Map<string, number>();
    for (const [itemIndex, item] of items.entries()) {
      try {
        const combination = combinationById(item.draft.combinationId);
        const context = await prepareCompileContext(item.draft, combination, item.id);
        const compiled = compileBatchRequest(combination, context);
        const provider = combination.batch!.protocol;
        // Conservative headroom for JSONL keys and encoding. Google file input allows 2 GB;
        // use smaller groups so completed output files can be retrieved independently.
        const limit = provider === "openai" ? 190_000_000 : 100_000_000;
        const bytes = new TextEncoder().encode(JSON.stringify(compiled.body)).length + 256;
        if (bytes > limit) throw new Error(b("tooLarge"));
        let remaining = item.draft.requestCount;
        while (remaining > 0) {
          let group = [...batch.cloud!.groups]
            .reverse()
            .find(
              (entry) =>
                entry.provider === provider &&
                entry.model === combination.model &&
                entry.endpoint === compiled.endpoint &&
                entry.taskIds.length < 50_000 &&
                (sizes.get(entry.id) ?? 0) + bytes <= limit,
            );
          if (!group) {
            group = {
              id: crypto.randomUUID(),
              provider,
              model: combination.model,
              endpoint: compiled.endpoint,
              taskIds: [],
              status: "prepared",
              updatedAt: now,
            };
            batch.cloud!.groups.push(group);
            fileIds.push(group.id);
          }
          const count = Math.min(
            remaining,
            50_000 - group.taskIds.length,
            Math.floor((limit - (sizes.get(group.id) ?? 0)) / bytes),
          );
          const ids = Array.from({ length: count }, () => crypto.randomUUID());
          await native("batch_input_append", {
            id: group.id,
            provider,
            endpoint: compiled.endpoint,
            body: compiled.body,
            taskIds: ids,
          });
          group.taskIds.push(...ids);
          sizes.set(group.id, (sizes.get(group.id) ?? 0) + count * bytes);
          tasks.push(
            ...ids.map((id, index): GenerationTask => ({
              id,
              batchId: batch.id,
              cloudGroupId: group.id,
              draftItemId: item.id,
              itemIndex,
              requestIndex: item.draft.requestCount - remaining + index,
              createdAt: now,
              updatedAt: now,
              draft: {
                ...structuredClone(item.draft),
                outputDirectory: output.directory,
              },
              compiledPrompt: compiled.prompt,
              status: "queued",
              results: [],
            })),
          );
          remaining -= count;
        }
      } catch (error) {
        throw new BatchValidationError({ [item.id]: [sanitizeDiagnostic(error)] });
      }
    }
    await native("assets_publish", {
      ids: [...new Set(items.flatMap((item) => item.draft.references.map((ref) => ref.assetId)))],
    });
    batch.taskIds = tasks.map((task) => task.id);
    const current = getState();
    const submitted = new Set(items.map((item) => item.id));
    const changes = [
      { collection: "batches", id: batch.id, value: batch },
      ...tasks.map((task) => ({ collection: "tasks", id: task.id, value: task })),
    ];
    if (options) await commit(changes);
    else
      await saveCreation(
        current.draft,
        { ...current.creation, items: current.creation.items.filter((item) => !submitted.has(item.id)) },
        changes,
      );
    persisted = true;
    updateState({ batches: [batch, ...getState().batches], tasks: [...tasks, ...getState().tasks] });
    void refreshGallery().catch(() => {});
    void runBatch(batch.id, "submit").catch(() => {});
    return batch;
  } finally {
    submitting = false;
    if (!persisted && fileIds.length) await native("batch_files_remove", { ids: fileIds }).catch(() => {});
  }
}

function api(group: CloudBatchGroup, path: string, body?: Json) {
  return {
    ...request(
      group.provider,
      `${group.provider === "openai" ? "https://api.openai.com/v1" : "https://generativelanguage.googleapis.com/v1beta"}/${path}`,
      body ?? null,
    ),
    method: body === undefined ? ("GET" as const) : ("POST" as const),
    body,
  };
}

async function submitGroup(batchId: string, source: CloudBatchGroup) {
  let group = source;
  try {
    if (!group.inputFileId) {
      await patchGroup(batchId, group.id, { status: "uploading", error: undefined });
      const inputFileId = await native<string>("batch_upload", { id: group.id, provider: group.provider });
      await patchGroup(batchId, group.id, { inputFileId });
      group = { ...group, inputFileId };
    }
  } catch (error) {
    await patchGroup(batchId, group.id, { status: "submission-failed", error: sanitizeDiagnostic(error) });
    await groupTasks(group, "submission-failed", sanitizeDiagnostic(error));
    return;
  }
  // Persist the attempt identity so an interrupted submission can be reconciled.
  const submissionId = source.status === "submission-failed" ? crypto.randomUUID() : group.id;
  await patchGroup(batchId, group.id, { submissionId, status: "submitting", error: undefined });
  await groupTasks(group, "submitting");
  let response: Json;
  try {
    response = await send(
      group.provider === "openai"
        ? api(group, "batches", {
            input_file_id: group.inputFileId!,
            endpoint: group.endpoint,
            completion_window: "24h",
            metadata: { lutri_group: submissionId },
          })
        : api(group, group.endpoint, {
            batch: { displayName: `lutri-${submissionId}`, inputConfig: { fileName: group.inputFileId! } },
          }),
    );
  } catch (error) {
    const message = sanitizeDiagnostic(error);
    await patchGroup(batchId, group.id, { status: "submission-failed", error: message });
    await groupTasks(group, "submission-failed", message);
    return;
  }
  const remoteId = string(object(response)[group.provider === "openai" ? "id" : "name"]);
  if (!remoteId) throw new Error(b("unknown"));
  await patchGroup(batchId, group.id, { remoteId, status: "queued" });
  await groupTasks({ ...group, remoteId }, "generating");
}

async function reconcile(batchId: string, group: CloudBatchGroup) {
  if (group.remoteId) {
    await patchGroup(batchId, group.id, { status: "queued", error: undefined });
    await groupTasks(group, "generating");
    return;
  }
  const submissionId = group.submissionId ?? group.id;
  let cursor = "";
  for (let page = 0; page < 100; page++) {
    const suffix =
      group.provider === "openai"
        ? `?limit=100${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`
        : `?pageSize=100${cursor ? `&pageToken=${encodeURIComponent(cursor)}` : ""}`;
    const response = object(await queryStatus(api(group, `batches${suffix}`)));
    const entries = array(group.provider === "openai" ? response.data : response.operations);
    const matches = entries
      .map(object)
      .filter((entry) =>
        group.provider === "openai"
          ? object(entry.metadata).lutri_group === submissionId && entry.input_file_id === group.inputFileId
          : object(entry.metadata).displayName === `lutri-${submissionId}`,
      );
    if (matches.length === 1) {
      const remoteId = string(matches[0][group.provider === "openai" ? "id" : "name"]);
      if (remoteId) {
        await patchGroup(batchId, group.id, { remoteId, status: "queued", error: undefined });
        await groupTasks({ ...group, remoteId }, "generating");
        return;
      }
    }
    if (matches.length > 1) break;
    cursor =
      group.provider === "openai"
        ? response.has_more
          ? (string(response.last_id) ?? "")
          : ""
        : (string(response.nextPageToken) ?? "");
    if (!cursor) break;
  }
  await patchGroup(batchId, group.id, { error: b("unknown") });
}

function remoteSnapshot(group: CloudBatchGroup, response: Json) {
  const raw = object(response);
  const metadata = group.provider === "openai" ? raw : object(raw.metadata);
  const state = string(metadata[group.provider === "openai" ? "status" : "state"]) ?? "";
  const counts = object(group.provider === "openai" ? raw.request_counts : metadata.batchStats);
  const output = object(metadata.output);
  const outputFileIds =
    group.provider === "openai"
      ? [string(raw.output_file_id), string(raw.error_file_id)].filter((id): id is string => !!id)
      : [string(output.responsesFile)].filter((id): id is string => !!id);
  const status: CloudBatchStatus = ["completed", "BATCH_STATE_SUCCEEDED", "JOB_STATE_SUCCEEDED"].includes(state)
    ? "completed"
    : ["failed", "BATCH_STATE_FAILED", "JOB_STATE_FAILED"].includes(state)
      ? "failed"
      : ["cancelled", "BATCH_STATE_CANCELLED", "JOB_STATE_CANCELLED"].includes(state)
        ? "cancelled"
        : ["expired", "BATCH_STATE_EXPIRED", "JOB_STATE_EXPIRED"].includes(state)
          ? "expired"
          : ["cancelling", "BATCH_STATE_CANCELLING", "JOB_STATE_CANCELLING"].includes(state)
            ? "cancelling"
            : [
                  "validating",
                  "BATCH_STATE_PENDING",
                  "JOB_STATE_PENDING",
                  "BATCH_STATE_QUEUED",
                  "JOB_STATE_QUEUED",
                ].includes(state)
              ? "queued"
              : "running";
  const completed = counts[group.provider === "openai" ? "completed" : "successfulRequestCount"];
  const failed = counts[group.provider === "openai" ? "failed" : "failedRequestCount"];
  return {
    status,
    remoteState: state,
    outputFileIds,
    processed:
      completed !== undefined || failed !== undefined ? Number(completed ?? 0) + Number(failed ?? 0) : undefined,
    failed: failed === undefined ? undefined : Number(failed),
    error: raw.error || raw.errors ? sanitizeDiagnostic(JSON.stringify(raw.error ?? raw.errors)) : undefined,
  };
}

async function consumeResult(group: CloudBatchGroup, taskIds: Set<string>, raw: Json) {
  const row = object(raw);
  const id = string(group.provider === "openai" ? row.custom_id : row.key);
  if (!id || !taskIds.has(id)) return b("unknownRequest");
  const task = getState().tasks.find((entry) => entry.id === id);
  if (!task || task.historyDeletedAt || task.status === "completed") return;
  const response = object(row.response);
  const failure =
    row.error || (group.provider === "openai" && Number(response.status_code) >= 400 ? response.body : undefined);
  if (failure) {
    await saveTask({
      ...task,
      status: "failed",
      error: sanitizeDiagnostic(JSON.stringify(failure)),
      awaitingResults: false,
    });
    return;
  }
  const body = group.provider === "openai" ? response.body : row.response;
  if (!body) return b("incomplete");
  let images;
  try {
    images = imageResults(group.provider === "openai" ? "images" : "gemini", body, task.draft);
  } catch (error) {
    return sanitizeDiagnostic(error);
  }
  if (!images.length) {
    await saveTask({ ...task, status: "failed", error: b("noImages"), awaitingResults: false });
    return;
  }
  await receive(task, images, true, responseMetadata(body));
}

async function retrieveGroup(batchId: string, group: CloudBatchGroup, finish: CloudBatchStatus) {
  const taskIds = new Set(group.taskIds);
  const stageImages = batchCombinations.some(
    (c) => c.model === group.model && c.provider === group.provider && c.stageImages,
  );
  let badRows = 0;
  let firstIssue: string | undefined;
  const invalidFiles = new Set<string>();
  await patchGroup(batchId, group.id, { status: "retrieving", error: undefined });
  for (const [index, fileId] of (group.outputFileIds ?? []).entries()) {
    const id = `${group.id}-output-${index}`;
    await native("batch_output_fetch", { id, provider: group.provider, fileId });
    let offset = 0;
    let row = 0;
    for (;;) {
      const next = await native<{ line: string | null; offset: number; staged?: string[] }>("batch_output_read", {
        id,
        offset,
        stageImages,
      });
      if (next.offset === offset) break;
      offset = next.offset;
      row++;
      if (next.line !== null && !next.line.trim()) continue;
      let value: Json | undefined;
      if (next.line !== null) {
        try {
          value = JSON.parse(next.line) as Json;
        } catch {
          // Continue from the next physical line of the file.
        }
      }
      const issue =
        value === undefined
          ? b("invalidResultRow")
          : await consumeResult(group, taskIds, value).finally(() => discardUnclaimed(next.staged));
      if (issue) {
        badRows++;
        firstIssue ??= `${fileId} #${row} · ${issue}`;
        invalidFiles.add(id);
      }
    }
  }
  const diagnostic = badRows ? `${b("skippedResultRows")} · ${badRows}\n${firstIssue}` : undefined;
  let incomplete = false;
  const tasks = getState().tasks.filter((task) => taskIds.has(task.id));
  for (const task of tasks) {
    if (task.results.some((result) => !result.assetId && result.url)) await downloadResults(structuredClone(task));
    else if (
      ["queued", "generating", "submitting", "submission-unknown", "retrieval-failed", "downloading"].includes(
        task.status,
      )
    ) {
      if (finish === "completed") {
        incomplete = true;
        continue;
      }
      await saveTask({
        ...task,
        status: finish === "cancelled" ? "cancelled" : "failed",
        error: group.error ?? b(finish as "failed" | "cancelled" | "expired"),
        awaitingResults: false,
      });
    }
  }
  if (incomplete) {
    if (invalidFiles.size) await native("batch_files_remove", { ids: [...invalidFiles] });
    throw new Error(diagnostic ? `${b("incomplete")}\n${diagnostic}` : b("incomplete"));
  }
  await patchGroup(batchId, group.id, { status: finish, error: diagnostic });
  if (
    getState()
      .tasks.filter((task) => taskIds.has(task.id))
      .every((task) => !["download-failed", "retrieval-failed"].includes(task.status))
  )
    await native("batch_files_remove", {
      ids: [group.id, ...(group.outputFileIds ?? []).map((_, index) => `${group.id}-output-${index}`)],
    }).catch(() => {});
}

async function checkGroup(batchId: string, group: CloudBatchGroup) {
  if (!group.remoteId) return;
  const response = await queryStatus(
    api(group, group.provider === "openai" ? `batches/${encodeURIComponent(group.remoteId)}` : group.remoteId),
  ).catch(async (error: unknown) => {
    await patchGroup(batchId, group.id, { statusCheckError: sanitizeDiagnostic(error) });
    throw error;
  });
  const snapshot = remoteSnapshot(group, response);
  await patchGroup(batchId, group.id, {
    ...snapshot,
    status: terminal.has(snapshot.status) ? "retrieving" : snapshot.status,
    lastCheckedAt: Date.now(),
    statusCheckError: undefined,
  });
  const current = { ...group, ...snapshot };
  if (terminal.has(snapshot.status)) await retrieveGroup(batchId, current, snapshot.status);
  else await groupTasks(current, "generating");
}

async function refreshGroup(batchId: string, group: CloudBatchGroup) {
  if (group.status === "submission-unknown") {
    await reconcile(batchId, group);
    group = groupById(batchId, group.id)!;
  }
  if (canRefreshGroup(group)) {
    await checkGroup(batchId, group);
  } else if (terminal.has(group.status)) {
    const pending = getState().tasks.filter((task) => task.cloudGroupId === group.id && needsBatchResults(task));
    if (pending.some((task) => !task.results.length)) await checkGroup(batchId, group);
    else for (const task of pending) await downloadResults(structuredClone(task));
  }
}

function runBatch(batchId: string, action: "submit" | "refresh" | "retry-submission"): Promise<void> {
  const existing = busy.get(batchId);
  if (existing) return existing;
  const operation = (async () => {
    const ids =
      getState()
        .batches.find((batch) => batch.id === batchId)
        ?.cloud?.groups.map((group) => group.id) ?? [];
    for (const id of ids) {
      const group = groupById(batchId, id)!;
      try {
        if (action === "refresh") await refreshGroup(batchId, group);
        else if (
          action === "submit" ? ["prepared", "uploading"].includes(group.status) : group.status === "submission-failed"
        )
          await submitGroup(batchId, group);
      } catch (error) {
        const latest = groupById(batchId, id)!;
        const message = sanitizeDiagnostic(error);
        if (action === "refresh" && remoteActive.has(latest.status)) {
          await patchGroup(batchId, id, { error: message });
          continue;
        }
        const status = ["submitting", "submission-unknown"].includes(latest.status)
          ? "submission-unknown"
          : !latest.remoteId && ["prepared", "uploading", "submission-failed"].includes(latest.status)
            ? "submission-failed"
            : "retrieval-failed";
        await patchGroup(batchId, id, { status, error: message });
        if (status === "retrieval-failed" && remoteTerminal.has(latest.remoteState ?? "")) {
          const taskIds = new Set(latest.taskIds);
          await mutateTasks((tasks) => ({
            tasks: tasks.map((task) =>
              taskIds.has(task.id) &&
              ["queued", "submitting", "submission-unknown", "generating", "downloading"].includes(task.status)
                ? { ...task, status: "retrieval-failed", error: message, updatedAt: Date.now() }
                : task,
            ),
            result: undefined,
          }));
        }
        if (status !== "retrieval-failed") await groupTasks(latest, status, message);
      }
    }
  })().finally(() => {
    busy.delete(batchId);
    updateState({ batches: [...getState().batches] });
  });
  busy.set(batchId, operation);
  updateState({ batches: [...getState().batches] });
  return operation;
}

export const resumeCloudBatch = (id: string) => runBatch(id, "refresh");
export const retryCloudSubmission = (id: string) => runBatch(id, "retry-submission");

export async function cancelCloudBatch(id: string) {
  if (busy.has(id)) return;
  const operation = (async () => {
    for (const source of getState().batches.find((batch) => batch.id === id)?.cloud?.groups ?? []) {
      if (["prepared", "submission-failed", "uploading"].includes(source.status)) {
        await patchGroup(id, source.id, { status: "cancelled" });
        await groupTasks(source, "cancelled");
      } else if (source.remoteId && remoteActive.has(source.status)) {
        await send(
          api(
            source,
            source.provider === "openai"
              ? `batches/${encodeURIComponent(source.remoteId)}/cancel`
              : `${source.remoteId}:cancel`,
            {},
          ),
        );
        await patchGroup(id, source.id, { status: "cancelling" });
      }
    }
  })().finally(() => {
    busy.delete(id);
    updateState({ batches: [...getState().batches] });
  });
  busy.set(id, operation);
  updateState({ batches: [...getState().batches] });
  return operation;
}

export async function resumeCloudJobs() {
  for (const batch of getState().batches) {
    if (!batch.cloud) continue;
    for (const group of batch.cloud.groups) {
      if (group.status === "submitting") {
        await patchGroup(batch.id, group.id, { status: "submission-unknown" });
        await groupTasks(group, "submission-unknown");
      }
    }
    if (batch.cloud.groups.some((group) => ["prepared", "uploading"].includes(group.status)))
      void runBatch(batch.id, "submit").catch(() => {});
  }
}

export function failedDrafts(batch: GenerationBatch, tasks: GenerationTask[]): BatchDraftItem[] {
  return (batch.cloud?.items ?? []).flatMap((item) => {
    const count = tasks.filter(
      (task) =>
        task.draftItemId === item.id && task.status === "failed" && groupById(batch.id, task.cloudGroupId!)?.remoteId,
    ).length;
    return count ? [{ ...item, draft: { ...item.draft, requestCount: count } }] : [];
  });
}

export async function deleteCloudBatch(id: string) {
  const batch = getState().batches.find((entry) => entry.id === id);
  if (!batch || !canDeleteCloudBatch(batch)) return;
  const { deleteHistory } = await import("../services/history");
  const result = await deleteHistory(batch.taskIds);
  if (result.skipped) return;
  await commit([{ collection: "batches", id }]);
  updateState({ batches: getState().batches.filter((entry) => entry.id !== id) });
  await native("batch_files_remove", {
    ids: batch.cloud!.groups.flatMap((group) => [
      group.id,
      ...(group.outputFileIds ?? []).map((_, index) => `${group.id}-output-${index}`),
    ]),
  });
}
