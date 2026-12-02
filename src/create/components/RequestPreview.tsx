import { useEffect, useState } from "react";
import type { GenerationDraft, Json } from "../../domain/types";
import { compilePrompt } from "../../domain/references";
import { t } from "../../i18n";
import type { CompileContext, ModelCombination } from "../../models/types";
import { assetDimensions, type ImageDimensions } from "../../services/native";
import { preparedDimensions } from "../prepareInputs";
import { RememberedDetails } from "./RememberedDetails";
import { orderedCreationDraft } from "../../models/creation";
import { compileBatchRequest } from "../../batch/capabilities";

interface PreviewProps {
  combination: ModelCombination;
  draft: GenerationDraft;
  configuration: CompileContext["configuration"];
  batch?: boolean;
}

export function RequestPreview(props: PreviewProps) {
  const { id } = props.combination;
  return (
    <RememberedDetails key={id} name={`${id}.preview`} title={t("requestPreview")} className="request-preview">
      {() => <PreviewBody {...props} />}
    </RememberedDetails>
  );
}

function PreviewBody({ combination, draft, configuration, batch = false }: PreviewProps) {
  const assetKey = JSON.stringify([...new Set(draft.references.map((reference) => reference.assetId))].sort());
  const [sizes, setSizes] = useState<{ key: string; byId: Map<string, ImageDimensions | undefined> }>();
  useEffect(() => {
    const ids = JSON.parse(assetKey) as string[];
    if (!ids.length) return;
    let active = true;
    void Promise.all(ids.map(async (id) => [id, await assetDimensions(id).catch(() => undefined)] as const)).then(
      (entries) => {
        if (active) setSizes({ key: assetKey, byId: new Map(entries) });
      },
    );
    return () => {
      active = false;
    };
  }, [assetKey]);
  if (draft.references.length && sizes?.key !== assetKey) return <span className="spinner" />;
  let url = "",
    body: Json | undefined,
    error = "";
  try {
    draft = orderedCreationDraft(draft, combination);
    const imageDimensions = draft.references.map((reference) => {
      const size = sizes?.byId.get(reference.assetId);
      return size ? preparedDimensions(size.width, size.height, draft, combination) : undefined;
    });
    const context = {
      draft,
      prompt: compilePrompt(draft, draft.references),
      images: imageDimensions.map(
        (size, index) => `<image ${index + 1}${size ? ` · ${size.width} × ${size.height}` : ""}>`,
      ),
      imageDimensions,
      mask: draft.mask ? "<mask>" : undefined,
      taskId: "<task>",
      configuration,
    };
    const compiled = combination.compile(context);
    url = `${compiled.method} ${compiled.url}`;
    body = compiled.multipart
      ? compiled.multipart.map((part) => ({
          name: part.name,
          ...(part.text !== undefined ? { text: part.text } : {}),
          ...(part.dataUrl !== undefined ? { data: "<image>" } : {}),
          ...(part.fileName !== undefined ? { fileName: part.fileName } : {}),
        }))
      : compiled.body;
    if (batch) {
      const preview = compileBatchRequest(combination, context);
      url = `Batch · ${preview.endpoint}`;
      body = preview.body as Json;
    }
  } catch (exception) {
    error = String(exception);
  }
  return error ? (
    <p className="muted">{error}</p>
  ) : (
    <pre>
      {url}
      {"\n\n"}
      {JSON.stringify(body, null, 2)}
    </pre>
  );
}
