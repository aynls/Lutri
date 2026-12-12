import type {
  GalleryEntry,
  GenerationBatch,
  GenerationDraft,
  GenerationResult,
  GenerationTask,
  Parameters,
} from "../domain/types";
import { c } from "../create/messages";
import { t } from "../i18n";
import { regionsWithoutReferences } from "../domain/references";
import { validateDraft } from "../models/validateDraft";
import { combinationById } from "../models";
import { maxRequestCount, values } from "../models/shared";
import {
  HttpError,
  ProviderTaskFailed,
  array,
  object,
  retryAfterTime,
  send,
  discardUnclaimed,
} from "../providers/transport";
import { imageResults, responseMetadata, type RemoteImage } from "../providers/results";
import { queryGenerationResult, recoveryFrom } from "../providers/recovery";
import { newPollingWindow, pollUntilComplete, PollingTimeoutError } from "../providers/polling";
import type { ModelCombination } from "../models/types";
import { runwareResponse } from "../providers/runware";
import { KlingSubmissionRejected } from "../providers/kling";
import { assetData, assetExists, downloadAsset, native } from "./native";
import { changeFeed, getState, refreshGallery, saveTask, updateState, mutateTasks } from "./store";
import { prepareCompileContext } from "../create/prepareInputs";
import { resolveParameterAssets, storeParameterAssets, parameterAssetIds } from "./parameterAssets";
import { sanitizeDiagnostic } from "../providers/diagnostics";
import { deletingTaskIds } from "./taskLocks";
import { submittedPrompt } from "../providers/submittedPrompt";
import { editTargetId, orderedCreationDraft, validateCreation } from "../models/creation";
import { resolveOutputs, type OutputOptions } from "./outputs";
import { fullCanvasResult, validateLayerSources } from "../providers/layers";

const running = new Set<string>();
const providerBlockedUntil = new Map<string, number>();
type TaskExecution = "submit" | "restore" | "retrieve";
const waiting = new Map<
  string,
  { action: TaskExecution; resolve: () => void; reject: (reason: unknown) => void; promise: Promise<void> }
>();
let wake: ReturnType<typeof setTimeout> | undefined;
let submissions: Promise<unknown> = Promise.resolve();

async function validateLayerDirectory(draft: GenerationDraft) {
  if (draft.parameters.layer_decomposition !== true) return;
  if (typeof draft.layerOutputDirectory !== "string" || !draft.layerOutputDirectory.trim())
    throw new Error(c("layerDirectoryRequired"));
  if (!(await native<boolean>("layer_directory_available", { directory: draft.layerOutputDirectory })))
    throw new Error(c("layerDirectoryUnavailable"));
}

async function stageImage(image: RemoteImage): Promise<RemoteImage> {
  const staged = new Map<string, string>();
  const stage = async (url: string | undefined) => {
    if (!url?.startsWith("data:")) return url;
    if (!staged.has(url)) staged.set(url, await native<string>("result_stage", { dataUrl: url }));
    return staged.get(url)!;
  };
  const url = await stage(image.url);
  const layerSources = [];
  for (const source of image.layerSources ?? []) layerSources.push({ ...source, url: (await stage(source.url))! });
  return { ...image, url, ...(image.layerSources ? { layerSources } : {}) };
}

function layerError(error: unknown) {
  const messages = {
    layer_directory_unavailable: "layerDirectoryUnavailable",
    layer_output_conflict: "layerOutputConflict",
    invalid_layer_result: "invalidLayerResult",
    invalid_layer_bounds: "invalidLayerBounds",
    psd_size_limit: "psdSizeLimit",
  } as const;
  const key = messages[String(error) as keyof typeof messages];
  return key ? c(key) : sanitizeDiagnostic(error);
}

export function submitBatch(
  draft: GenerationDraft,
  origin: "manual" | "mcp" = "manual",
  options: OutputOptions = {},
  mcpRequest?: GenerationBatch["mcpRequest"],
): Promise<GenerationBatch> {
  const snapshot = structuredClone(draft);
  try {
    const output = resolveOutputs("generation", options);
    snapshot.outputDirectory = output.directory;
  } catch (error) {
    return Promise.reject(error);
  }
  const result = submissions.catch(() => {}).then(() => createBatch(snapshot, origin, mcpRequest));
  submissions = result;
  return result;
}

