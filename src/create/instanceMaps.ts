import type { GenerationTask } from "../domain/types";

export function instanceMapsFor(tasks: GenerationTask[], sourceId: string) {
  return tasks
    .filter(
      ({ draft, historyDeletedAt }) =>
        !historyDeletedAt &&
        draft.parameters.instance_segmentation === true &&
        draft.references.length === 1 &&
        draft.references[0].assetId === sourceId,
    )
    .flatMap((task) =>
      task.results.flatMap((result) =>
        result.status === "saved" && result.assetId
          ? [{ id: result.assetId, prompt: task.draft.prompt.trim(), createdAt: task.createdAt }]
          : [],
      ),
    )
    .sort((a, b) => b.createdAt - a.createdAt);
}

// Even lossless model outputs contain small variations within a single flat fill.
// A click toggles that color in the working mask. The source and map are read-only.
export function toggleInstance(map: ImageData, mask: ImageData, x: number, y: number) {
  const { width, height, data } = map;
  if (width !== mask.width || height !== mask.height || x < 0 || x >= width || y < 0 || y >= height) return false;
  const point = 4 * (Math.floor(y) * width + Math.floor(x));
  const r = data[point],
    g = data[point + 1],
    b = data[point + 2];
  const tolerance = 32;
  if (data[point + 3] < 128 || Math.max(r, g, b) < tolerance) return false;
  const value = mask.data[point] >= 128 ? 0 : 255;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const dr = data[i] - r,
      dg = data[i + 1] - g,
      db = data[i + 2] - b;
    if (dr * dr + dg * dg + db * db > tolerance * tolerance) continue;
    mask.data[i] = mask.data[i + 1] = mask.data[i + 2] = value;
    mask.data[i + 3] = 255;
  }
  return true;
}
