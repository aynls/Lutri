import { ParameterFields } from "../../../create/components/Fields";
import type { GenerationDraft } from "../../../domain/types";
import { label, localize } from "../../../i18n";
import { adv, resolution, select, text, toggle } from "../../fields";
import { validateFields } from "../../shared";
import type { FieldDefinition, ModelCombination } from "../../types";

export const model = "gemini-nano-banana-3";
export function targets(prompt: string) {
  return prompt
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}
export const ratios = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9",
  "1:4",
  "4:1",
  "1:8",
  "8:1",
];
export const size = resolution(["1K", "2K", "4K", "8K"]);
export const background = select("background", ["Background", "背景", "背景"], ["auto", "transparent", "opaque"]);
background.optionLabels = {
  ...background.optionLabels,
  transparent: label("Transparent", "透明", "透明"),
  opaque: label("Opaque", "不透明", "不透明"),
};
export const thinking = select(
  "thinking_level",
  ["Thinking level", "思考强度", "思考レベル"],
  ["minimal", "medium", "high"],
);
thinking.optionLabels = { ...thinking.optionLabels, minimal: label("Minimal", "最低", "最小") };
export const search = [
  toggle("enable_web_search", ["Web search", "联网搜索", "ウェブ検索"]),
  toggle("enable_image_search", ["Image search", "图片搜索", "画像検索"]),
];
export const system = adv(text("system_prompt", ["System instruction", "系统指令", "システム指示"]));
// The layered SVG is an output format. Prepare a raster copy when sending it back as an image.
const imageInputs = { mediaTypes: ["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"] };
export const maskSupport = {
  mask: "white",
  primaryReference: true,
  inputPolicy: {
    ...imageInputs,
    validateMask({ editedBounds }) {
      if (!editedBounds)
        throw new Error(localize(label("Select an area to edit", "请选择编辑区域", "編集範囲を選択してください")));
    },
  },
} satisfies Partial<ModelCombination>;
export const base = {
  model,
  family: "Nano Banana",
  label: "Nano Banana 3",
  maxReferences: 14,
  inputPolicy: imageInputs,
  stageImages: true,
  groups: [
    { id: "frame", fields: ["aspect_ratio", "resolution", "width", "height"] },
    {
      id: "generation",
      fields: [
        "background",
        "thinking_level",
        "enable_web_search",
        "enable_image_search",
        "seed",
        "num_images",
        "numberResults",
      ],
    },
    {
      id: "output",
      fields: ["mime_type", "output_format", "outputFormat", "sync_mode", "limit_generations"],
      collapsed: true,
    },
    {
      id: "advanced",
      fields: ["system_prompt", "safety_tolerance", "previous_interaction_id", "uploadImagesToStorage"],
      collapsed: true,
    },
  ],
  Form: ParameterFields,
  documentationPath: "doc/model/Gemini/Nano-Banana-3.md",
  outputCount: (p) => Number(p.num_images ?? p.numberResults ?? 1),
} satisfies Partial<ModelCombination>;

export function validatePng(fields: FieldDefinition[], draft: GenerationDraft) {
  const errors = validateFields(fields, draft);
  const p = draft.parameters;
  const format = p.mime_type ?? p.output_format;
  if (p.background === "transparent" && format && !["image/png", "png"].includes(String(format)))
    errors.push("transparent: PNG");
  return errors;
}