async function createBatch(
  draft: GenerationDraft,
  origin: "manual" | "mcp" = "manual",
  mcpRequest?: GenerationBatch["mcpRequest"],
) {
  const combination = combinationById(draft.combinationId);
  const errors = validateDraft(draft, maxRequestCount(getState().preferences));
  if (!draft.prompt.trim() && !draft.parameters.layer_decomposition && !draft.parameters.structured_prompt)
    errors.push("prompt");
  if (errors.length) throw new Error(errors.join("\n"));
  await validateLayerDirectory(draft);
  if (!(await native<boolean>("credential_present", { provider: combination.provider })))
    throw new Error(`${combination.provider}: API key`);
  draft.parameters = (await storeParameterAssets(draft.parameters)) as Parameters;
  await native("assets_publish", {
    ids: [...draft.references.map((reference) => reference.assetId), ...parameterAssetIds(draft.parameters)],
  });
  const now = Date.now();
  const batch: GenerationBatch = { id: crypto.randomUUID(), createdAt: now, origin, taskIds: [], mcpRequest };
  const tasks: GenerationTask[] = Array.from({ length: draft.requestCount }, (_, requestIndex) => ({
    id: crypto.randomUUID(),
    batchId: batch.id,
    requestIndex,
    createdAt: now,
    updatedAt: now,
    draft: structuredClone(draft),
    status: "queued",
    feedPublishedThrough: combination.outputCount(draft.parameters, draft.prompt) - 1,
    results: [],
  }));
  batch.taskIds = tasks.map((task) => task.id);
  const slots = tasks.flatMap((task) =>
    Array.from({ length: combination.outputCount(draft.parameters, draft.prompt) }, (_, resultIndex) => ({
      id: crypto.randomUUID(),
      taskId: task.id,
      resultIndex,
    })),
  );
  await changeFeed(
    (feed) => [...slots, ...feed],
    [
      { collection: "batches", id: batch.id, value: batch },
      ...tasks.map((task) => ({ collection: "tasks", id: task.id, value: task })),
    ],
  );
  updateState({ batches: [batch, ...getState().batches], tasks: [...tasks, ...getState().tasks] });
  void refreshGallery().catch(() => {});
  for (const task of tasks) void execute(task.id, "submit").catch(() => {});
  return batch;
}

