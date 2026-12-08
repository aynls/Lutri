import type { GenerationTask } from "../domain/types";
import { displayPrompt } from "../domain/references";
import { parameterAssetIds } from "../services/parameterAssets";

export type RelatedHistoryScope = { assetId: string; nonce: string };

export function taskUsesAsset(task: GenerationTask, assetId: string): boolean {
  return (
    task.results.some((result) => result.assetId === assetId) ||
    task.draft.references.some((reference) => reference.assetId === assetId) ||
    task.draft.mask?.assetId === assetId ||
    parameterAssetIds(task.draft.parameters).includes(assetId)
  );
}

export function taskMatchesQuery(task: GenerationTask, query: string): boolean {
  return (
    !query ||
    task.id.includes(query) ||
    task.batchId.includes(query) ||
    displayPrompt(task.draft).toLowerCase().includes(query) ||
    task.draft.references.some((reference) => reference.assetId.includes(query)) ||
    task.draft.mask?.assetId.includes(query) === true ||
    parameterAssetIds(task.draft.parameters).some((id) => id.includes(query)) ||
    task.results.some((result) => result.assetId?.includes(query))
  );
}
