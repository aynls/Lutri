import type { GalleryEntry } from "../domain/types";
import { importAsset } from "../services/native";
import { refreshGallery } from "../services/store";
import { t } from "../i18n";

export const imageExtensions = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "svg"];
export const isImagePath = (path: string) => imageExtensions.includes(path.split(".").pop()?.toLowerCase() ?? "");
async function importImages<T>(
  items: T[],
  name: (item: T) => string,
  load: (item: T) => Promise<GalleryEntry>,
  onError: (error: unknown) => void,
): Promise<GalleryEntry[]> {
  const entries: GalleryEntry[] = [];
  const failures: string[] = [];
  for (const item of items) {
    try {
      entries.push(await load(item));
    } catch (error) {
      failures.push(`${name(item)} · ${String(error)}`);
    }
  }
  if (entries.length) await refreshGallery(entries.map((entry) => entry.asset.id)).catch(onError);
  if (failures.length) onError(`${t("imageImportFailed")} · ${failures.length}\n${failures.join("\n")}`);
  return entries;
}

export function importPaths(paths: string[], onError: (error: unknown) => void, staged = false) {
  return importImages(
    paths.filter(isImagePath),
    (path) => path.split(/[\\/]/).pop() ?? path,
    (path) => importAsset({ path }, staged),
    onError,
  );
}

export function importFiles(files: File[], onError: (error: unknown) => void, staged = false) {
  return importImages(
    files.filter((file) => file.type.startsWith("image/")),
    (file) => file.name,
    async (file) => {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      return importAsset({ dataUrl }, staged);
    },
    onError,
  );
}
