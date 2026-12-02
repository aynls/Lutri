import { ParameterFields } from "../../create/components/Fields";
import { c } from "../../create/messages";
import { compilePrompt } from "../../domain/references";
import type { GenerationDraft, Parameters } from "../../domain/types";
import { label, localize, t } from "../../i18n";
import { aspect, count, format, number, resolution, select, text } from "../fields";
import { runware, take } from "../requests";
import { referenceLimit, validateFields, values } from "../shared";
import type { FieldDefinition, ModelCombination, ModelIssue } from "../types";

const sizes = {
  "1:1": [
    [2048, 2048],
    [4096, 4096],
    [8192, 8192],
  ],
  "3:2": [
    [2496, 1664],
    [4992, 3328],
    [9984, 6656],
  ],
  "2:3": [
    [1664, 2496],
    [3328, 4992],
    [6656, 9984],
  ],
  "4:3": [
    [2336, 1760],
    [4672, 3520],
    [9344, 7040],
  ],
  "3:4": [
    [1760, 2336],
    [3520, 4672],
    [7040, 9344],
  ],
  "16:9": [
    [2720, 1536],
    [5440, 3072],
    [10880, 6144],
  ],
  "9:16": [
    [1536, 2720],
    [3072, 5440],
    [6144, 10880],
  ],
  "21:9": [
    [3136, 1326],
    [6272, 2651],
    [12544, 5302],
  ],
} as const;
const tiers = ["2K", "4K", "8K"] as const;
const outputMode = (parameters: Parameters) => parameters.outputMode || "image";
const isPage = (draft: GenerationDraft) => ["ecommerce", "webpage"].includes(String(outputMode(draft.parameters)));
const isProductPage = (draft: GenerationDraft) => outputMode(draft.parameters) === "ecommerce";
const isWebpage = (draft: GenerationDraft) => outputMode(draft.parameters) === "webpage";
const promptFor = (draft: GenerationDraft) => compilePrompt(draft, draft.references, (index) => `<<<image_${index}>>>`);

const fields: FieldDefinition[] = [
  {
    ...select("outputMode", ["Output type", "输出类型", "出力タイプ"], ["image", "series", "ecommerce", "webpage"]),
    optionLabels: {
      image: label("Independent images", "独立出图", "個別の画像"),
      series: label("Image set", "组图", "画像セット"),
      ecommerce: label("Product page", "商品详情页", "商品詳細ページ"),
      webpage: label("Webpage", "网页", "Web ページ"),
    },
    default: "image",
    allowDefault: false,
  },
  { ...resolution(tiers), visible: (draft) => !isPage(draft) },
  { ...aspect(["auto", ...Object.keys(sizes)]), visible: (draft) => !isPage(draft) },
  {
    ...select("pageResolution", ["Resolution", "分辨率", "解像度"], ["1K", "2K"]),
    visible: isPage,
  },
  { ...count("numberResults", 20), visible: (draft) => outputMode(draft.parameters) === "image" },
  {
    ...number("seriesLength", ["Images per set", "组图数量", "セット内の画像数"], 2, 10),
    visible: (draft) => outputMode(draft.parameters) === "series",
  },
  {
    ...select("pageLength", ["Page length", "页面长度", "ページの長さ"], ["short", "medium", "long"]),
    optionLabels: {
      short: label("Short", "短", "短い"),
      medium: label("Medium", "中", "標準"),
      long: label("Long", "长", "長い"),
    },
    visible: isProductPage,
  },
  {
    ...text("subjectImage", ["Subject image URL or ID", "主体图链接或 ID", "被写体画像の URL または ID"]),
    visible: isWebpage,
  },
  {
    ...text("styleImage", ["Style image URL or ID", "风格图链接或 ID", "スタイル画像の URL または ID"]),
    visible: isWebpage,
  },
  format("outputFormat", ["JPG", "PNG", "WEBP"]),
  number("outputQuality", ["Compression quality", "压缩质量", "圧縮品質"], 20, 99),
];

