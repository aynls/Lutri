import { adv, aspect, format, text } from "../../fields";
import { inlineData } from "../../requests";
import { request, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { background, base, maskSupport, model, ratios, search, size, thinking, validatePng } from "./shared";

const fields = [
  aspect(ratios),
  size,
  background,
  format("mime_type", ["image/png", "image/jpeg"]),
  thinking,
  ...search,
  adv(text("previous_interaction_id", ["Previous interaction", "上一轮交互", "前の対話"])),
];

function imagePart(url: string, role?: "base_image" | "mask") {
  const { mimeType, data } = inlineData(url);
  return {
    type: "image",
    mime_type: mimeType,
    data,
    ...(role ? { annotations: [{ type: "image_metadata", reference_type: role }] } : {}),
  };
}

export const combination: ModelCombination = {
  ...base,
  ...maskSupport,
  id: model + ":google",
  provider: "google",
  protocol: "interactions",
  fields,
  batch: { protocol: "google", unsupportedFields: ["previous_interaction_id", "mime_type"] },
  validate: (draft) => validatePng(fields, draft),
  compile(context) {
    const p = values(fields, context.draft);
    const svg = context.draft.parameters.svg_layering === true;
    const task = svg ? "svg_layering" : context.draft.parameters.upscale ? "upscale" : undefined;
    const searchTypes = [
      ...(p.enable_web_search ? ["web_search"] : []),
      ...(p.enable_image_search ? ["image_search"] : []),
    ];
    const input = context.images.map((url, i) => imagePart(url, i === 0 && context.mask ? "base_image" : undefined));
    if (context.mask) input.push(imagePart(context.mask, "mask"));
    const compiled = request("google", "https://generativelanguage.googleapis.com/v1beta/interactions", {
      model,
      input: task === "upscale" ? input : [{ type: "text", text: context.prompt }, ...input],
      response_format: {
        type: "image",
        ...(p.aspect_ratio ? { aspect_ratio: p.aspect_ratio } : {}),
        ...(p.resolution ? { image_size: p.resolution } : {}),
        ...(p.background ? { background: p.background } : {}),
        ...(p.mime_type ? { mime_type: p.mime_type } : {}),
      },
      ...(searchTypes.length ? { tools: [{ type: "google_search", search_types: searchTypes }] } : {}),
      ...(svg ? { response_modalities: ["text", "image"] } : {}),
      ...(p.thinking_level || task
        ? {
            generation_config: {
              ...(p.thinking_level ? { thinking_level: p.thinking_level } : {}),
              ...(task ? { image_config: { task } } : {}),
            },
          }
        : {}),
      ...(p.previous_interaction_id ? { previous_interaction_id: p.previous_interaction_id } : {}),
    });
    compiled.headers = { "Api-Revision": "2026-05-20" };
    return compiled;
  },
};
