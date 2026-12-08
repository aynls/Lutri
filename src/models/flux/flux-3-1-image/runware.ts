import { label, localize, t } from "../../../i18n";
import { adv, count, format, height, number, resolution, width } from "../../fields";
import { runware, take } from "../../requests";
import { dimensionErrors, validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { safety } from "../shared";
import {
  defaults,
  groundingField,
  maskSupport,
  maxOutputPixels,
  modeField,
  model,
  regionErrors,
  standardResolutions,
} from "./shared";

const maxAspectRatio = 8;
const fields = [
  resolution([...standardResolutions, "auto"]),
  width(177, 11_600),
  height(177, 11_600),
  modeField(),
  count("numberResults", 20),
  format("outputFormat", ["JPG", "PNG", "WEBP"]),
  adv(number("outputQuality", ["Compression quality", "压缩质量", "圧縮品質"], 20, 99)),
  groundingField(),
  safety(4),
];

export const combination: ModelCombination = {
  ...defaults,
  ...maskSupport,
  maskAspectRatioTolerance: 0.03,
  id: `${model}:runware`,
  provider: "runware",
  protocol: "runware",
  regions: "runware",
  fields,
  inputPolicy: { minEdge: 128, maxPixels: 20_000_000, maxBytes: 20_000_000 },
  documentationPath: "doc/model/FLUX/flux-3-1-image/Runware.md",
  outputCount: (p) => Number(p.numberResults ?? 1),
  initialRecovery: (taskId) => ({ remoteId: taskId }),
  validate: (draft) => {
    const p = values(fields, draft);
    const errors = [...validateFields(fields, draft), ...regionErrors(draft)];
    errors.push(...dimensionErrors(p, 250_000, maxOutputPixels, maxAspectRatio));
    if (p.resolution && (p.width || p.height)) errors.push("resolution / width + height");
    for (const region of draft.regions) {
      if ([...(region.source ?? []), ...(region.target ?? [])].some((coordinate) => !Number.isInteger(coordinate)))
        errors.push(
          `${t("regions")}: ${region.id} · ${localize(label("Use integers from 0 to 1000.", "使用 0 到 1000 的整数。", "0〜1000 の整数を指定してください。"))}`,
        );
    }
    return errors;
  },
  compile: (context) => {
    const p = values(fields, context.draft);
    const first = context.imageDimensions?.[0];
    if (
      first &&
      p.width === undefined &&
      p.height === undefined &&
      Math.max(first.width, first.height) > maxAspectRatio * Math.min(first.width, first.height)
    )
      throw new Error(
        localize(
          label(
            "Resolution presets require a first image with an aspect ratio between 1:8 and 8:1.",
            "使用分辨率档位时，首图宽高比须在 1:8 到 8:1 之间。",
            "解像度プリセットを使う場合、最初の画像のアスペクト比は 1:8〜8:1 にしてください。",
          ),
        ),
      );
    if (first && context.mask && typeof p.width === "number" && typeof p.height === "number") {
      const ratio = p.width / p.height / (first.width / first.height);
      if (Math.abs(ratio - 1) > 0.03)
        throw new Error(
          localize(
            label(
              "Output aspect ratio must match the first image within 3%.",
              "输出与首图的宽高比误差须在 3% 以内。",
              "出力と最初の画像のアスペクト比の差は 3% 以内にしてください。",
            ),
          ),
        );
    }
    const settings = take(p, { mode: "mode", grounding: "grounding", safety_tolerance: "safetyTolerance" });
    if (context.draft.regions.length) {
      settings.boundingBoxes = context.draft.regions.map(({ id, description, referenceId, source, target }) => ({
        id,
        ...(description.trim() ? { description } : {}),
        ...(referenceId ? { referenceIndex: context.draft.references.findIndex((ref) => ref.id === referenceId) } : {}),
        ...(source ? { sourceBox: source } : {}),
        targetBox: target ?? null,
      }));
    }
    return runware("bfl:flux@3.1-image", p, context, settings);
  },
};