export async function receive(
  currentTask: GenerationTask,
  images: RemoteImage[],
  complete = true,
  metadata?: Parameters,
  failures?: string[],
): Promise<void> {
  const combination = combinationById(currentTask.draft.combinationId);
  if (!complete && combination.deferPartialResults?.(currentTask.draft.parameters)) return;
  if (complete && combination.layerDecomposition?.fullCanvas && currentTask.draft.parameters.layer_decomposition)
    images = fullCanvasResult(images);
  const task = structuredClone(currentTask);
  if (complete && task.draft.parameters.layer_decomposition === true && !images.length && !failures?.length)
    throw new Error(c("invalidLayerResult"));
  task.awaitingResults = !complete;
  const previousResults = [...task.results];
  const remainingFailures = failures?.map(sanitizeDiagnostic);
  if (remainingFailures) {
    task.results = task.results.filter((result) => {
      if (!result.remoteId?.startsWith("runware:error:")) return true;
      const index = remainingFailures.indexOf(result.error ?? "");
      if (index < 0) return false;
      remainingFailures.splice(index, 1);
      return true;
    });
  }
  const removedCount = previousResults.length - task.results.length;
  for (const [index, received] of images.entries()) {
    const image =
      task.draft.parameters.layer_decomposition === true && !received.layerSources && !received.error
        ? { ...received, url: undefined, error: c("invalidLayerResult") }
        : received;
    if (!complete && (image.layerSources || task.draft.parameters.layer_decomposition === true)) continue;
    const remoteId = image.remoteId ?? `result:${index}`;
    const existing = task.results.find((result) => result.remoteId === remoteId);
    if (existing) {
      // A later snapshot may renew an expiring result URL.
      if (!existing.assetId && image.url && !image.url.startsWith("data:") && !image.layerSources) {
        existing.url = image.url;
        existing.mediaType = image.mediaType ?? existing.mediaType;
      }
      continue;
    }
    const staged = await stageImage(image);
    task.results.push({
      id: crypto.randomUUID(),
      remoteId,
      index: task.results.length,
      url: staged.url,
      layerSources: staged.layerSources,
      ...(staged.layerSources ? { layerDelivery: { status: "pending" as const } } : {}),
      mediaType: image.mediaType,
      status: image.error ? ("failed" as const) : ("pending" as const),
      error: image.error ? sanitizeDiagnostic(image.error) : undefined,
      metadata: image.metadata,
    });
  }
  for (const error of remainingFailures ?? []) {
    const id = crypto.randomUUID();
    task.results.push({ id, remoteId: `runware:error:${id}`, index: task.results.length, status: "failed", error });
  }
  task.results.forEach((result, index) => {
    result.index = index;
  });
  task.status = "downloading";
  const publishedThrough =
    (task.feedPublishedThrough ?? combination.outputCount(task.draft.parameters, task.draft.prompt) - 1) - removedCount;
  task.feedPublishedThrough = Math.max(publishedThrough, task.results.length - 1);
  if (metadata) {
    const known = new Map<string, string>();
    for (const [index, image] of images.entries()) {
      const result = task.results.find((result) => result.remoteId === (image.remoteId ?? `result:${index}`));
      if (result && image.url) known.set(image.url, result.id);
    }
    if (metadata.conversations) {
      for (const reference of task.draft.references) {
        if (await assetExists(reference.assetId)) known.set(await assetData(reference.assetId), reference.assetId);
      }
    }
    task.metadata = { ...task.metadata, ...((await storeParameterAssets(metadata, "", known)) as Parameters) };
  }
  // Publish extra results only if the user has retained at least one slot for this task.
  if (task.cloudGroupId) await saveTask(task);
  else
    await changeFeed(
      (feed) => {
        const current = feed.filter((slot) => slot.taskId === task.id);
        if (!current.length) return feed;
        // Keep cards attached to the same successful result when an anonymous error
        // disappears from a newer snapshot. Shift only unfilled placeholders.
        const indices = new Map(task.results.map((result) => [result.id, result.index]));
        const retained = current.flatMap((slot) => {
          const previous = previousResults[slot.resultIndex];
          const index = previous ? indices.get(previous.id) : slot.resultIndex - removedCount;
          if (index === undefined || (complete && index >= task.results.length)) return [];
          return [{ ...slot, resultIndex: index }];
        });
        const extra = task.results
          .filter((result) => result.index > publishedThrough)
          .map((result) => ({ id: crypto.randomUUID(), taskId: task.id, resultIndex: result.index }));
        const first = feed.indexOf(current[0]);
        return [
          ...feed.slice(0, first),
          ...retained,
          ...extra,
          ...feed.slice(first).filter((slot) => slot.taskId !== task.id),
        ];
      },
      [],
      task,
    );
  Object.assign(currentTask, task);
  await downloadResults(currentTask);
}

