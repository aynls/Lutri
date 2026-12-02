import { fal, take } from "../requests";
import { isPage, klingFields, klingImage, outputMode } from "./shared";

export const klingImage40Fal = klingImage({
  provider: "fal",
  protocol: "fal",
  fields: klingFields(9),
  imageLabel: (index) => `@Image${index}`,
  promptLimits: (draft) => {
    if (isPage(draft)) return [166_000, 166_000];
    return draft.references.length >= 8 ? [10_000, 4_200] : [50_000, 50_000];
  },
  inputPolicy: {
    minEdge: 300,
    maxRatio: 2.5,
    maxBytes: 30 * 1024 * 1024,
    mediaTypes: ["image/jpeg", "image/png", "image/webp"],
  },
  documentationPath: "doc/model/Kling/Kling-Image-4.0-fal.md",
  compile(context, parameters) {
    const mode = outputMode(parameters);
    if (mode === "ecommerce" || mode === "webpage") {
      const settings = take(parameters, {
        pageResolution: "resolution",
        pageLength: "length",
        subjectImage: "subject_image_url",
        styleImage: "style_image_url",
      });
      return fal("kling/v4/long-image", { skill: mode, ...settings }, context);
    }

    const settings = take(parameters, { resolution: "resolution", aspect_ratio: "aspect_ratio" });
    if (mode === "series") {
      settings.result_type = "series";
      settings.series_amount = parameters.seriesLength ?? "auto";
    } else {
      settings.result_type = "single";
      Object.assign(settings, take(parameters, { numberResults: "num_images" }));
    }
    return fal(`kling/v4/${context.images.length ? "image-to-image" : "text-to-image"}`, settings, context);
  },
});
