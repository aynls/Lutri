import { c } from "../../../create/messages";
import type { GenerationDraft } from "../../../domain/types";
import { label, localize, t } from "../../../i18n";
import { number, select, toggle } from "../../fields";
import { validateFields, values } from "../../shared";
import { compileFalTask } from "./fal";
import { targets } from "./shared";
import type { CompileContext, FieldDefinition, ImageTask, ModelCombination } from "../../types";
import { clearUpscalePrompt, upscaleErrors, upscaleInputs, upscaleTask, upscaling } from "./upscale";
import { mapKind, mapPrompt, perceptionTasks } from "./perception";

const separating = (draft: GenerationDraft) => draft.parameters.layer_decomposition === true;
const segmenting = (draft: GenerationDraft) => draft.parameters.object_segmentation === true;
const vectorizing = (draft: GenerationDraft) =>
  draft.parameters.svg_layering === true || draft.parameters.outputFormat === "SVG";
const taskFields = new Set([
  "aspect_ratio",
  "resolution",
  "thinking_level",
  "seed",
  "safety_tolerance",
  "sync_mode",
  "uploadImagesToStorage",
]);

const layerRange = label(
  "Enter 3–6 layers, background first",
  "请填写 3–6 层，首行为背景",
  "背景から順に3～6層を入力してください",
);

function layerPrompt(prompt: string, count?: number) {
  const lines = count === undefined ? targets(prompt) : undefined;
  return [
    `Separate this image into exactly ${count ?? lines?.length} full-canvas PNG layers, returned individually from back to front.`,
    "First return the opaque background with foreground elements removed and the missing areas filled in.",
    "Then return each foreground group on a transparent canvas. Preserve its original position and scale. Do not crop, recenter or include a composite.",
    lines ? lines.map((line, index) => `Layer ${index}: ${line}`).join("\n") : prompt,
  ]
    .filter(Boolean)
    .join("\n");
}

function segmentPrompt(objects: string[], centered: boolean, marked: boolean) {
  if (marked && !objects.length) objects = ["The single object indicated by the mark in Image 2."];
  return [
    marked
      ? "Image 1 is the clean source. Image 2 marks the target. Use it only as a guide. Never copy the marks."
      : "",
    `Extract these ${objects.length} subjects from Image 1. Return one separate transparent RGBA PNG per subject in order. Exclude all other objects.`,
    centered
      ? "Center the subject with even transparent margins."
      : "Keep the original canvas, position and scale without cropping.",
    ...objects.map((object, i) => `${i + 1}. ${object}`),
  ]
    .filter(Boolean)
    .join("\n");
}

