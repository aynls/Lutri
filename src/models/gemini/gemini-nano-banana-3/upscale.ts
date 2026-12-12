import { c } from "../../../create/messages";
import type { GenerationDraft } from "../../../domain/types";
import { label, localize } from "../../../i18n";
import type { CompileContext, ImageTask, ModelCombination } from "../../types";

export const upscaleTask: Omit<ImageTask, "maxReferences"> = {
  field: "upscale",
  value: true,
  label: label("Cloud upscale", "云端超分", "クラウド超解像"),
  prompt: "none",
  minReferences: 1,
  resolutions: ["2K", "4K", "8K"],
  perImage: true,
};

export const upscaling = (draft: GenerationDraft) => draft.parameters.upscale === true;
export const clearUpscalePrompt = label(
  "Clear the prompt to upscale",
  "云端超分需要清空提示词",
  "超解像にはプロンプトを空にしてください",
);

export function upscaleErrors(draft: GenerationDraft) {
  const errors: string[] = [];
  if (!draft.references.length)
    errors.push(localize(label("Add an image to upscale", "请添加待放大的图片", "拡大する画像を追加してください")));
  if (draft.prompt.trim()) errors.push(localize(clearUpscalePrompt));
  return errors;
}

export function upscaleInputs(combination: ModelCombination, context: CompileContext) {
  const resolution = context.draft.parameters.resolution || "2K";
  for (const size of context.imageDimensions ?? []) {
    if (!size) continue;
    const { width, height } = size;
    const long = Math.max(width, height),
      short = Math.min(width, height);
    if (short < 16 || long > 16384 || width * height > 8192 ** 2 || long > 8 * short)
      throw new Error(`${c("inputLimit")}: ${width} × ${height}`);
    // The API counts whole 32-pixel patches on the actual transmitted copy.
    const patches = Math.ceil(width / 32) * Math.ceil(height / 32);
    if (resolution === "8K" && patches <= 2048 && (combination.provider === "runware" || long < 4096))
      throw new Error(
        localize(
          label(
            "For 8K, upscale this image to 2K first",
            "此图需先放大到 2K，再放大到 8K",
            "8K にするには先に 2K に拡大してください",
          ),
        ) + ` (${width} × ${height})`,
      );
  }
  return resolution;
}
