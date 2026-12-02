import { ParameterFields } from "../../../create/components/Fields";
import { c } from "../../../create/messages";
import { imageSourceMediaType } from "../../../domain/media";
import type { GenerationDraft } from "../../../domain/types";
import { label, localize } from "../../../i18n";
import { creationMode } from "../../creation";
import { count, seed, select, text, toggle } from "../../fields";
import { request, validateFields, values } from "../../shared";
import type {
  CompileContext,
  FieldDefinition,
  MaskBounds,
  MaskCoverage,
  ModelCombination,
  ModelIssue,
} from "../../types";

type ImageDimensions = NonNullable<CompileContext["imageDimensions"]>[number];
const isEditing = (draft: GenerationDraft) => creationMode(draft) === "edit";
const isPrecise = (draft: GenerationDraft) => isEditing(draft) && draft.parameters.edit_mode === "precise";
const hasSize = (draft: GenerationDraft) => !isPrecise(draft) && !draft.mask;
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const editArea = (draft: GenerationDraft) => (draft.parameters.quality === "very_low" ? 2048 ** 2 : 4096 ** 2);
const maxEdge = (draft: GenerationDraft) => (draft.parameters.quality === "very_low" ? 4608 : 8192);

const fields: FieldDefinition[] = [
  {
    ...select("edit_mode", ["Edit mode", "编辑方式", "編集モード"], ["generate", "precise"]),
    optionLabels: {
      generate: label("Standard edit", "常规编辑", "通常編集"),
      precise: label("Precise edit", "精确编辑", "精密編集"),
    },
    default: "generate",
    allowDefault: false,
    visible: isEditing,
  },
  {
    ...text("size", ["Image size", "图片尺寸", "画像サイズ"]),
    suggestions: ["auto", "auto_2k", "auto_4k", "source", "1024x1024", "2048x2048", "4096x4096"],
    optionLabels: {
      auto: label("Auto", "自动", "自動"),
      auto_2k: label("Auto 2K", "自动 2K", "自動 2K"),
      auto_4k: label("Auto 4K", "自动 4K", "自動 4K"),
      source: label("Source size", "原图尺寸", "元画像のサイズ"),
    },
    visible: hasSize,
  },
  {
    ...select("quality", ["Quality", "质量", "品質"], ["very_low", "low", "medium", "high"]),
    optionLabels: {
      very_low: label("Very low", "极低", "最低"),
      low: label("Low", "低", "低"),
      medium: label("Medium", "中", "中"),
      high: label("High", "高", "高"),
    },
  },
  {
    ...select("background", ["Background", "背景", "背景"], ["auto", "transparent", "opaque"]),
    optionLabels: {
      auto: label("Auto", "自动", "自動"),
      transparent: label("Transparent", "透明", "透明"),
      opaque: label("Opaque", "不透明", "不透明"),
    },
    visible: (draft) => !isPrecise(draft),
  },
  {
    ...select("magic_prompt", ["Magic prompt", "提示词增强", "プロンプト強化"], ["auto", "on", "off"]),
    optionLabels: {
      auto: label("Auto", "自动", "自動"),
      on: label("On", "开启", "オン"),
      off: label("Off", "关闭", "オフ"),
    },
    visible: (draft) => !isPrecise(draft),
  },
  {
    ...text("context_window", ["Context window", "上下文区域", "コンテキスト領域"]),
    suggestions: ["auto", "none"],
    optionLabels: {
      auto: label("Auto", "自动", "自動"),
      none: label("Whole image", "整张图", "画像全体"),
    },
    visible: isPrecise,
  },
  seed(),
  count("num_images", 8),
  toggle("enable_copyright_detection", ["Copyright detection", "版权检测", "著作権検出"]),
];

function validArea(width: number, height: number, draft: GenerationDraft): boolean {
  return (
    width >= 256 && height >= 256 && width * height <= editArea(draft) && Math.max(width / height, height / width) <= 6
  );
}

function validSize(size: string, draft: GenerationDraft): boolean {
  if (size === "auto" || size === "auto_2k") return true;
  if (size === "auto_4k") return draft.parameters.quality !== "very_low";
  if (size === "source") return draft.references.length > 0;
  if (!/^\d+x\d+$/.test(size)) return false;
  const [width, height] = size.split("x").map(Number);
  return (
    width <= maxEdge(draft) &&
    height <= maxEdge(draft) &&
    width % 32 === 0 &&
    height % 32 === 0 &&
    validArea(width, height, draft)
  );
}

function normalizeSize(size: string) {
  return size.trim().replace(/\s*[xX×*]\s*/g, "x");
}

function normalizeWindow(window: string) {
  return window
    .split(",")
    .map((coordinate) => coordinate.trim())
    .join(",");
}

function explicitWindow(window: string): MaskBounds | undefined {
  if (!/^\d+,\d+,\d+,\d+$/.test(window)) return;
  const [top, left, bottom, right] = window.split(",").map(Number);
  if ([top, left, bottom, right].every(Number.isSafeInteger)) return [top, left, bottom, right];
}

