import type { GenerationDraft, Rectangle } from "../domain/types";
import { compilePrompt } from "../domain/references";
import type { ModelCombination, ProviderConfiguration } from "../models/types";
import { assetData, assetInputData, type ImageDimensions } from "../services/native";
import { maskDimensionError, prepareMask } from "../services/masks";
import { c } from "./messages";
import { orderedCreationDraft } from "../models/creation";
import { toPixels } from "./components/regionGeometry";

async function bitmap(data: string, svgSize?: ImageDimensions) {
  const type = data.slice(5, data.indexOf(";"));
  // SVG blob decoding is not available in every WebView. Decode through an
  // image element while retaining the original data URL for native SVG inputs.
  if (type === "image/svg+xml") {
    const image = new Image();
    image.src = data;
    await image.decode();
    // A viewBox alone supplies an aspect ratio but no intrinsic browser dimensions.
    if (svgSize) {
      image.width = svgSize.width;
      image.height = svgSize.height;
    }
    return image;
  }
  const bytes = Uint8Array.from(atob(data.slice(data.indexOf(",") + 1)), (character) => character.charCodeAt(0));
  const blob = new Blob([bytes], { type });
  return createImageBitmap(blob, { imageOrientation: "from-image" });
}

function renderBitmap(image: ImageBitmap | HTMLImageElement, width: number, height: number, smooth = true) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(c("invalidDimensions"));
  context.imageSmoothingEnabled = smooth;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

/** Keep the clean reference intact. The provider receives a marked copy as Image 2. */
export async function markedImage(assetId: string, box: Rectangle) {
  const asset = await assetInputData(assetId);
  const image = await bitmap(asset.dataUrl, asset);
  try {
    const { width, height } = image;
    const canvas = renderBitmap(image, width, height);
    const context = canvas.getContext("2d")!;
    const { x, y, w, h } = toPixels(box, width, height);
    context.lineWidth = Math.max(2, Math.round(Math.min(width, height) / 64));
    context.strokeStyle = "#ff0000";
    context.strokeRect(x, y, w, h);
    return canvas.toDataURL("image/png");
  } finally {
    if ("close" in image) image.close();
  }
}

const bytes = (data: string) => {
  const payload = data.slice(data.indexOf(",") + 1);
  return Math.floor((payload.length * 3) / 4) - (payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0);
};
const policyFor = (draft: GenerationDraft, combination: ModelCombination) =>
  typeof combination.inputPolicy === "function" ? combination.inputPolicy(draft) : (combination.inputPolicy ?? {});

export function preparedDimensions(
  width: number,
  height: number,
  draft: GenerationDraft,
  combination: ModelCombination,
) {
  const policy = policyFor(draft, combination);
  const maximum = Math.min(draft.inputPreparation?.maxEdge ?? Infinity, policy.maxEdge ?? Infinity);
  const factor = Math.min(
    1,
    maximum / Math.max(width, height),
    Math.sqrt((policy.maxPixels ?? Infinity) / (width * height)),
  );
  const result = { width: Math.max(1, Math.floor(width * factor)), height: Math.max(1, Math.floor(height * factor)) };
  if (
    Math.min(result.width, result.height) < (policy.minEdge ?? 1) ||
    result.width * result.height < (policy.minPixels ?? 1) ||
    Math.max(result.width / result.height, result.height / result.width) > (policy.maxRatio ?? Infinity)
  )
    throw new Error(`${c("inputLimit")}: ${result.width} × ${result.height}`);
  return result;
}

function assertOpaque(image: ImageBitmap | HTMLImageElement) {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error(c("invalidDimensions"));
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height).data;
  for (let index = 3; index < pixels.length; index += 4)
    if (pixels[index] !== 255) throw new Error(c("alphaUnsupported"));
}

export class MaskDimensionError extends Error {}

/** Prepare sending copies and resolve reference tokens in transmission order. */
export async function prepareCompileContext(
  draft: GenerationDraft,
  combination: ModelCombination,
  taskId: string,
  configuration: ProviderConfiguration = {},
) {
  draft = orderedCreationDraft(draft, combination);
  const maximum = draft.inputPreparation?.maxEdge;
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || maximum < 256 || maximum > 8192))
    throw new Error(`${c("maxEdge")}: 256–8192`);
  if (draft.inputPreparation && draft.inputPreparation.version !== 1) throw new Error(c("prepare"));
  const originals = await Promise.all(draft.references.map((ref) => assetInputData(ref.assetId)));
  const policy = policyFor(draft, combination);
  const dimensions: { width: number; height: number }[] = [];
  const images: string[] = [];
  let sourceDimensions: { width: number; height: number } | undefined;
  for (const asset of originals) {
    const { dataUrl: original, hasOrientation } = asset;
    const mime = original.slice(5, original.indexOf(";"));
    const svgSize =
      mime === "image/svg+xml" ? preparedDimensions(asset.width, asset.height, draft, combination) : undefined;
    const image = await bitmap(original, svgSize);
    try {
      const source = svgSize ? asset : image;
      sourceDimensions ??= { width: source.width, height: source.height };
      const { width, height } = svgSize ?? preparedDimensions(image.width, image.height, draft, combination);
      dimensions.push({ width, height });
      if (policy.opaque) assertOpaque(image);
      const needsEncoding =
        hasOrientation ||
        width !== source.width ||
        height !== source.height ||
        (policy.mediaTypes && !policy.mediaTypes.includes(mime)) ||
        policy.opaque;
      const canKeepJpeg =
        hasOrientation && mime === "image/jpeg" && (!policy.mediaTypes || policy.mediaTypes.includes(mime));
      const encoded = needsEncoding
        ? renderBitmap(image, width, height).toDataURL(policy.opaque || canKeepJpeg ? "image/jpeg" : "image/png", 0.95)
        : original;
      if (policy.maxEncodedBytes && encoded.slice(encoded.indexOf(",") + 1).length > policy.maxEncodedBytes)
        throw new Error(c("inputLimit"));
      if (policy.maxBytes && bytes(encoded) > policy.maxBytes)
        throw new Error(`${c("inputLimit")}: ${(bytes(encoded) / 1_000_000).toFixed(1)} MB`);
      images.push(encoded);
    } finally {
      if ("close" in image) image.close();
    }
  }
  let mask: string | undefined;
  if (draft.mask && combination.mask) {
    if (draft.references[0]?.id !== draft.mask.referenceId) throw new Error(c("maskRemoved"));
    const original = await assetData(draft.mask.assetId);
    const image = await bitmap(original);
    try {
      if (!sourceDimensions) throw new Error(c("invalidDimensions"));
      const issue = maskDimensionError(image, sourceDimensions, combination.maskAspectRatioTolerance);
      if (issue) throw new MaskDimensionError(issue);
      const { width, height } = dimensions[0];
      mask = prepareMask(renderBitmap(image, width, height, false), combination.mask, policy.validateMask);
      if (policy.maskBytes && bytes(mask) > policy.maskBytes)
        throw new Error(`${c("inputLimit")}: ${c("prepare")} mask`);
    } finally {
      if ("close" in image) image.close();
    }
  }
  if (
    policy.totalBytes &&
    images.reduce((total, data) => total + bytes(data), mask ? bytes(mask) : 0) > policy.totalBytes
  )
    throw new Error(c("inputLimit"));
  return {
    draft,
    images,
    imageDimensions: dimensions,
    mask,
    prompt: compilePrompt(draft, draft.references),
    taskId,
    configuration,
  };
}
