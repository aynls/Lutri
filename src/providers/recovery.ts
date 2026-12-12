import type { GenerationDraft, Json, Recovery, Parameters } from "../domain/types";
import { c } from "../create/messages";
import { request } from "../models/shared";
import type { CompiledRequest, ModelCombination } from "../models/types";
import { HttpError, object, ProviderTaskFailed, string } from "./transport";
import { imageResults, responseMetadata, type RemoteImage } from "./results";
import { runwareResponse } from "./runware";
import { comfyKlingRequest, klingOfficialSubmission, klingTaskResult } from "./kling";
import type { StatusQuery } from "./polling";

export function recoveryFrom(
  combination: ModelCombination,
  response: Json,
  taskId: string,
  submitUrl: string,
): Recovery | undefined {
  const data = object(response);
  if (combination.protocol === "bfl" && typeof data.id === "string")
    return { remoteId: data.id, statusUrl: string(data.polling_url) };
  if (combination.protocol === "fal" && typeof data.request_id === "string")
    return { remoteId: data.request_id, statusUrl: string(data.status_url), resultUrl: string(data.response_url) };
  if (combination.protocol === "runware") return { remoteId: taskId };
  if (combination.protocol === "kling") {
    if (combination.provider === "kling") return klingOfficialSubmission(response, submitUrl);
    if (typeof data.request_id === "string")
      return { remoteId: data.request_id, statusUrl: `${submitUrl}/${encodeURIComponent(data.request_id)}` };
  }
  if (combination.protocol === "interactions" && typeof data.id === "string")
    return {
      remoteId: data.id,
      statusUrl: `https://generativelanguage.googleapis.com/v1beta/interactions/${encodeURIComponent(data.id)}`,
    };
  if (combination.protocol === "ideogram" && typeof data.generation_id === "string")
    return { remoteId: data.generation_id, statusUrl: `https://api.ideogram.ai/v2/generations/${data.generation_id}` };
  return undefined;
}

export async function queryGenerationResult(
  combination: ModelCombination,
  recovery: Recovery,
  sendQuery: StatusQuery,
  draft?: GenerationDraft,
): Promise<{ done: boolean; images: RemoteImage[]; failures?: string[]; metadata?: Parameters }> {
  let query: CompiledRequest;
  if (combination.protocol === "runware") {
    query = request("runware", "https://api.runware.ai/v1", [{ taskType: "getResponse", taskUUID: recovery.remoteId }]);
  } else {
    const { statusUrl } = recovery;
    if (!statusUrl) throw new Error("Original task has no query URL");
    query =
      combination.protocol === "kling" && combination.provider === "comfy"
        ? comfyKlingRequest(statusUrl, null)
        : request(combination.provider, statusUrl, null);
    query.method = "GET";
    if (combination.protocol === "interactions") query.headers = { "Api-Revision": "2026-05-20" };
    delete query.body;
  }
  let response: Json;
  try {
    response = await sendQuery(query);
  } catch (error) {
    if (
      combination.protocol === "bfl" &&
      error instanceof HttpError &&
      ["Error", "Failed", "Request Moderated", "Content Moderated"].includes(error.providerStatus ?? "")
    )
      throw new ProviderTaskFailed(error.message);
    if (combination.protocol === "bfl" && error instanceof HttpError && error.providerStatus === "Task not found")
      throw new Error(error.message);
    throw error;
  }
  const data = object(response);
  const status = string(data.status);
  if (status && ["failed", "error", "cancelled", "canceled"].includes(status.toLowerCase()))
    throw new ProviderTaskFailed(
      combination.protocol === "interactions" ? string(object(data.error).message) || status : JSON.stringify(response),
    );
  if (combination.protocol === "bfl") {
    if (["Pending", "Reasoning", "Generating"].includes(status ?? "")) return { done: false, images: [] };
    if (status === "Request Moderated" || status === "Content Moderated") throw new ProviderTaskFailed(status);
    if (status !== "Ready") throw new Error(status ?? JSON.stringify(response));
  }
  if (combination.protocol === "fal") {
    if (status === "IN_QUEUE" || status === "IN_PROGRESS") return { done: false, images: [] };
    const resultUrl = string(data.response_url) ?? recovery.resultUrl;
    if (status === "COMPLETED" && (data.error || data.error_type))
      throw new ProviderTaskFailed(JSON.stringify(response));
    if (status !== "COMPLETED" || !resultUrl) throw new Error(JSON.stringify(response));
    const query = request("fal", resultUrl, null);
    query.method = "GET";
    delete query.body;
    response = await sendQuery(query);
  }
  if (combination.protocol === "runware") return runwareResponse(response, recovery.remoteId, "poll");
  if (combination.protocol === "kling")
    return klingTaskResult(response, combination.provider === "kling" ? recovery.remoteId : undefined);
  if (data.errors) throw new Error(JSON.stringify(data.errors));
  const images = imageResults(combination.protocol, response, draft);
  if (!images.length && combination.protocol === "fal") throw new ProviderTaskFailed(c("noImages"));
  if (!images.length && (combination.protocol === "bfl" || status === "completed"))
    throw new Error("The original task completed without an image.");
  return { done: images.length > 0, images, metadata: responseMetadata(response) };
}