export async function downloadResults(task: GenerationTask) {
  for (const result of task.results) {
    if ((result.assetId && !result.layerSources) || (!result.url && !result.layerSources)) continue;
    result.status = "downloading";
    await saveTask({ ...task, results: [...task.results] });
    try {
      const layerSources = result.layerSources;
      const combination = combinationById(task.draft.combinationId);
      let asset: GalleryEntry;
      if (layerSources) {
        const parameters = values(combination.fields, task.draft);
        const maxLayers = Math.min(
          combination.layerDecomposition?.maxLayers ?? 0,
          Number(
            parameters.max_layers ??
              combination.fields.find((field) => field.key === "max_layers")?.default ??
              combination.layerDecomposition?.maxLayers ??
              0,
          ),
        );
        const invalid = validateLayerSources(layerSources, maxLayers);
        if (invalid) throw invalid;
        const saved = await native<{ asset: GalleryEntry; delivery: NonNullable<GenerationResult["layerDelivery"]> }>(
          "layer_result_save",
          {
            directory: task.draft.layerOutputDirectory ?? "",
            resultId: result.id,
            sources: layerSources,
            maxLayers,
            fullCanvas: combination.layerDecomposition?.fullCanvas === true,
          },
        );
        asset = saved.asset;
        result.layerDelivery = saved.delivery;
        if (result.layerDelivery.error) result.layerDelivery.error = layerError(result.layerDelivery.error);
      } else asset = await downloadAsset(result.url!, result.id);
      result.assetId = asset.asset.id;
      result.mediaType = asset.asset.mediaType;
      result.status = "saved";
      delete result.error;
      if (layerSources && result.layerDelivery?.status === "completed") {
        const urls = [result.url, ...layerSources.map((source) => source.url)].filter((url) =>
          url?.startsWith("staged:"),
        );
        urls.push(`staged-layers:${result.id}`);
        delete result.layerSources;
        delete result.url;
        await saveTask({ ...task, results: [...task.results] });
        await native("result_discard", { urls: [...new Set(urls)] }).catch(() => {});
      }
      try {
        await native("asset_provenance", {
          id: asset.asset.id,
          provenance: { kind: "generation", model: combination.model, provider: combination.provider, taskId: task.id },
        });
      } catch (error) {
        result.metadata = { ...result.metadata, provenance_error: sanitizeDiagnostic(error) };
      }
      try {
        if (task.draft.outputDirectory)
          await native("asset_auto_export", { id: asset.asset.id, directory: task.draft.outputDirectory });
        delete result.exportError;
      } catch (error) {
        result.exportError = sanitizeDiagnostic(error);
      }
      try {
        await refreshGallery([asset.asset.id]);
      } catch (error) {
        result.metadata = { ...result.metadata, gallery_refresh_error: sanitizeDiagnostic(error) };
      }
    } catch (error) {
      result.status = result.assetId ? "saved" : "failed";
      result.error = result.layerSources ? layerError(error) : sanitizeDiagnostic(error);
      if (result.layerSources)
        result.layerDelivery = { ...result.layerDelivery, status: "failed", error: result.error };
    }
    await saveTask({ ...task, results: [...task.results] });
  }
  task.status = task.awaitingResults
    ? "generating"
    : task.results.every(
          (result) =>
            result.status === "saved" && (!result.layerDelivery || result.layerDelivery.status === "completed"),
        )
      ? "completed"
      : task.results.some((result) => result.layerSources || (result.url && !result.assetId))
        ? "download-failed"
        : "failed";
  task.updatedAt = Date.now();
  await saveTask({ ...task });
}

const needsResubmission = (task: GenerationTask) =>
  task.status === "submission-failed" || (task.status === "submission-unknown" && !task.recovery);

export function taskRetryAction(task: GenerationTask): "submit" | "retrieve" | undefined {
  if (task.cloudGroupId) return;
  if (needsResubmission(task)) return "submit";
  if (["submission-unknown", "retrieval-failed", "download-failed"].includes(task.status)) return "retrieve";
}

export function retryTask(id: string, action: "submit" | "retrieve"): Promise<void> {
  const task = getState().tasks.find((entry) => entry.id === id);
  if (!task || taskRetryAction(task) !== action) return Promise.resolve();
  return execute(id, action);
}

/** Deduplicate tasks and respect provider cooldowns without limiting concurrency. */
export function execute(id: string, action: TaskExecution = "retrieve"): Promise<void> {
  if (deletingTaskIds.has(id)) return Promise.resolve();
  const existing = waiting.get(id);
  if (existing) return existing.promise;
  const task = getState().tasks.find((entry) => entry.id === id);
  if (task?.cloudGroupId)
    return import("../batch/service").then(({ resumeCloudBatch }) => resumeCloudBatch(task.batchId));
  if (!task || ["cancelled", "completed", "failed"].includes(task.status)) return Promise.resolve();
  if (task.historyDeletedAt && !getState().feed.some((slot) => slot.taskId === id)) return Promise.resolve();
  // Submitting requires the initial queue or an explicit desktop retry.
  if (task.status === "queued" && action !== "submit") return Promise.resolve();
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  waiting.set(id, { action, resolve, reject, promise });
  pump();
  updateState({ tasks: [...getState().tasks] });
  return promise;
}
export const isTaskScheduled = (id: string) => waiting.has(id);

