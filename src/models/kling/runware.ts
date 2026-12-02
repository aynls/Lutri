import { format, number } from "../fields";
import { runware, take } from "../requests";
import { isPage, klingFields, klingImage, klingResolutions, outputMode } from "./shared";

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

export const klingImage40Runware = klingImage({
  provider: "runware",
  protocol: "runware",
  fields: [
    ...klingFields(20, true),
    format("outputFormat", ["JPG", "PNG", "WEBP"]),
    number("outputQuality", ["Compression quality", "压缩质量", "圧縮品質"], 20, 99),
  ],
  imageLabel: (index) => `<<<image_${index}>>>`,
  promptLimits: (draft) => {
    const [ascii, nonAscii] = isPage(draft)
      ? [166_000, 71_000]
      : draft.references.length >= 8
        ? [10_000, 4_200]
        : [50_000, 21_000];
    return [ascii, nonAscii, draft.references.length ? 10_000 : undefined];
  },
  inputPolicy: {
    minEdge: 300,
    maxRatio: 2.5,
    maxBytes: 30_000_000,
    mediaTypes: ["image/jpeg", "image/png", "image/webp"],
  },
  documentationPath: "doc/model/Kling/Kling-Image-4.0-Runware.md",
  initialRecovery: (id) => ({ remoteId: id }),
  compile(context, parameters) {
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
      const [width, height] =
        sizes[ratio as keyof typeof sizes][klingResolutions.indexOf(tier as (typeof klingResolutions)[number])];
      parameters.width = width;
      parameters.height = height;
      delete parameters.resolution;
    }
    return runware("klingai:kling-image@4.0", parameters, context, settings, inputs);
  },
});
