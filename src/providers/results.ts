import type { GenerationDraft, Json, LayerSource, Parameters } from "../domain/types";
import { c } from "../create/messages";
import { label, localize } from "../i18n";
import { activeImageTask, outputsPerRequest } from "../models/creation";
import type { ModelCombination, Protocol } from "../models/types";
import { array, object, ProviderTaskFailed, string } from "./transport";
import { fullCanvasResult, layerSource } from "./layers";
import { resultMediaType, resultUrl } from "./media";
import { imageMediaType, imageSourceMediaType } from "../domain/media";

export interface RemoteImage {
  remoteId?: string;
  url?: string;
  mediaType?: string;
  error?: string;
  metadata?: Parameters;
  layerSources?: LayerSource[];
}

export function responseMetadata(raw: Json): Parameters {
  const body = object(raw);
  return Object.fromEntries(
    [
      "id",
      "request_id",
      "generation_id",
      "responseId",
      "style_id",
      "description",
      "grounding_metadata",
      "usage",
      "svg_usage",
      "usageMetadata",
      "metrics",
      "seed",
      "conversations",
    ].flatMap((key) => (body[key] === undefined ? [] : [[key, body[key]]])),
  );
}

export function imageResults(protocol: Protocol, raw: Json, draft?: GenerationDraft): RemoteImage[] {
  const result = object(raw);
  const status = protocol === "interactions" ? string(result.status) : undefined;
  // Steps may already contain images while the interaction is still running.
  if (status === "in_progress") return [];
  if (status && ["failed", "cancelled", "canceled", "error"].includes(status))
    throw new ProviderTaskFailed(string(object(result.error).message) || status);
  let images = parseImages(protocol, raw);
  if (draft?.parameters.svg_layering) images = svgResult(protocol, result, images);
  if (status && ["incomplete", "requires_action", "requires_continuation"].includes(status))
    return [...images, { error: `${c("incompleteImages")} (${status})` }];
  if (!images.length && status === "completed") return [{ error: c("noImages") }];
  if (!images.length && protocol === "gemini") {
    const reason =
      string(object(result.promptFeedback).blockReason) ?? string(object(array(result.candidates)[0]).finishReason);
    if (reason) return [{ error: reason === "STOP" ? c("noImages") : `${c("noImages")} (${reason})` }];
  }
  return images;
}

/** Only apply after the provider has finished returning the entire set. */
export function finalTaskResults(
  combination: ModelCombination,
  draft: GenerationDraft,
  images: RemoteImage[],
): RemoteImage[] {
  if (combination.layerDecomposition?.fullCanvas && draft.parameters.layer_decomposition)
    return fullCanvasResult(images, combination.layerDecomposition.layerNames?.(draft));
  const task = activeImageTask(draft, combination);
  if (
    !task ||
    (!task.perImage && task.field !== "object_segmentation") ||
    !images.length ||
    images.some((image) => image.error)
  )
    return images;
  const expected = outputsPerRequest(draft, combination);
  if (images.length >= expected) return images;
  return [...images, { error: `${c("incompleteImages")} (${images.length}/${expected})` }];
}

function svgResult(protocol: Protocol, result: Parameters, images: RemoteImage[]): RemoteImage[] {
  const mediaType = "image/svg+xml";
  if (protocol === "fal") {
    const url = string(object(result.svg).url);
    if (url) return [{ url, mediaType }];
  }
  // A raster render belongs to the SVG. It isn't another generated asset.
  const documents = images.filter((image) => image.mediaType === mediaType);
  if (documents.length) return documents.slice(-1);
  if (protocol === "gemini") {
    // Comfy also exposes intermediate vector passes as media tool calls.
    const parts = array(result.candidates).flatMap((candidate) => array(object(object(candidate).content).parts));
    for (const part of parts.reverse()) {
      if (object(part).thought === true) continue;
      const code = string(object(object(object(part).toolCall).args).svg_code);
      if (!code || !/<svg[\s>]/i.test(code)) continue;
      const bytes = new TextEncoder().encode(code);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return [{ url: `data:${mediaType};base64,${btoa(binary)}`, mediaType }];
    }
  }
  if (images.length || result.preview_image)
    return [{ error: localize(label("No SVG returned", "未返回 SVG 原件", "SVG が返されませんでした")) }];
  return [];
}