function validWindow(window: string, draft: GenerationDraft, source: ImageDimensions) {
  if (window === "auto" || window === "none") return true;
  const bounds = explicitWindow(window);
  if (!bounds) return false;
  const [top, left, bottom, right] = bounds;
  const width = right - left;
  const height = bottom - top;
  if (!validArea(width, height, draft)) return false;
  if (draft.parameters.quality === "very_low" && Math.max(width, height) > 4608) return false;
  return !source || (right <= source.width && bottom <= source.height);
}

function validateMask(draft: GenerationDraft, { editedBounds, hasUnedited }: MaskCoverage) {
  if (!editedBounds || !hasUnedited)
    throw new Error(
      localize(
        label(
          "Mask must include edited and preserved areas",
          "蒙版须同时包含编辑区和保留区",
          "マスクには編集領域と保持領域が必要です",
        ),
      ),
    );
  const window = draft.parameters.context_window;
  if (!isPrecise(draft) || typeof window !== "string") return;
  const bounds = explicitWindow(normalizeWindow(window));
  if (!bounds) return;
  const [top, left, bottom, right] = bounds;
  const [maskTop, maskLeft, maskBottom, maskRight] = editedBounds;
  if (maskTop < top || maskLeft < left || maskBottom > bottom || maskRight > right)
    throw new Error(
      localize(
        label(
          "Mask edits must stay inside the context window",
          "蒙版编辑区须在上下文区域内",
          "マスクの編集領域をコンテキスト領域内に収めてください",
        ),
      ),
    );
}

function validate(draft: GenerationDraft, source?: ImageDimensions): ModelIssue[] {
  const errors: ModelIssue[] = validateFields(fields, draft);
  const { size, context_window } = values(fields, draft);
  if (typeof size === "string" && !validSize(normalizeSize(size), draft))
    errors.push({ field: "size", message: c("invalidDimensions") });
  if (typeof context_window === "string" && !validWindow(normalizeWindow(context_window), draft, source))
    errors.push({
      field: "context_window",
      message: localize(label("Invalid context window", "上下文区域无效", "コンテキスト領域が無効です")),
    });
  if (isPrecise(draft) && source && source.width * source.height > 8192 ** 2)
    errors.push({ field: "references", message: `${c("inputLimit")}: ≤ 67,108,864 px` });
  if (!draft.prompt.trim()) errors.push({ field: "prompt", message: `${c("promptLimit")}: 1–10000` });
  return errors;
}

function imagePart(name: string, dataUrl: string) {
  const mime = imageSourceMediaType(dataUrl);
  const extension = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
  return { name, dataUrl, fileName: `${name}.${extension}` };
}

export const ideogram46Official: ModelCombination = {
  id: "ideogram-4.6:ideogram",
  family: "Ideogram",
  model: "ideogram-4.6",
  label: "Ideogram 4.6",
  provider: "ideogram",
  protocol: "ideogram",
  creationControl: "native",
  maxReferences: 5,
  referenceLimit: (draft) => (creationMode(draft) === "generate" ? 0 : draft.mask ? 4 : 5),
  mask: "black",
  promptLimit: { min: 1, max: 10000 },
  inputPolicy: (draft) => ({
    mediaTypes: imageTypes,
    validateMask: (coverage) => validateMask(draft, coverage),
    ...(isPrecise(draft)
      ? { maxBytes: 50_000_000, maskBytes: 50_000_000 }
      : { maxBytes: 25_000_000, maskBytes: 25_000_000, maxRatio: 6 }),
  }),
  fields,
  groups: [
    { id: "generation", fields: ["edit_mode", "size", "quality", "num_images", "seed"] },
    { id: "output", fields: ["background"] },
    { id: "advanced", fields: ["magic_prompt", "context_window", "enable_copyright_detection"], collapsed: true },
  ],
  Form: ParameterFields,
  documentationPath: "doc/model/Ideogram/Ideogram-4.6.md",
  outputCount: (parameters) => Number(parameters.num_images || 1),
  validate,
  compile: (context) => {
    const { draft, images, mask } = context;
    const errors = validate(draft, context.imageDimensions?.[0]);
    if (errors.length)
      throw new Error(errors.map((issue) => (typeof issue === "string" ? issue : issue.message)).join("\n"));
    const precise = isPrecise(draft);
    const parameters = values(fields, draft);
    delete parameters.edit_mode;
    if (typeof parameters.size === "string") parameters.size = normalizeSize(parameters.size);
    if (typeof parameters.context_window === "string")
      parameters.context_window = normalizeWindow(parameters.context_window);
    const body = { ...parameters, prompt: context.prompt, async: true };
    const compiled = request(
      "ideogram",
      `https://api.ideogram.ai/v2/image/${precise ? "precise-edit" : "generate"}/ideogram-4-6`,
      body,
    );
    if (images.length) {
      delete compiled.body;
      compiled.multipart = [
        ...Object.entries(body).map(([name, value]) => ({ name, text: String(value) })),
        ...images.map((dataUrl, index) =>
          imagePart(precise ? (index === 0 ? "image" : "reference_images") : "images", dataUrl),
        ),
        ...(mask ? [imagePart("mask", mask)] : []),
      ];
    }
    return compiled;
  },
};