export function withImageTasks(combination: ModelCombination): ModelCombination {
  const { provider } = combination;
  const layers = provider !== "openrouter";
  const maxObjects = provider === "fal" ? 10 : provider === "google" || provider === "comfy" ? undefined : 1;
  const imageTasks: ImageTask[] = [];
  if (layers)
    imageTasks.push({
      field: "layer_decomposition",
      value: true,
      label: label("Separate layers", "图层拆分", "レイヤー分離"),
      prompt: "optional",
      promptRequiredWhen: "layer_list",
      minReferences: 1,
      maxReferences: 1,
    });
  imageTasks.push({
    field: "object_segmentation",
    value: true,
    promptOptionalWhen: "marked_image",
    minReferences: 1,
    maxReferences: 2,
    maxObjects,
    label: label("Extract objects", "对象分割", "オブジェクト抽出"),
  });
  if (provider !== "openrouter")
    imageTasks.push({
      field: provider === "runware" ? "outputFormat" : "svg_layering",
      value: provider === "runware" ? "SVG" : true,
      operation: "svg_layering",
      minReferences: 0,
      maxReferences: combination.maxReferences,
      label: label("Layered SVG", "分层 SVG", "レイヤー付き SVG"),
      resolutions: provider === "runware" ? ["1K", "2K"] : undefined,
    });
  // Comfy lists UPSCALE in its schema but rejects even image-only requests.
  if (provider === "google" || provider === "fal" || provider === "runware")
    imageTasks.push({ ...upscaleTask, maxReferences: provider === "runware" ? 1 : combination.maxReferences });
  if (provider !== "openrouter") imageTasks.push(...perceptionTasks);
  const selected = (draft: GenerationDraft) =>
    imageTasks.filter(({ field, value }) => draft.parameters[field] === value);
  const controls: FieldDefinition[] = imageTasks
    .filter((task) => task.value === true)
    .map(({ field, label }) => ({
      key: field,
      label,
      kind: "toggle",
    }));
  if (layers)
    controls.push(
      {
        ...toggle("layer_list", ["One layer per line", "每行一层", "1行に1レイヤー"], {
          default: false,
          allowDefault: false,
        }),
        visible: separating,
      },
      {
        ...number("num_layers", ["Layers", "图层数", "レイヤー数"], 3, 6),
        default: 4,
        allowDefault: false,
        visible: (draft) => separating(draft) && !draft.parameters.layer_list,
      },
    );
  controls.push(
    {
      ...select("placement", ["Placement", "对象位置", "配置"], ["original", "centered"]),
      default: "original",
      allowDefault: false,
      visible: segmenting,
      optionLabels: { original: label("Original", "原位", "元の位置"), centered: label("Centered", "居中", "中央") },
    },
    {
      ...toggle("marked_image", ["Image 2 as visual guide", "图 2 为标注图", "画像2を目印に使用"], {
        default: false,
        allowDefault: false,
      }),
      visible: segmenting,
    },
  );
  const providerFields = combination.fields.map((field) => ({
    ...field,
    visible(draft: GenerationDraft) {
      if (field.visible && !field.visible(draft)) return false;
      if (upscaling(draft))
        return [
          "resolution",
          "mime_type",
          "outputFormat",
          "output_format",
          "sync_mode",
          "safety_tolerance",
          "uploadImagesToStorage",
        ].includes(field.key);
      if (separating(draft) || segmenting(draft)) return taskFields.has(field.key);
      if (mapKind(draft.parameters)) return field.key !== "aspect_ratio" && taskFields.has(field.key);
      if (vectorizing(draft))
        return taskFields.has(field.key) || ["system_prompt", "outputFormat", "numberResults"].includes(field.key);
      return true;
    },
  }));
  const fields = [...controls, ...providerFields];

  function prepare(context: CompileContext): CompileContext {
    const { draft } = context;
    const parameters = values(providerFields, draft);
    if (upscaling(draft)) {
      parameters.resolution = upscaleInputs(combination, context);
      parameters.upscale = true;
      return { ...context, prompt: "", draft: { ...draft, parameters } };
    }
    if (vectorizing(draft)) {
      if (provider !== "runware") parameters.svg_layering = true;
      return { ...context, draft: { ...draft, parameters } };
    }
    const map = mapKind(draft.parameters);
    if (!separating(draft) && !segmenting(draft) && !map) return context;
    const { num_layers, layer_decomposition, object_segmentation, placement, marked_image } = values(controls, draft);
    if (layer_decomposition || map) parameters.thinking_level ??= "high";
    if (object_segmentation) parameters.background = "transparent";
    if (provider === "runware") parameters.outputFormat = "PNG";
    else if (provider !== "openrouter") parameters.mime_type = "image/png";
    return {
      ...context,
      prompt: map
        ? mapPrompt(map, context.prompt)
        : layer_decomposition
          ? layerPrompt(context.prompt, typeof num_layers === "number" ? num_layers : undefined)
          : segmentPrompt(targets(context.prompt), placement === "centered", !!marked_image),
      draft: { ...context.draft, parameters },
    };
  }

  return {
    ...combination,
    imageTasks,
    fields,
    groups: combination.groups?.map((group) =>
      group.id === "generation"
        ? { ...group, fields: [...controls.map((field) => field.key), ...group.fields] }
        : group,
    ),
    layerDecomposition: layers
      ? {
          maxLayers: 5,
          fullCanvas: true,
          layerNames: (draft) => (draft.parameters.layer_list ? targets(draft.prompt) : undefined),
        }
      : undefined,
    referenceLimit(draft) {
      if (segmenting(draft)) return draft.parameters.marked_image ? 2 : 1;
      return selected(draft)[0]?.maxReferences ?? combination.maxReferences;
    },
    batch: combination.batch ? { ...combination.batch, prepare } : undefined,
    outputCount: (p, prompt = "") =>
      p.layer_decomposition || p.svg_layering || mapKind(p)
        ? 1
        : p.object_segmentation
          ? Math.max(1, targets(prompt).length)
          : combination.outputCount(p),
    measurePrompt(draft) {
      const counter = String(draft.prompt.length);
      if (upscaling(draft) && draft.prompt.trim()) {
        const error = localize(clearUpscalePrompt);
        return { counter, error, limits: error };
      }
      if (separating(draft) && draft.parameters.layer_list) {
        const count = targets(draft.prompt).length;
        return {
          counter: String(count),
          placeholder: localize(
            label("One layer per line, background first", "每行一层，从背景开始", "背景から順に1行に1レイヤー"),
          ),
          limits: localize(label("3–6 layers", "3–6 层", "3～6レイヤー")),
          error: count < 3 || count > 6 ? localize(layerRange) : undefined,
        };
      }
      if (separating(draft))
        return {
          counter,
          placeholder: localize(
            label("Layer instructions (optional)", "图层拆分要求（可选）", "レイヤーの分け方（任意）"),
          ),
        };
      if (draft.parameters.instance_segmentation)
        return {
          counter,
          placeholder: localize(label("Object category (optional)", "对象类别（可选）", "対象の種類（任意）")),
        };
      if (mapKind(draft.parameters))
        return {
          counter,
          placeholder: localize(label("Additional instructions (optional)", "补充要求（可选）", "追加の指示（任意）")),
        };
      if (!segmenting(draft)) return undefined;
      const count = targets(draft.prompt).length;
      const limit = maxObjects;
      const guided = draft.parameters.marked_image === true;
      return {
        counter: limit ? `${count || Number(guided)} / ${limit}` : String(count || Number(guided)),
        placeholder: localize(
          guided
            ? label("Marked object (optional)", "标注对象说明（可选）", "マークした対象の説明（任意）")
            : label("Describe the object to extract", "描述要提取的对象", "抽出する対象を入力"),
        ),
        limits: localize(
          maxObjects !== 1
            ? label("One object per line", "每行一个对象", "1行に1つの対象")
            : label("One object", "单个对象", "対象は1つ"),
        ),
        error: limit && count > limit ? `≤ ${limit}` : undefined,
      };
    },
    validate(draft) {
      const tasks = selected(draft);
      if (!tasks.length) return [...validateFields(controls, draft), ...combination.validate(draft)];
      const errors = validateFields(fields, draft);
      if (tasks.length > 1)
        errors.push(localize(label("Choose one task", "请选择一种任务", "タスクを1つ選択してください")));
      const { resolutions } = tasks[0];
      if (resolutions && draft.parameters.resolution && !resolutions.includes(String(draft.parameters.resolution)))
        errors.push(`${localize(tasks[0].label)}: ${resolutions.join(", ")}`);
      if (upscaling(draft)) errors.push(...upscaleErrors(draft));
      if (mapKind(draft.parameters)) {
        if (draft.references.length !== 1) errors.push(c("singleEditImage"));
        if (provider === "fal" && draft.parameters.instance_segmentation && draft.prompt.length > 5000)
          errors.push(`${c("promptLimit")}: ≤ 5000`);
      }
      if (vectorizing(draft)) {
        const min = combination.promptLimit?.min ?? 1;
        if (draft.prompt.trim().length < min) errors.push(`${c("promptLimit")}: ≥ ${min}`);
      }
      if (separating(draft) && draft.references.length !== 1) errors.push(c("singleLayerSource"));
      if (separating(draft) && draft.parameters.layer_list) {
        const count = targets(draft.prompt).length;
        if (count < 3 || count > 6) errors.push(localize(layerRange));
      }
      if (segmenting(draft)) {
        const count = targets(draft.prompt).length;
        if (!count && !draft.parameters.marked_image)
          errors.push(
            localize(label("Enter an object to extract", "请输入要提取的对象", "抽出する対象を入力してください")),
          );
        if (maxObjects && count > maxObjects)
          errors.push(
            localize(
              maxObjects === 1
                ? label("One object per request", "每次仅提取一个对象", "1回に1つの対象のみ抽出できます")
                : label(`Up to ${maxObjects} objects`, `最多 ${maxObjects} 个对象`, `対象は最大${maxObjects}個`),
            ),
          );
        if (draft.parameters.marked_image) {
          if (draft.references.length !== 2)
            errors.push(
              localize(
                label(
                  "Add the original, then the marked copy",
                  "请依次添加原图和标注图",
                  "元画像、マーク付き画像の順に追加してください",
                ),
              ),
            );
        } else if (draft.references.length !== 1) errors.push(c("singleEditImage"));
      }
      if (draft.mask) errors.push(t("unsupportedMask"));
      if (combination.promptLimit && draft.prompt.length > combination.promptLimit.max)
        errors.push(`${c("promptLimit")}: ≤ ${combination.promptLimit.max}`);
      return errors;
    },
    compile(context) {
      if (!selected(context.draft).length) return combination.compile(context);
      if (provider === "fal")
        return compileFalTask(context, values(providerFields, context.draft), values(controls, context.draft));
      return combination.compile(prepare(context));
    },
  };
}
