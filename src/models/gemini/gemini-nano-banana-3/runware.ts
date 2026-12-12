import { aspect, count, format, height, select, width } from "../../fields";
import { runware, take } from "../../requests";
import { dimensionErrors, validateFields, values } from "../../shared";
import type { ModelCombination } from "../../types";
import { background, base, maskSupport, model, ratios, search, size, system, thinking } from "./shared";

// Runware accepts named resolutions or exact pixel pairs, never both.
const dimensions: Record<string, Record<string, string>> = {
  "1K": {
    "1:1": "1024x1024",
    "3:2": "1248x832",
    "2:3": "832x1248",
    "4:3": "1152x864",
    "3:4": "864x1152",
    "4:5": "895x1120",
    "5:4": "1120x895",
    "9:16": "756x1344",
    "16:9": "1344x756",
    "21:9": "1493x640",
    "4:1": "2048x512",
    "1:4": "512x2048",
    "8:1": "2816x352",
    "1:8": "352x2816",
  },
  "2K": {
    "1:1": "2048x2048",
    "3:2": "2496x1664",
    "2:3": "1664x2496",
    "4:3": "2336x1752",
    "3:4": "1752x2336",
    "4:5": "1817x2272",
    "5:4": "2272x1817",
    "9:16": "1530x2720",
    "16:9": "2720x1530",
    "21:9": "3061x1312",
    "4:1": "4096x1024",
    "1:4": "1024x4096",
    "8:1": "5632x704",
    "1:8": "704x5632",
  },
  "4K": {
    "1:1": "4096x4096",
    "3:2": "4992x3328",
    "2:3": "3328x4992",
    "4:3": "4672x3504",
    "3:4": "3504x4672",
    "4:5": "3634x4544",
    "5:4": "4544x3634",
    "9:16": "3060x5440",
    "16:9": "5440x3060",
    "21:9": "6122x2624",
    "4:1": "8192x2048",
    "1:4": "2048x8192",
    "8:1": "11264x1408",
    "1:8": "1408x11264",
  },
  "8K": {
    "1:1": "8192x8192",
    "3:2": "9984x6656",
    "2:3": "6656x9984",
    "4:3": "9344x7008",
    "3:4": "7008x9344",
    "4:5": "7268x9088",
    "5:4": "9088x7268",
    "9:16": "6120x10880",
    "16:9": "10880x6120",
    "21:9": "12244x5248",
    "4:1": "16384x4096",
    "1:4": "4096x16384",
    "8:1": "22528x2816",
    "1:8": "2816x22528",
  },
};
const fields = [
  aspect(ratios),
  size,
  width(512, 2048),
  height(512, 2048),
  background,
  thinking,
  ...search,
  count("numberResults", 20),
  format("outputFormat", ["JPG", "PNG", "WEBP", "SVG"]),
  { ...system, maxLength: 50000 },
  select(
    "safety_tolerance",
    ["Safety tolerance", "审核容忍度", "安全許容度"],
    ["high", "medium", "low", "none", "off"],
  ),
];
export const combination: ModelCombination = {
  ...base,
  ...maskSupport,
  id: model + ":runware",
  provider: "runware",
  protocol: "runware",
  fields,
  promptLimit: { min: 3, max: 45000 },
  inputPolicy: { ...maskSupport.inputPolicy, maxBytes: 20 * 1024 * 1024, maskBytes: 20 * 1024 * 1024 },
  initialRecovery: (id) => ({ remoteId: id }),
  validate(draft) {
    const p = draft.parameters;
    const errors = [...validateFields(fields, draft), ...dimensionErrors(p)];
    const svg = p.outputFormat === "SVG";
    if (draft.prompt.length < 3 || draft.prompt.length > 45000) errors.push("prompt: 3–45000");
    if ((p.width || p.height) && (p.aspect_ratio || p.resolution || draft.mask || svg))
      errors.push("width + height / aspect_ratio + resolution");
    if ((svg || draft.mask) && (p.resolution === "4K" || p.resolution === "8K")) errors.push("SVG / mask: 1K, 2K");
    if (svg && (draft.mask || p.enable_image_search || p.enable_web_search)) errors.push("SVG × mask / search");
    if (p.background === "transparent" && p.outputFormat === "JPG") errors.push("transparent: PNG / WebP / SVG");
    return errors;
  },
  compile(context) {
    const p = values(fields, context.draft);
    if (p.aspect_ratio) {
      const pair = dimensions[String(p.resolution ?? "1K")][String(p.aspect_ratio)];
      [p.width, p.height] = pair.split("x").map(Number);
      delete p.aspect_ratio;
      delete p.resolution;
    } else if (!p.width && !p.resolution) p.resolution = "1K";
    if (p.background === "transparent" && !p.outputFormat) p.outputFormat = "PNG";
    const settings = take(p, {
      background: "background",
      thinking_level: "thinkingLevel",
      enable_web_search: "webSearch",
      enable_image_search: "imageSearch",
      system_prompt: "systemPrompt",
      safety_tolerance: "safetyTolerance",
    });
    return runware("google:gemini-nano-banana@3", p, context, settings);
  },
};
