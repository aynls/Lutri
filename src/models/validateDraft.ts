import type { GenerationDraft } from "../domain/types";
import { combinationById } from ".";
import { t } from "../i18n";
import { c } from "../create/messages";
import type { DraftIssue } from "./types";
import { creationIssues } from "./creation";
import { referenceLimit, regionLimit } from "./shared";

export function validateDraft(draft: GenerationDraft, maxRequests: number, targets?: Map<string, string>): string[] {
  return [...new Set(draftIssues(draft, maxRequests, targets).map((issue) => issue.message))];
}

export function draftIssues(draft: GenerationDraft, maxRequests: number, targets?: Map<string, string>): DraftIssue[] {
  const combination = combinationById(draft.combinationId);
  const errors = creationIssues(draft, combination);
  const add = (code: string, path: string, message: string) => errors.push({ code, path, message });
  const supported = new Set(combination.fields.map((field) => field.key));
  for (const issue of combination.validate(draft)) {
    if (typeof issue === "string") add("INVALID_CREATION", "", issue);
    else {
      targets?.set(issue.message, issue.field);
      add("INVALID_CREATION", supported.has(issue.field) ? `parameters.${issue.field}` : issue.field, issue.message);
    }
  }
  if (
    draft.parameters.layer_decomposition === true &&
    (typeof draft.layerOutputDirectory !== "string" || !draft.layerOutputDirectory.trim())
  )
    add("OUTPUT_DIRECTORY_REQUIRED", "layerOutputDirectory", c("layerDirectoryRequired"));
  for (const key of Object.keys(draft.parameters))
    if (!supported.has(key)) add("UNKNOWN_PARAMETER", `parameters.${key}`, `Unsupported parameter: ${key}`);
  const references = new Set(draft.references.map((reference) => reference.id));
  if (references.size !== draft.references.length)
    add("DUPLICATE_REFERENCE_ID", "references", "Reference IDs must be unique");
  if (draft.references.some((reference) => reference.purpose !== "reference"))
    add("UNSUPPORTED_PURPOSE", "references", c("unsupportedPurpose"));
  if (
    draft.inputPreparation?.maxEdge !== undefined &&
    (!Number.isSafeInteger(draft.inputPreparation.maxEdge) ||
      draft.inputPreparation.maxEdge < 256 ||
      draft.inputPreparation.maxEdge > 8192)
  )
    add("INVALID_INPUT_SIZE", "inputPreparation.maxEdge", `${c("maxEdge")}: 256–8192`);
  if (!Number.isSafeInteger(draft.requestCount) || draft.requestCount < 1)
    add("INVALID_REQUEST_COUNT", "requestCount", `${t("requestCount")} ≥ 1`);
  else if (draft.requestCount > maxRequests)
    errors.push({
      code: "REQUEST_LIMIT_EXCEEDED",
      path: "requestCount",
      actual: draft.requestCount,
      maximum: maxRequests,
      message: `${t("requestCount")} ≤ ${maxRequests}`,
    });
  const maxReferences = referenceLimit(combination, draft);
  if (draft.references.length > maxReferences && !errors.some((issue) => issue.code === "SINGLE_EDIT_IMAGE_REQUIRED"))
    errors.push({
      code: "REFERENCE_LIMIT_EXCEEDED",
      path: "references",
      actual: draft.references.length,
      maximum: maxReferences,
      message: `${t("references")} ≤ ${maxReferences}`,
    });
  if (draft.mask && !combination.mask) add("MASK_UNSUPPORTED", "mask", t("unsupportedMask"));
  else if (draft.mask && !combination.creationControl && draft.references[0]?.id !== draft.mask.referenceId)
    add("MASK_TARGET_MISMATCH", "mask.referenceId", t("maskFirstReference"));
  if (draft.regions.length && !combination.regions) add("REGIONS_UNSUPPORTED", "regions", t("unsupportedRegions"));
  else if (draft.regions.length > regionLimit(combination))
    errors.push({
      code: "REGION_LIMIT_EXCEEDED",
      path: "regions",
      actual: draft.regions.length,
      maximum: regionLimit(combination),
      message: `${t("regions")} ≤ ${regionLimit(combination)}`,
    });
  const ids = new Set<string>();
  for (const [index, region] of draft.regions.entries()) {
    const path = `regions.${index}`;
    if (!/^[A-Za-z0-9_]+$/.test(region.id) || ids.has(region.id))
      add("INVALID_REGION_ID", `${path}.id`, t("regionNameError"));
    ids.add(region.id);
    if (region.referenceId && !references.has(region.referenceId))
      add("UNKNOWN_REFERENCE", `${path}.referenceId`, `${t("missing")}: ${region.id}`);
    if (region.targetReferenceId && !references.has(region.targetReferenceId))
      add("UNKNOWN_REFERENCE", `${path}.targetReferenceId`, `${t("missing")}: ${region.id}`);
    if (region.targetReferenceId && (combination.regions !== "seedream" || !region.target))
      add("INVALID_REGION_TARGET", `${path}.targetReferenceId`, `${t("target")}: ${region.id}`);
    if (region.source && !region.referenceId)
      add("REGION_REFERENCE_REQUIRED", `${path}.referenceId`, `${t("source")}: ${region.id}`);
    if (!region.target && !(region.source && region.referenceId))
      add("REGION_TARGET_REQUIRED", `${path}.target`, `${t("target")}: ${region.id}`);
    for (const key of ["source", "target"] as const) {
      const rectangle = region[key];
      if (
        rectangle &&
        (rectangle.length !== 4 ||
          rectangle.some((value) => !Number.isFinite(value) || value < 0 || value > 1000) ||
          rectangle[0] >= rectangle[2] ||
          rectangle[1] >= rectangle[3])
      )
        add("INVALID_RECTANGLE", `${path}.${key}`, `${t("regions")}: ${region.id}`);
    }
  }
  return errors;
}
