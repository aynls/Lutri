import type { Parameters } from "../../../domain/types";
import { label } from "../../../i18n";
import type { ImageTask } from "../../types";

const labels = {
  instance_segmentation: label("Instance map", "实例分割图", "インスタンス分割図"),
  metric_depth: label("Depth map", "深度图", "深度マップ"),
  surface_normals: label("Normal map", "法线图", "法線マップ"),
};

type MapKind = keyof typeof labels;
const kinds = Object.keys(labels) as MapKind[];
export const perceptionTasks: ImageTask[] = kinds.map((field) => ({
  field,
  value: true,
  prompt: "optional",
  minReferences: 1,
  maxReferences: 1,
  label: labels[field],
}));

export function mapKind(parameters: Parameters) {
  return kinds.find((kind) => parameters[kind] === true);
}

// Gemini's documented RGB conventions. All channels except fal use instructions
// with ordinary image generation, so there is no extra native task field.
export function mapPrompt(kind: MapKind, prompt: string) {
  const format =
    "Return just one lossless PNG map aligned pixel-for-pixel to the source. Match its framing. No labels, borders or legend.";
  if (kind === "instance_segmentation")
    return [
      "Create an instance segmentation map. Give each instance of the requested category a unique, flat, vivid RGB color. Fill every other pixel black. No texture, shading, outlines or gradients.",
      "Target category: " + (prompt.trim() || "all foreground objects"),
      format,
    ].join("\n");
  const instruction =
    kind === "metric_depth"
      ? "Estimate metric depth for every pixel. Encode distance in meters by interpolating this color scale smoothly. 0 black, 0.38 dark red, 0.80 red, 1.28 orange, 1.83 yellow, 2.47 yellow-green, 3.23 green, 4.14 aquamarine, 5.28 cyan, 6.73 sky blue, 8.71 blue, 11.6 violet, 16.5 magenta, 27.4 pink, 50 pale pink, infinity white. Remove surface colors and shadows."
      : "Estimate a camera-space surface normal vector per pixel. Encode unit vectors as RGB. Facing the camera = (128,128,255), left = (255,128,128), right = (0,128,128), up = (128,255,128), down = (128,0,128). Vary smoothly over curved surfaces without texture or lighting.";
  return [instruction, prompt.trim(), format].filter(Boolean).join("\n");
}