function pump() {
  if (wake) clearTimeout(wake);
  let nextWake = Infinity;
  for (const [id, entry] of waiting) {
    if (running.has(id)) continue;
    const task = getState().tasks.find((value) => value.id === id);
    if (!task || task.status === "cancelled" || task.status === "completed") {
      waiting.delete(id);
      entry.resolve();
      continue;
    }
    if (entry.action === "submit") {
      const provider = combinationById(task.draft.combinationId).provider;
      const delay = (providerBlockedUntil.get(provider) ?? 0) - Date.now();
      if (delay > 0) {
        nextWake = Math.min(nextWake, delay);
        continue;
      }
    }
    running.add(id);
    void runTask(id, entry.action)
      .then(entry.resolve, entry.reject)
      .finally(() => {
        waiting.delete(id);
        running.delete(id);
        pump();
        updateState({ tasks: [...getState().tasks] });
      });
  }
  if (Number.isFinite(nextWake)) wake = setTimeout(pump, Math.min(2_147_483_647, Math.max(1, nextWake)));
}

export async function cancelBatch(batchId: string): Promise<number> {
  const count = await mutateTasks((tasks) => {
    let count = 0;
    return {
      tasks: tasks.map((task) => {
        if (task.cloudGroupId || task.batchId !== batchId || task.status !== "queued") return task;
        count++;
        return { ...task, status: "cancelled" as const, updatedAt: Date.now() };
      }),
      result: count,
    };
  });
  pump();
  return count;
}
export const cancelBatchQueued = cancelBatch;

export async function retryResultExport(taskId: string, resultId: string) {
  const saved = getState().tasks.find((task) => task.id === taskId);
  const result = saved?.results.find((entry) => entry.id === resultId);
  if (!result?.assetId) return;
  let error: string | undefined;
  try {
    if (!saved?.draft.outputDirectory) throw new Error(t("saveDirectoryRequired"));
    await native("asset_auto_export", { id: result.assetId, directory: saved.draft.outputDirectory });
  } catch (value) {
    error = sanitizeDiagnostic(value);
  }
  await mutateTasks((tasks) => ({
    tasks: tasks.map((task) =>
      task.id === taskId
        ? {
            ...task,
            results: task.results.map((entry) => (entry.id === resultId ? { ...entry, exportError: error } : entry)),
          }
        : task,
    ),
    result: undefined,
  }));
}

async function queryTask(
  task: GenerationTask,
  combination: ModelCombination,
  consume: (result: Awaited<ReturnType<typeof queryGenerationResult>>) => Promise<boolean>,
  staged?: string[],
): Promise<void> {
  const { recovery, polling } = task;
  if (!recovery || !polling) throw new Error("Original task cannot be queried; no new request was sent.");
  await pollUntilComplete(
    polling,
    async (query) => consume(await queryGenerationResult(combination, recovery, query)),
    async (retryAfterAt) => {
      task.polling = { ...polling, retryAfterAt };
      await saveTask({ ...task });
    },
    staged,
  );
}