function parseImages(protocol: Protocol, raw: Json): RemoteImage[] {
  const result = object(raw);
  if (result.error) throw new Error(JSON.stringify(result.error));
  const data = array(result.data);
  const separated =
    protocol === "fal"
      ? array(result.layers)
      : protocol === "images" &&
          data.some((item) => {
            const image = object(item);
            return image.z_index !== undefined || object(image.layer).z_index !== undefined;
          })
        ? data
        : [];
  if (separated.length) {
    const sources = separated.map((item) => layerSource(item));
    const base = sources.find((source) => source.zIndex === 0);
    return [{ remoteId: "layers:0", url: base?.url, mediaType: "image/png", layerSources: sources }];
  }
  if (protocol === "bfl") {
    const sample = string(object(result.result).sample);
    return sample ? [{ url: sample, mediaType: imageSourceMediaType(sample) }] : [];
  }
  if (protocol === "fal") {
    const images = Array.isArray(result.images) ? result.images : result.image ? [result.image] : [];
    return images.map((item) => {
      const url = string(object(item).url);
      return url ? { url, mediaType: resultMediaType(object(item)) } : { error: c("noImages") };
    });
  }
  if (protocol === "qwen")
    return array(object(result.output).choices).flatMap((choice) =>
      array(object(object(choice).message).content).flatMap((part) => {
        const url = string(object(part).image);
        return url ? [{ url, mediaType: imageSourceMediaType(url) }] : [];
      }),
    );
  if (protocol === "gemini")
    return array(result.candidates).flatMap((candidate) =>
      array(object(object(candidate).content).parts).flatMap((part) => {
        const value = object(part),
          inline = object(value.inlineData);
        if (value.thought === true) return [];
        const data = string(inline.data),
          mime = imageMediaType(string(inline.mimeType) ?? string(object(value.fileData).mimeType));
        const url = data
          ? `data:${mime ?? "application/octet-stream"};base64,${data}`
          : string(object(value.fileData).fileUri);
        return url ? [{ url, mediaType: mime ?? imageSourceMediaType(url) }] : [];
      }),
    );
  if (protocol === "interactions")
    return array(result.steps)
      .filter((step) => object(step).type === "model_output")
      .flatMap((step) => array(object(step).content))
      .flatMap((part) => {
        const value = object(part);
        if (value.type !== "image") return [];
        const data = string(value.data),
          mime = imageMediaType(string(value.mime_type));
        const url = data ? `data:${mime ?? "application/octet-stream"};base64,${data}` : string(value.uri);
        return url ? [{ url, mediaType: mime ?? imageSourceMediaType(url) }] : [];
      });
  const sample = string(object(result.result).sample);
  if (sample) return [{ url: sample, mediaType: imageSourceMediaType(sample) }];
  return data.flatMap((item) => {
    const value = object(item);
    const outputFormat = string(result.output_format) ?? string(result.outputFormat);
    const mime = resultMediaType(value, outputFormat);
    const url = resultUrl(value, outputFormat);
    const hasLayers = protocol === "runware" && Array.isArray(object(value.outputs).layers);
    const error = value.error
      ? JSON.stringify(value.error)
      : protocol === "ideogram" && !url && value.is_image_safe === false
        ? c("imageFiltered")
        : undefined;
    if (!url && !error && !hasLayers) return [];
    const layers = protocol === "runware" ? array(object(value.outputs).layers) : [];
    const metadata = Object.fromEntries(
      [
        "z_index",
        "bbox",
        "seed",
        "prompt",
        "resolution",
        ...(hasLayers ? [] : ["outputs"]),
        "is_image_safe",
        "revised_prompt",
        "usage",
        ...(protocol === "runware" ? ["cost"] : []),
      ].flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])),
    );
    return [
      {
        remoteId: string(value.imageUUID),
        url,
        mediaType: mime,
        error,
        metadata,
        ...(hasLayers
          ? { layerSources: [layerSource(value, true), ...layers.map((layer) => layerSource(layer))] }
          : {}),
      },
    ];
  });
}