function validate(draft: GenerationDraft): ModelIssue[] {
  const issues: ModelIssue[] = validateFields(fields, draft);
  const referenceCount = draft.references.length;
  if (isProductPage(draft) && !referenceCount)
    issues.push({
      field: "references",
      message: localize(label("Add a product image", "请添加商品图", "商品画像を追加してください")),
    });
  const prompt = promptFor(draft);
  let ascii = 0;
  let nonAscii = 0;
  for (const character of prompt) {
    if (character.charCodeAt(0) < 128) ascii++;
    else nonAscii++;
  }
  const [asciiLimit, nonAsciiLimit] = isPage(draft)
    ? [166000, 71000]
    : referenceCount >= 8
      ? [10000, 4200]
      : [50000, 21000];
  if (
    !prompt.trim() ||
    (referenceCount > 0 && ascii + nonAscii > 10000) ||
    ascii * nonAsciiLimit + nonAscii * asciiLimit > asciiLimit * nonAsciiLimit
  )
    issues.push({
      field: "prompt",
      message: `${c("promptLimit")}: ${referenceCount > 0 ? Math.min(10000, asciiLimit) : asciiLimit}`,
    });
  return issues;
}

export const klingImage40Runware: ModelCombination = {
  id: "kling-image-4.0:runware",
  family: "Kling",
  model: "kling-image-4.0",
  label: "Kling Image 4.0",
  provider: "runware",
  protocol: "runware",
  maxReferences: 10,
  referenceLimit: (draft) => (isWebpage(draft) ? 0 : isProductPage(draft) ? 3 : 10),
  promptLimit: { min: 1, max: 166000 },
  inputPolicy: {
    minEdge: 300,
    maxRatio: 2.5,
    maxBytes: 30_000_000,
    mediaTypes: ["image/jpeg", "image/png", "image/webp"],
  },
  fields,
  groups: [
    { id: "generation", fields: ["outputMode", "numberResults", "seriesLength", "pageLength"] },
    { id: "frame", fields: ["resolution", "aspect_ratio", "pageResolution"] },
    { id: "style", fields: ["subjectImage", "styleImage"] },
    { id: "output", fields: ["outputFormat", "outputQuality"], collapsed: true },
  ],
  Form: ParameterFields,
  documentationPath: "doc/model/Kling/Kling-Image-4.0-Runware.md",
  initialRecovery: (id) => ({ remoteId: id }),
  deferPartialResults: (parameters) => outputMode(parameters) === "series",
  outputCount: (parameters) => {
    const mode = outputMode(parameters);
    if (mode === "series") return Number(parameters.seriesLength || 1);
    return mode === "image" ? Number(parameters.numberResults || 1) : 1;
  },
  validate,
  compile: (context) => {
    const { draft } = context;
    const errors = validate(draft);
    const limit = referenceLimit(klingImage40Runware, draft);
    if (context.images.length > limit) errors.push(`${t("references")} ≤ ${limit}`);
    if (errors.length)
      throw new Error(errors.map((issue) => (typeof issue === "string" ? issue : issue.message)).join("\n"));
    const parameters = values(fields, draft);
    const mode = outputMode(parameters);
    const ratio = String(parameters.aspect_ratio ?? "auto");
    delete parameters.outputMode;
    delete parameters.aspect_ratio;
    const settings = take(parameters, { seriesLength: "seriesLength", pageLength: "pageLength" });
    const inputs = take(parameters, { subjectImage: "subjectImage", styleImage: "styleImage" });
    if (mode === "series") {
      settings.seriesLength ??= "auto";
      parameters.numberResults = 1;
    }
    if (mode === "webpage" || mode === "ecommerce") {
      settings.pageType = mode;
      parameters.resolution = parameters.pageResolution ?? "1K";
      delete parameters.pageResolution;
    } else if (ratio !== "auto") {
      const tier = parameters.resolution ?? "2K";
      const [width, height] = sizes[ratio as keyof typeof sizes][tiers.indexOf(tier as (typeof tiers)[number])];
      parameters.width = width;
      parameters.height = height;
      delete parameters.resolution;
    }
    return runware("klingai:kling-image@4.0", parameters, { ...context, prompt: promptFor(draft) }, settings, inputs);
  },
};