async function runTask(id: string, action: TaskExecution) {
  const saved = getState().tasks.find((task) => task.id === id);
  if (!saved) return;
  const task = structuredClone(saved),
    combination = combinationById(task.draft.combinationId);
  const staged: string[] | undefined = combination.stageImages ? [] : undefined;
  try {
    delete task.error;
    delete task.httpStatus;
    if (task.results.some((result) => result.url || result.layerSources || result.assetId) && !task.awaitingResults) {
      await downloadResults(task);
      if (task.status === "download-failed" && task.recovery && task.results.some((result) => !result.assetId)) {
        task.polling = newPollingWindow(task.polling);
        await saveTask({ ...task });
        await queryTask(
          task,
          combination,
          async (refreshed) => {
            if (!refreshed.done) return true;
            const images =
              combination.layerDecomposition?.fullCanvas && task.draft.parameters.layer_decomposition
                ? fullCanvasResult(refreshed.images)
                : refreshed.images;
            for (const result of task.results) {
              const remote = images.find((image, index) => (image.remoteId ?? `result:${index}`) === result.remoteId);
              if (!result.assetId && remote && (remote.url || remote.layerSources)) {
                const previous = [result.url, ...(result.layerSources ?? []).map((source) => source.url)].filter(
                  (url): url is string => !!url?.startsWith("staged:"),
                );
                const staged = await stageImage(remote);
                result.url = staged.url;
                result.layerSources = staged.layerSources;
                await saveTask({ ...task, results: [...task.results] });
                if (previous.length) await native("result_discard", { urls: [...new Set(previous)] }).catch(() => {});
              }
            }
            await receive(task, refreshed.images, true, refreshed.metadata, refreshed.failures);
            return true;
          },
          staged,
        );
      }
      return;
    }
    if (action === "submit" && (task.status === "queued" || needsResubmission(task))) {
      const submissionId = task.status === "queued" ? task.id : crypto.randomUUID();
      await validateLayerDirectory(task.draft);
      const available = await Promise.all(
        task.draft.references.map(async (reference) => ({ reference, exists: await assetExists(reference.assetId) })),
      );
      const references = available.filter((item) => item.exists).map((item) => item.reference);
      const missingIds = new Set(available.filter((item) => !item.exists).map((item) => item.reference.id));
      // Only the desktop submission flow can confirm proceeding with missing references.
      if (missingIds.size && getState().batches.find((batch) => batch.id === task.batchId)?.origin === "mcp")
        throw new Error(`${t("missing")}: ${[...missingIds].join(", ")}`);
      const sourceId = editTargetId(task.draft, combination);
      if (sourceId && missingIds.has(sourceId)) throw new Error(c("chooseEditTarget"));
      const executionDraft = {
        ...task.draft,
        parameters: (await resolveParameterAssets(task.draft.parameters)) as Parameters,
        references,
        regions: regionsWithoutReferences(task.draft.regions, missingIds),
        mask: task.draft.mask && missingIds.has(task.draft.mask.referenceId) ? undefined : task.draft.mask,
      };
      const creationErrors = validateCreation(executionDraft, combination);
      if (
        executionDraft.parameters.layer_decomposition === true ||
        executionDraft.parameters.object_segmentation === true
      )
        creationErrors.push(...validateDraft(executionDraft, maxRequestCount(getState().preferences)));
      if (creationErrors.length) throw new Error(creationErrors.join("\n"));
      if (
        executionDraft.mask &&
        orderedCreationDraft(executionDraft, combination).references[0]?.id !== executionDraft.mask.referenceId
      )
        throw new Error("Mask must be bound to the first input image.");
      const context = await prepareCompileContext(
        executionDraft,
        combination,
        submissionId,
        getState().preferences.providers[combination.provider],
      );
      const compiled = combination.compile(context);
      task.compiledPrompt = submittedPrompt(compiled);
      task.submittedAt = Date.now();
      task.status = "submitting";
      task.recovery = combination.initialRecovery?.(submissionId, compiled.url);
      delete task.polling;
      const claimed = await mutateTasks((tasks) => {
        const current = tasks.find((value) => value.id === task.id);
        if (current?.status !== saved.status) return { tasks, result: false };
        return { tasks: tasks.map((value) => (value.id === task.id ? structuredClone(task) : value)), result: true };
      });
      if (!claimed) return;
      let response;
      try {
        response = await send(compiled, staged);
        task.recovery = recoveryFrom(combination, response, submissionId, compiled.url);
      } catch (error) {
        if (error instanceof HttpError) {
          task.httpStatus = error.status;
          if (error.status === 429) {
            const now = Date.now();
            const until = retryAfterTime(error.retryAfter, now) ?? now + 5_000;
            providerBlockedUntil.set(
              combination.provider,
              Math.max(providerBlockedUntil.get(combination.provider) ?? 0, until),
            );
          }
        }
        const rejected =
          error instanceof KlingSubmissionRejected ||
          (error instanceof HttpError && error.status >= 400 && error.status < 500 && error.status !== 408);
        if (combination.provider === "kling" && task.recovery && !rejected) {
          task.status = "submission-unknown";
        } else {
          delete task.recovery;
          task.status = "submission-failed";
        }
        throw error;
      }
      task.providerTaskId = task.recovery?.remoteId ?? providerId(response);
      task.awaitingResults = !!task.recovery;
      if (task.recovery) task.polling = newPollingWindow();
      const { conversations: _conversations, ...metadata } = responseMetadata(response);
      task.metadata = { ...task.metadata, ...metadata };
      task.status = "generating";
      await saveTask({ ...task });
      if (combination.protocol === "runware") {
        const body = object(response);
        if (
          body.error ||
          (!array(body.data).length &&
            array(body.errors).length > 0 &&
            !array(body.errors).some((entry) => object(entry).taskUUID === submissionId))
        ) {
          delete task.recovery;
          delete task.providerTaskId;
          delete task.polling;
        }
        const result = runwareResponse(response, submissionId, "submit");
        await receive(task, result.images, result.done, result.metadata, result.failures);
        if (result.done) return;
      } else {
        const results = imageResults(combination.protocol, response);
        if (results.length) {
          await receive(task, results, true, responseMetadata(response));
          return;
        }
      }
    }
    if (!task.recovery) throw new Error("Original task cannot be queried; no new request was sent.");
    if (action === "retrieve" || !task.polling) task.polling = newPollingWindow(task.polling);
    task.awaitingResults = true;
    task.status = "generating";
    await saveTask({ ...task });
    await queryTask(
      task,
      combination,
      async (result) => {
        const hasFailureChanges =
          result.failures !== undefined && (result.failures.length > 0 || task.results.length > 0);
        if (result.done || result.images.length || hasFailureChanges)
          await receive(task, result.images, result.done, result.metadata, result.failures);
        return result.done;
      },
      staged,
    );
  } catch (error) {
    if (getState().tasks.find((entry) => entry.id === id)?.status === "cancelled") return;
    if (error instanceof HttpError) task.httpStatus = error.status;
    if (error instanceof ProviderTaskFailed) {
      task.awaitingResults = false;
      task.status = task.results.some((result) => result.layerSources || (result.url && !result.assetId))
        ? "download-failed"
        : "failed";
      delete task.recovery;
      delete task.polling;
    } else if (error instanceof PollingTimeoutError) task.status = "retrieval-failed";
    else if (action !== "submit" && saved.status === "submission-unknown" && !task.results.length)
      task.status = "submission-unknown";
    else if (!["submission-unknown", "submission-failed", "failed"].includes(task.status))
      task.status =
        task.awaitingResults && task.recovery
          ? "retrieval-failed"
          : task.results.some((result) => (result.url || result.layerSources) && !result.assetId)
            ? "download-failed"
            : "failed";
    task.error = error instanceof PollingTimeoutError ? t("retrievalTimeout") : sanitizeDiagnostic(error);
    task.updatedAt = Date.now();
    await saveTask({ ...task });
  } finally {
    await discardUnclaimed(staged);
  }
}

function providerId(response: import("../domain/types").Json): string | undefined {
  if (!response || typeof response !== "object" || Array.isArray(response)) return undefined;
  for (const key of ["id", "request_id", "generation_id", "responseId"])
    if (typeof response[key] === "string") return response[key];
  return undefined;
}

export async function resumeTasks() {
  for (const saved of getState().tasks) {
    if (saved.cloudGroupId) continue;
    if (saved.status === "submitting") await saveTask({ ...saved, status: "submission-unknown" });
    else if (saved.status === "queued") void execute(saved.id, "submit").catch(() => {});
    else if (saved.status === "generating" || saved.status === "downloading")
      void execute(saved.id, "restore").catch(() => {});
  }
  const { resumeCloudJobs } = await import("../batch/service");
  await resumeCloudJobs();
}
