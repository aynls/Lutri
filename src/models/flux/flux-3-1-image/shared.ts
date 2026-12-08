import { ParameterFields } from "../../../create/components/Fields";
import type { GenerationDraft } from "../../../domain/types";
import { label, localize, t } from "../../../i18n";
import { aspect, fluxRatios, format, height, select, width } from "../../fields";
import type { CompileContext, ModelCombination, ParameterGroup } from "../../types";
import { safety, user, version } from "../shared";
import { videoFrames } from "./videoFrames";

export const model = "flux-3-1-image";
export const maxOutputPixels = 16_822_272;
export const nativeResolutions = ["1MP", "2MP", "4MP", "8MP", "12MP", "16MP", "1k", "2k", "4k", ...videoFrames.keys()];
export const standardResolutions = ["1K", "1.5K", "2K", "2.5K", "3.5K", "4K"];
export const bflSafety = () => safety(6);

export const modeField = (key = "mode", fast = "fast", quality = "quality") => ({
  ...select(key, ["Mode", "生成模式", "生成モード"], [fast, quality]),
  default: quality,
  allowDefault: false,
  optionLabels: {
    [fast]: label("Fast", "快速", "高速"),
    [quality]: label("Quality", "高质量", "高品質"),
  },
});

export const groundingField = () => ({
  ...select("grounding", ["Web search", "联网搜索", "ウェブ検索"], ["off", "auto", "force"]),
  default: "off",
  allowDefault: false,
  optionLabels: {
    off: label("Off", "关闭", "オフ"),
    auto: label("Auto", "自动", "自動"),
    force: label("Always", "始终", "常に"),
  },
});

export const versionField = () => ({ ...version(), kind: "select" as const, options: ["latest"] });

export const matchFirstImageLabel = label("Match first image", "匹配首图", "最初の画像に合わせる");

export const nativeFrame = () => {
  const ratio = aspect([...fluxRatios, "match_first_image"]);
  return [
    { ...ratio, optionLabels: { ...ratio.optionLabels, match_first_image: matchFirstImageLabel } },
    width(177, 11_600),
    height(177, 11_600),
  ];
};

export const nativeSettings = () => [
  modeField(),
  groundingField(),
  bflSafety(),
  format("output_format", ["jpeg", "png"]),
  versionField(),
  user(),
];

const groups: ParameterGroup[] = [
  { id: "frame", fields: ["aspect_ratio", "resolution", "width", "height"] },
  { id: "generation", fields: ["mode", "quality", "grounding", "numberResults", "enable_prompt_expansion"] },
  { id: "output", fields: ["output_format", "outputFormat", "outputQuality", "sync_mode"], collapsed: true },
  { id: "advanced", fields: ["safety_tolerance", "version", "user"], collapsed: true },
];

export const defaults = {
  family: "FLUX",
  model,
  label: "FLUX 3.1 Image",
  creationControl: "prompt",
  maxReferences: 10,
  maxRegions: 32,
  groups,
  Form: ParameterFields,
  outputCount: () => 1,
} satisfies Partial<ModelCombination>;

export const maskSupport = {
  mask: "white",
  maskAspectRatioTolerance: 0,
  referenceLimit: (draft: GenerationDraft) => (draft.mask ? 9 : 10),
} satisfies Partial<ModelCombination>;

export function regionErrors(draft: GenerationDraft, descriptionLimit = 1000): string[] {
  const errors: string[] = [];
  for (const region of draft.regions) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(region.id))
      errors.push(
        `${t("regionName")}: ${region.id} · ${localize(label("Start with a letter, up to 64 characters.", "以字母开头，最多 64 个字符。", "英字で始め、64 文字以内にしてください。"))}`,
      );
    if (region.referenceId && !region.source) errors.push(`${t("pickSource")}: ${region.id}`);
    if (region.description.length > descriptionLimit)
      errors.push(`${t("description")} (${region.id}) ≤ ${descriptionLimit}`);
  }
  return errors;
}

export function nativeBoxes(context: CompileContext, omitRemovedTarget = false) {
  return context.draft.regions.map(({ id, description, referenceId, source, target }) => {
    const box = { id, ...(description.trim() ? { desc: description } : {}) };
    const targetBox = target?.map((value) => value / 1000);
    if (!context.images.length) return { ...box, ...(targetBox ? { bbox: targetBox } : {}) };
    const from = referenceId
      ? `ref_image_${context.draft.references.findIndex((ref) => ref.id === referenceId)}`
      : "target";
    return {
      ...box,
      from,
      ...(source ? { src_bbox: source.map((value) => value / 1000) } : {}),
      ...(targetBox ? { tgt_bbox: targetBox } : omitRemovedTarget ? {} : { tgt_bbox: null }),
    };
  });
}

export function nativeInput(context: CompileContext, omitRemovedTarget = false) {
  const boxes = nativeBoxes(context, omitRemovedTarget);
  return {
    prompt: context.prompt,
    ...(context.images.length ? { images: context.images } : {}),
    ...(context.mask ? { mask: context.mask } : {}),
    ...(boxes.length ? { bounding_boxes: boxes } : {}),
  };
}
