import { z } from "zod";
import type { Asset, GalleryEntry } from "../../domain/types";
import { assetExists, importAsset, native } from "../native";
import { getState, refreshGallery } from "../store";
import { dimensions, identifier, McpError, pageFields, pagination, success, tool } from "./contracts";

const assetFields = { assetId: z.string(), mediaType: z.string(), ...dimensions };
function assetInfo({ id, mediaType, width, height }: Asset) {
  return { assetId: id, mediaType, width, height };
}

async function assetFilters() {
  const { counts, tags, model, provider } = await native<{
    counts: Record<string, number>;
    tags: string[];
    model: string[];
    provider: string[];
  }>("gallery_facets");
  return {
    boards: getState().boards.map(({ id, name }) => ({ boardId: id, name, count: counts[id] ?? 0 })),
    tags,
    models: model,
    providers: provider,
  };
}

export const assetTools = [
  tool(
    "find_assets",
    "Search favorites and boards. Combine filters or request includeFilters to discover boards, tags, model and provider IDs. Use list_tasks for unlisted creations. Defaults: newest first, limit 20.",
    z.strictObject({
      assetId: identifier.optional(),
      query: z.string().optional().describe("Case-insensitive asset ID fragment."),
      source: z.enum(["generated", "imported"]).optional(),
      favorite: z.boolean().optional(),
      boardId: identifier.optional(),
      tag: identifier.optional(),
      model: identifier.optional(),
      provider: identifier.optional(),
      kind: z.enum(["generation", "import", "upscale"]).optional(),
      orientation: z.enum(["landscape", "portrait", "square"]).optional(),
      from: z.number().int().optional().describe("Inclusive added time, Unix milliseconds."),
      until: z.number().int().optional().describe("Exclusive added time, Unix milliseconds."),
      sort: z.enum(["newest", "oldest", "size"]).optional(),
      includeFilters: z.boolean().optional().describe("Also list filter values across the whole curated gallery."),
      ...pagination,
    }),
    z.object({
      assets: z.array(
        z.object({
          ...assetFields,
          availability: z.string(),
          source: z.string(),
          addedAt: z.number(),
          favorite: z.boolean(),
          boardIds: z.array(z.string()),
          tags: z.array(z.string()).optional(),
          provenance: z
            .object({
              kind: z.string(),
              model: z.string().optional(),
              provider: z.string().optional(),
              taskId: z.string().optional(),
              sourceAssetId: z.string().optional(),
              scale: z.number().optional(),
              tileSize: z.number().optional(),
            })
            .optional(),
        }),
      ),
      filters: z
        .object({
          boards: z.array(z.object({ boardId: z.string(), name: z.string(), count: z.number() })),
          tags: z.array(z.string()),
          models: z.array(z.string()),
          providers: z.array(z.string()),
        })
        .optional(),
      ...pageFields,
    }),
    async ({ assetId, query, source, includeFilters, offset = 0, limit = 20, ...filters }) => {
      const page = await native<{ entries: GalleryEntry[]; total: number }>("gallery_query", {
        query: {
          ...filters,
          ids: assetId ? [assetId] : undefined,
          search: query,
          collection: source,
        },
        offset,
        limit,
      });
      return success({
        assets: page.entries.map(({ asset, availability, source, addedAt, favorite, boardIds, tags, provenance }) => ({
          ...assetInfo(asset),
          availability: availability ?? "unknown",
          source,
          addedAt,
          favorite,
          boardIds,
          tags,
          provenance,
        })),
        filters: includeFilters ? await assetFilters() : undefined,
        total: page.total,
        nextOffset: offset + page.entries.length < page.total ? offset + page.entries.length : null,
      });
    },
    { readOnly: true },
  ),
  tool(
    "get_image",
    "Read any saved image by asset ID, including unlisted results. Returns original dimensions and media type. Defaults to a PNG preview. Use metadata for file availability without image bytes, or original for the full image (SVG as text).",
    z.strictObject({ assetId: identifier, variant: z.enum(["preview", "original", "metadata"]).optional() }),
    z.object({ ...assetFields, available: z.boolean().optional(), returnedMediaType: z.string().optional() }),
    async ({ assetId, variant = "preview" }) => {
      const entries = await native<GalleryEntry[]>("gallery_entries", { ids: [assetId] });
      if (!entries.length) throw new McpError("ASSET_NOT_FOUND", `Image asset not found: ${assetId}`);
      const info = assetInfo(entries[0].asset);
      if (variant === "metadata") return success({ ...info, available: await assetExists(assetId) });
      let dataUrl: string;
      try {
        dataUrl = await native<string>("asset_data", { id: assetId, preview: variant === "preview" });
      } catch {
        throw new McpError("ASSET_UNAVAILABLE", "The image file could not be read.", { assetId });
      }
      const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
      if (!match) throw new McpError("INVALID_IMAGE", "The stored image could not be decoded.");
      const result = success({ ...info, returnedMediaType: match[1] });
      if (match[1] === "image/svg+xml") {
        const text = new TextDecoder().decode(Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0)));
        result.content.push({ type: "text", text });
      } else result.content.push({ type: "image", mimeType: match[1], data: match[2] });
      return result;
    },
    { readOnly: true },
  ),
  tool(
    "import_image",
    "Save an independent local working copy and return its asset ID for subsequent creation. This does not add the image to favorites or boards. Choose one source: an absolute local path or a Base64 data URL.",
    z.strictObject({
      source: z.discriminatedUnion("type", [
        z.strictObject({
          type: z.literal("path"),
          path: z
            .string()
            .regex(/^(?:[A-Za-z]:[\\/]|\\\\|\/)/)
            .describe("Existing absolute image file path."),
        }),
        z.strictObject({
          type: z.literal("dataUrl"),
          dataUrl: z
            .string()
            .regex(/^data:image\/[^;]+;base64,/)
            .describe("Base64 image data URL."),
        }),
      ]),
    }),
    z.object(assetFields),
    async ({ source }) => {
      const entry = await importAsset(source.type === "path" ? { path: source.path } : { dataUrl: source.dataUrl });
      void refreshGallery([entry.asset.id]).catch(() => {});
      return success(assetInfo(entry.asset));
    },
  ),
];
