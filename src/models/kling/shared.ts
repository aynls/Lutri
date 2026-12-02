import { ParameterFields } from "../../create/components/Fields";
import { c } from "../../create/messages";
import { compilePrompt } from "../../domain/references";
import type { GenerationDraft, Parameters } from "../../domain/types";
import { label, locale, localize, t } from "../../i18n";
import { aspect, count, number, resolution, select, text } from "../fields";
import { validateFields, values } from "../shared";
import type {
  CompiledRequest,
  CompileContext,
  FieldDefinition,
  ModelCombination,
  ModelIssue,
  PromptUsage,
} from "../types";

export const klingResolutions = ["2K", "4K", "8K"] as const;
export const outputMode = (parameters: Parameters) => parameters.outputMode || "image";
export const isProductPage = (draft: GenerationDraft) => outputMode(draft.parameters) === "ecommerce";
export const isWebpage = (draft: GenerationDraft) => outputMode(draft.parameters) === "webpage";
export const isPage = (draft: GenerationDraft) => isProductPage(draft) || isWebpage(draft);

export function klingFields(maxImages: number, runwareIds = false): FieldDefinition[] {
  return [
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
    { ...resolution(klingResolutions), visible: (draft) => !isPage(draft) },
    {
      ...aspect(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"]),
      visible: (draft) => !isPage(draft),
    },
    {
      ...select("pageResolution", ["Resolution", "分辨率", "解像度"], ["1K", "2K"]),
      visible: isPage,
    },
    { ...count("numberResults", maxImages), visible: (draft) => outputMode(draft.parameters) === "image" },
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
      ...text(
        "subjectImage",
        runwareIds
          ? ["Subject image URL or ID", "主体图链接或 ID", "被写体画像の URL または ID"]
          : ["Subject image URL", "主体图链接", "被写体画像の URL"],
      ),
      visible: isWebpage,
    },
    {
      ...text(
        "styleImage",
        runwareIds
          ? ["Style image URL or ID", "风格图链接或 ID", "スタイル画像の URL または ID"]
          : ["Style image URL", "风格图链接", "スタイル画像の URL"],
      ),
      visible: isWebpage,
    },
  ];
}

type PromptLimits = readonly [ascii: number, nonAscii: number, total?: number];

function promptUsage(prompt: string, [asciiLimit, nonAsciiLimit, totalLimit = Infinity]: PromptLimits): PromptUsage {
  let ascii = 0;
  let nonAscii = 0;
  for (const character of prompt) {
    if (character.charCodeAt(0) < 128) ascii++;
    else nonAscii++;
  }
  const count = ascii + nonAscii;
  const formattedCount = count.toLocaleString(locale);
  const singleLimit = asciiLimit === nonAsciiLimit ? Math.min(asciiLimit, totalLimit) : totalLimit;
  if (singleLimit <= nonAsciiLimit) {
    const limit = singleLimit.toLocaleString(locale);
    return {
      counter: `${formattedCount} / ${limit}`,
      error: count > singleLimit ? `${c("promptLimit")} ≤ ${limit}` : undefined,
    };
  }
  const weight = ascii * nonAsciiLimit + nonAscii * asciiLimit;
  const capacity = asciiLimit * nonAsciiLimit;
  const usage = (Math.ceil((weight * 1000) / capacity) / 1000).toLocaleString(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const asciiMax = asciiLimit.toLocaleString(locale);
  const nonAsciiMax = nonAsciiLimit.toLocaleString(locale);
  const limits = localize(
    label(
      `${asciiMax} ASCII / ${nonAsciiMax} non-ASCII`,
      `${asciiMax} ASCII / ${nonAsciiMax} 非 ASCII`,
      `${asciiMax} ASCII / ${nonAsciiMax} 非 ASCII`,
    ),
  );
  return {
    counter: `${formattedCount} · ${usage}`,
    limits,
    error: count > totalLimit || weight > capacity ? `${c("promptLimit")} · ${limits}` : undefined,
  };
}

type KlingAdapter = Pick<
  ModelCombination,
  "provider" | "protocol" | "fields" | "inputPolicy" | "documentationPath" | "initialRecovery"
> & {
  imageLabel: (index: number) => string;
  promptLimits: (draft: GenerationDraft) => PromptLimits;
  compile: (context: CompileContext, parameters: Parameters) => CompiledRequest;
};

export function klingImage({ imageLabel, promptLimits, compile, ...adapter }: KlingAdapter): ModelCombination {
  const model = "kling-image-4.0";
  const referenceLimit = (draft: GenerationDraft) => (isWebpage(draft) ? 0 : isProductPage(draft) ? 3 : 10);
  const promptFor = (draft: GenerationDraft) => compilePrompt(draft, draft.references, imageLabel);
  const measurePrompt = (draft: GenerationDraft, prompt = promptFor(draft)) => promptUsage(prompt, promptLimits(draft));
  const validate = (draft: GenerationDraft, prompt = promptFor(draft)): ModelIssue[] => {
    const issues: ModelIssue[] = validateFields(adapter.fields, draft);
    if (isProductPage(draft) && !draft.references.length)
      issues.push({
        field: "references",
        message: localize(label("Add a product image", "请添加商品图", "商品画像を追加してください")),
      });
    const error = prompt.trim()
      ? measurePrompt(draft, prompt).error
      : localize(label("Enter a prompt", "请输入提示词", "プロンプトを入力してください"));
    if (error) issues.push({ field: "prompt", message: error });
    return issues;
  };

  return {
    ...adapter,
    id: `${model}:${adapter.provider}`,
    model,
    family: "Kling",
    label: "Kling Image 4.0",
    maxReferences: 10,
    referenceLimit,
    measurePrompt,
    groups: [
      { id: "generation", fields: ["outputMode", "numberResults", "seriesLength", "pageLength"] },
      { id: "frame", fields: ["resolution", "aspect_ratio", "pageResolution"] },
      { id: "style", fields: ["subjectImage", "styleImage"] },
      { id: "output", fields: ["outputFormat", "outputQuality"], collapsed: true },
    ],
    Form: ParameterFields,
    deferPartialResults: (parameters) => outputMode(parameters) === "series",
    outputCount: (parameters) => {
      const mode = outputMode(parameters);
      if (mode === "series") return Number(parameters.seriesLength || 1);
      return mode === "image" ? Number(parameters.numberResults || 1) : 1;
    },
    validate,
    compile(context) {
      const { draft } = context;
      const prompt = promptFor(draft);
      const errors = validate(draft, prompt);
      const limit = referenceLimit(draft);
      if (context.images.length > limit) errors.push(`${t("references")} ≤ ${limit}`);
      if (errors.length)
        throw new Error(errors.map((issue) => (typeof issue === "string" ? issue : issue.message)).join("\n"));
      return compile({ ...context, prompt }, values(adapter.fields, draft));
    },
  };
}
