import type { Json } from "../domain/types";
import type { CompiledRequest } from "../models/types";

/** Read only text-bearing request fields; never persist image bodies or headers. */
export function submittedPrompt(request: CompiledRequest): string {
  if (request.multipart)
    return request.multipart
      .filter((part) => part.name === "prompt" && part.text !== undefined)
      .map((part) => part.text)
      .join("\n");
  const text = (value: Json | undefined): string[] => {
    if (typeof value === "string") return [value];
    if (Array.isArray(value)) return value.flatMap(text);
    if (!value || typeof value !== "object") return [];
    if (request.url === "https://queue.fal.run/google/nano-banana-3/segment" && Array.isArray(value.objects))
      return value.objects.filter((item): item is string => typeof item === "string");
    if (request.url === "https://queue.fal.run/google/nano-banana-3/layer-decomposition" && Array.isArray(value.layers))
      return value.layers.filter((item): item is string => typeof item === "string");
    if (
      request.url === "https://queue.fal.run/google/nano-banana-3/dense-perception" &&
      typeof value.target === "string"
    )
      return [value.target];
    for (const key of ["prompt", "positivePrompt", "text", "text_prompt"])
      if (typeof value[key] === "string") return [value[key] as string];
    const settings = value.settings;
    const structured =
      value.structured_prompt ??
      value.json_prompt ??
      (settings && typeof settings === "object" && !Array.isArray(settings) ? settings.structuredPrompt : undefined);
    if (structured !== undefined) return [JSON.stringify(structured)];
    return ["input", "contents", "messages", "content", "parts"].flatMap((key) => text(value[key]));
  };
  return text(request.body).join("\n");
}
