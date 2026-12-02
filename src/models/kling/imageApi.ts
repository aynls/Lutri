import type { GenerationDraft, Json, Parameters } from "../../domain/types";
import type { CompileContext, InputPolicy } from "../types";
import { isPage, klingFields, outputMode } from "./shared";

const imageId = (index: number) => `image_${index}`;

export const klingImageApi = {
  fields: klingFields(9),
  imageLabel: (index: number) => `@${imageId(index)}`,
  promptLimits: (draft: GenerationDraft): [number, number] => (isPage(draft) ? [166_000, 71_000] : [50_000, 21_000]),
  inputPolicy: {
    minEdge: 300,
    maxRatio: 2.5,
    maxBytes: 30_000_000,
    mediaTypes: ["image/jpeg", "image/png"],
  } satisfies InputPolicy,
};

export function klingImageBody(
  context: CompileContext,
  parameters: Parameters,
): { contents: Json[]; settings: Parameters } {
  const contents: Json[] = [
    { type: "prompt", text: context.prompt },
    ...context.images.map((image, index) => ({
      type: "refer_image",
      id: imageId(index + 1),
      url: image.startsWith("data:") ? image.slice(image.indexOf(",") + 1) : image,
    })),
  ];
  const mode = outputMode(parameters);
  if (mode === "webpage") {
    if (parameters.subjectImage)
      contents.push({ type: "subject_refer_image", id: "subject_image", url: parameters.subjectImage });
    if (parameters.styleImage)
      contents.push({ type: "style_refer_image", id: "style_image", url: parameters.styleImage });
  }
  if (mode === "ecommerce" || mode === "webpage")
    return {
      contents,
      settings: {
        skill: mode,
        resolution: String(parameters.pageResolution ?? "1K").toLowerCase(),
        ...(parameters.pageLength ? { length: parameters.pageLength } : {}),
      },
    };

  return {
    contents,
    settings: {
      resolution: String(parameters.resolution ?? "2K").toLowerCase(),
      aspect_ratio: parameters.aspect_ratio ?? "auto",
      ...(mode === "series"
        ? { result_type: "series", series_amount: parameters.seriesLength ?? "auto" }
        : { result_type: "single", n: parameters.numberResults ?? 1 }),
    },
  };
}
