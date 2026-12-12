import { adv, aspect, format, height, toggle, width } from "../../fields";
import { inlineData } from "../../requests";
import { dimensionErrors, request, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { background, base, model, ratios, size, system, thinking, validatePng } from "./shared";

const fields = [
  aspect(ratios),
  size,
  width(100, 9999),
  height(100, 9999),
  background,
  thinking,
  format("mime_type", ["image/png", "image/jpeg"]),
  system,
  adv(toggle("uploadImagesToStorage", ["Hosted images", "托管图片", "画像ホスティング"])),
];
export const combination: ModelCombination = {
  ...base,
  id: model + ":comfy",
  provider: "comfy",
  protocol: "gemini",
  exclusiveDimensions: true,
  fields,
  validate(draft) {
    const p = draft.parameters;
    const errors = [...validatePng(fields, draft), ...dimensionErrors(p, 0, 2048 * 2048, 8)];
    if ((p.width || p.height) && (p.aspect_ratio || p.resolution))
      errors.push("width + height / aspect_ratio + resolution");
    return errors;
  },
  compile(context) {
    const p = values(fields, context.draft);
    const svg = context.draft.parameters.svg_layering === true;
    const imageSize = p.width ? `${p.width}x${p.height}` : p.resolution;
    return request("comfy", "https://api.comfy.org/v2/models/vertexai/gemini-nano-banana-pro-3", {
      contents: [
        {
          role: "user",
          parts: [{ text: context.prompt }, ...context.images.map((image) => ({ inlineData: inlineData(image) }))],
        },
      ],
      ...(p.system_prompt ? { systemInstruction: { parts: [{ text: p.system_prompt }] } } : {}),
      generationConfig: {
        responseModalities: svg ? ["TEXT", "IMAGE"] : ["IMAGE"],
        imageConfig: {
          ...(svg ? { task: "SVG_LAYERING" } : {}),
          ...(p.aspect_ratio ? { aspectRatio: p.aspect_ratio } : {}),
          ...(imageSize ? { imageSize } : {}),
          ...(p.background ? { background: String(p.background).toUpperCase() } : {}),
          ...(p.mime_type ? { imageOutputOptions: { mimeType: p.mime_type } } : {}),
        },
        ...(p.thinking_level ? { thinkingConfig: { thinkingLevel: String(p.thinking_level).toUpperCase() } } : {}),
      },
      ...(p.uploadImagesToStorage ? { uploadImagesToStorage: true } : {}),
    });
  },
};
