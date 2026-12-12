import { useRef, useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpIcon,
  ArrowDownIcon,
  ArrowLineUpIcon,
  PlusIcon,
  XIcon,
  PencilSimpleIcon,
  BoundingBoxIcon,
} from "@phosphor-icons/react";
import type { GalleryEntry, GenerationDraft } from "../../domain/types";
import { removeReference } from "../../domain/references";
import { t } from "../../i18n";
import { AssetImage } from "../../gallery/AssetImage";
import { c } from "../messages";
import { SourceEditor } from "./LayoutEditor";
import { markedImage } from "../prepareInputs";
import { importAsset } from "../../services/native";

export type ReferenceSource = "library" | "files" | "url" | "clipboard";

export function References({
  draft,
  gallery,
  onChange,
  onAdd,
  onView,
  limit,
  primary,
  targetId,
  stableTarget = false,
  onNotice,
}: {
  draft: GenerationDraft;
  gallery: GalleryEntry[];
  onChange: (draft: GenerationDraft) => void;
  onAdd: (source: ReferenceSource) => void;
  onView: (id: string) => void;
  limit: number;
  primary?: boolean;
  targetId?: string;
  stableTarget?: boolean;
  onNotice: (message: string) => void;
}) {
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [marking, setMarking] = useState<string>();
  const [savingGuide, setSavingGuide] = useState(false);
  const source =
    draft.parameters.object_segmentation && draft.references.length === 1
      ? gallery.find((entry) => entry.asset.id === draft.references[0].assetId)
      : undefined;
  const move = async (index: number, to: number) => {
    const references = [...draft.references];
    const [reference] = references.splice(index, 1);
    references.splice(to, 0, reference);
    const invalidMask = !stableTarget && draft.mask && draft.mask.referenceId !== references[0]?.id;
    if (invalidMask) {
      const accepted = await confirm(c("reorderMaskConfirm"), {
        kind: "warning",
        title: t("mask"),
        okLabel: t("remove"),
        cancelLabel: t("cancel"),
      });
      if (!accepted || latestDraft.current !== draft) return;
    }
    onChange({ ...draft, references, mask: invalidMask ? undefined : draft.mask });
  };
  const moveReference = (from: number, to: number) => void move(from, to).catch((error) => onNotice(String(error)));
  return (
    <section className="references-section">
      <div className="section-heading">
        <span>
          {t("references")}{" "}
          <small>
            {draft.references.length} / {limit}
          </small>
        </span>
        <details className="reference-source-menu action-menu">
          <summary data-field="references" data-label={t("references")} aria-label={t("add")}>
            <PlusIcon />
          </summary>
          <div>
            {(["library", "files", "url", "clipboard"] as const).map((source) => (
              <button
                key={source}
                disabled={draft.references.length >= limit}
                onClick={(event) => {
                  event.currentTarget.closest("details")?.removeAttribute("open");
                  onAdd(source);
                }}
              >
                {c(source)}
              </button>
            ))}
          </div>
        </details>
      </div>
      <div className="references">
        {draft.references.map((reference, index) => {
          const asset = gallery.find((entry) => entry.asset.id === reference.assetId);
          const marked = draft.parameters.object_segmentation && draft.parameters.marked_image;
          const badge =
            marked && index < 2
              ? t(index === 0 ? "originalImage" : "markedImage")
              : (targetId ? reference.id === targetId : primary && index === 0)
                ? t("editTarget")
                : undefined;
          return (
            <div className={`reference-item${asset ? "" : " missing"}`} key={reference.id}>
              <button
                className="image-button reference-preview"
                disabled={!asset}
                title={reference.name}
                onClick={() => onView(reference.assetId)}
              >
                {asset ? <AssetImage entry={asset} thumbnail /> : <span className="missing-image">{t("missing")}</span>}
                {badge && <span className="reference-badge">{badge}</span>}
              </button>
              <div className="reference-information">
                <div className="reference-name">
                  <small>{index + 1}.</small>
                  <ReferenceAlias
                    name={reference.name}
                    onRename={(name) =>
                      onChange({
                        ...draft,
                        references: draft.references.map((entry) =>
                          entry.id === reference.id ? { ...entry, name } : entry,
                        ),
                      })
                    }
                  />
                </div>
                {asset ? (
                  <small className="reference-dims">
                    {asset.asset.width} × {asset.asset.height}
                  </small>
                ) : null}
                {reference.purpose !== "reference" && (
                  <button
                    className="error-text"
                    onClick={() =>
                      onChange({
                        ...draft,
                        references: draft.references.map((entry) =>
                          entry.id === reference.id ? { ...entry, purpose: "reference" } : entry,
                        ),
                      })
                    }
                  >
                    {reference.purpose} · {t("reset")}
                  </button>
                )}
                <div className="reference-actions">
                  <button
                    disabled={index === 0}
                    title={c("moveFirst")}
                    aria-label={c("moveFirst")}
                    onClick={() => moveReference(index, 0)}
                  >
                    <ArrowLineUpIcon />
                  </button>
                  <button
                    disabled={index === 0}
                    title={c("moveUp")}
                    aria-label={c("moveUp")}
                    onClick={() => moveReference(index, index - 1)}
                  >
                    <ArrowUpIcon />
                  </button>
                  <button
                    disabled={index === draft.references.length - 1}
                    title={c("moveDown")}
                    aria-label={c("moveDown")}
                    onClick={() => moveReference(index, index + 1)}
                  >
                    <ArrowDownIcon />
                  </button>
                  <button
                    title={t("remove")}
                    onClick={() => {
                      const next = removeReference(draft, reference.id);
                      onChange(next);
                      if (next.regions.length !== draft.regions.length || next.mask !== draft.mask)
                        onNotice(c("referenceBindingsRemoved"));
                    }}
                  >
                    <XIcon />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
        {source && (
          <button className="reference-add" onClick={() => setMarking(source.asset.id)}>
            <BoundingBoxIcon size={18} />
            <span>{t("markObject")}</span>
          </button>
        )}
        {(!source || draft.references.length < limit) && (
          <button
            className="reference-add"
            title={t("add")}
            onClick={() => onAdd("library")}
            disabled={draft.references.length >= limit}
          >
            <PlusIcon size={18} />
            {!draft.references.length && <span>{t("chooseImages")}</span>}
          </button>
        )}
      </div>
      {source && marking === source.asset.id && (
        <SourceEditor
          entry={source}
          title={t("markObject")}
          value={[250, 250, 750, 750]}
          color="#ff0000"
          busy={savingGuide}
          onClose={() => setMarking(undefined)}
          onApply={(box) => {
            setSavingGuide(true);
            void markedImage(source.asset.id, box)
              .then((dataUrl) => importAsset({ dataUrl }, true))
              .then((guide) => {
                const current = latestDraft.current;
                if (
                  !current.parameters.object_segmentation ||
                  current.references.length !== 1 ||
                  current.references[0].id !== draft.references[0].id ||
                  current.references[0].assetId !== source.asset.id
                )
                  return;
                onChange({
                  ...current,
                  parameters: { ...current.parameters, marked_image: true },
                  references: [
                    current.references[0],
                    { id: crypto.randomUUID(), assetId: guide.asset.id, purpose: "reference", name: t("markedImage") },
                  ],
                });
                setMarking(undefined);
              })
              .catch((error) => onNotice(String(error)))
              .finally(() => setSavingGuide(false));
          }}
        />
      )}
    </section>
  );
}

function ReferenceAlias({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const cancelled = useRef(false);
  return editing ? (
    <input
      autoFocus
      aria-label={t("rename")}
      value={value}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        if (!cancelled.current) onRename(value.trim() || t("referenceAlias"));
        setEditing(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  ) : (
    <>
      <button
        className="reference-rename"
        type="button"
        aria-label={t("rename")}
        title={t("rename")}
        onClick={() => {
          setValue(name);
          cancelled.current = false;
          setEditing(true);
        }}
      >
        <PencilSimpleIcon />
      </button>
      <span className="reference-alias" title={name}>
        {name}
      </span>
    </>
  );
}
