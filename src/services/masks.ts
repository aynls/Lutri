import { t } from "../i18n";
import type { InputPolicy } from "../models/types";
import type { ImageDimensions } from "./native";

export function maskDimensionError(mask: ImageDimensions, source: ImageDimensions, tolerance?: number) {
  if (tolerance === undefined)
    return mask.width === source.width && mask.height === source.height ? undefined : t("maskSizeError");

  const target = source.width * mask.height;
  if (Math.abs(mask.width * source.height - target) <= tolerance * target) return undefined;
  return tolerance ? `${t("maskAspectRatioError")} (±${tolerance * 100}%)` : t("maskAspectRatioError");
}

export function prepareMask(
  canvas: HTMLCanvasElement,
  direction: "alpha" | "black" | "white",
  validate: InputPolicy["validateMask"],
): string {
  if (direction === "white" && !validate) return canvas.toDataURL("image/png");
  const context = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const pixels = context.getImageData(0, 0, width, height);
  const { data } = pixels;
  let top = height;
  let left = width;
  let bottom = 0;
  let right = 0;
  let hasUnedited = false;
  for (let i = 0; i < data.length; i += 4) {
    const value = 255 - data[i];
    if (validate) {
      if (value < 128) {
        const x = (i / 4) % width;
        const y = Math.floor(i / 4 / width);
        top = Math.min(top, y);
        left = Math.min(left, x);
        bottom = y + 1;
        right = Math.max(right, x + 1);
      } else hasUnedited = true;
    }
    if (direction === "alpha") {
      data[i] = data[i + 1] = data[i + 2] = 0;
      data[i + 3] = value;
    } else if (direction === "black") data[i] = data[i + 1] = data[i + 2] = value;
  }
  validate?.({ editedBounds: bottom > top ? [top, left, bottom, right] : undefined, hasUnedited });
  if (direction !== "white") context.putImageData(pixels, 0, 0);
  return canvas.toDataURL("image/png");
}
