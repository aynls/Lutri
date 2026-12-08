import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  InfoIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import type { CreationMode, GalleryEntry, GenerationDraft, GenerationTask } from "../domain/types";
import { displayPrompt } from "../domain/references";
import { Dialog } from "../components/Dialog";
import { Select } from "../components/Select";
import { ModelIcon } from "../components/ModelIcon";
import { AssetImage } from "../gallery/AssetImage";
import { RequestDetails } from "../history/RequestDetails";
import { locale, t } from "../i18n";
import { combinationById } from "../models";
import { providerNames } from "../models/shared";
import { useApplication } from "../services/store";
import { native } from "../services/native";
import { b } from "./messages";
import {
  canRefreshCloudBatch,
  cloudSummary,
  failedDrafts,
  isCloudBusy,
  resumeCloudBatch,
  retryCloudSubmission,
} from "./service";
import { HistoryMode } from "../history/HistoryMode";
import { taskMatchesQuery, taskUsesAsset, type RelatedHistoryScope } from "../history/related";

export function BatchHistory({
  tab,
  onTab,
  related,
  onExitRelated,
  onBack,
  onError,
  onView,
  onRestore,
  onRequeue,
}: {
  tab: CreationMode;
  onTab: (tab: CreationMode) => void;
  related?: RelatedHistoryScope;
  onExitRelated: () => void;
  onBack: () => void;
  onError: (error: unknown) => void;
  onView: (id: string, ids?: string[]) => void;
  onRestore: (draft: GenerationDraft) => void;
  onRequeue: (drafts: GenerationDraft[]) => void;
}) {
  const { batches, tasks, gallery } = useApplication();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [model, setModel] = useState("all");
  const [provider, setProvider] = useState("all");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [page, setPage] = useState(1);
  const [relatedPage, setRelatedPage] = useState(1);
  const [detail, setDetail] = useState<string>();
  const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
  const [entries, setEntries] = useState<GalleryEntry[]>([]);
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  useLayoutEffect(() => {
    setRelatedPage(1);
    setDetail(undefined);
  }, [related?.nonce]);
  const taskMap = useMemo(
    () => new Map(tasks.filter((task) => !task.historyDeletedAt).map((task) => [task.id, task])),
    [tasks],
  );
  const rows = useMemo(
    () =>
      batches
        .filter((batch) => batch.cloud)
        .map((batch) => {
          const requests = batch.taskIds.map((id) => taskMap.get(id)).filter((task): task is GenerationTask => !!task);
          return { batch, requests, summary: cloudSummary(batch, requests) };
        })
        .filter((row) => row.requests.length)
        .sort((a, b) => b.batch.createdAt - a.batch.createdAt),
    [batches, taskMap],
  );
  const models = [
    ...new Map(
      rows.flatMap(({ requests }) =>
        requests.map((task) => {
          const combination = combinationById(task.draft.combinationId);
          return [combination.model, combination.label] as const;
        }),
      ),
    ).entries(),
  ];
  const search = query.trim().toLowerCase();
  const filtered = rows
    .filter(({ batch, summary }) => {
      if (related) return true;
      if (since && batch.createdAt < new Date(`${since}T00:00:00`).getTime()) return false;
      if (until && batch.createdAt > new Date(`${until}T23:59:59.999`).getTime()) return false;
      if (status !== "all") {
        if (
          status === "active" &&
          !["prepared", "uploading", "submitting", "queued", "running", "retrieving", "cancelling"].includes(summary)
        )
          return false;
        if (
          status === "error" &&
          ![
            "partial",
            "partial-submission",
            "failed",
            "submission-failed",
            "submission-unknown",
            "retrieval-failed",
            "expired",
          ].includes(summary)
        )
          return false;
        if (!["active", "error"].includes(status) && summary !== status) return false;
      }
      return true;
    })
    .map((row) => ({
      ...row,
      matching: row.requests.filter((task) => {
        if (related) return taskUsesAsset(task, related.assetId);
        const combination = combinationById(task.draft.combinationId);
        return (
          (model === "all" || model === combination.model) &&
          (provider === "all" || provider === combination.provider) &&
          taskMatchesQuery(task, search)
        );
      }),
    }))
    .filter(({ matching }) => matching.length);
  const pages = Math.max(1, Math.ceil(filtered.length / 20));
  const currentPage = Math.min(related ? relatedPage : page, pages);
  const shown = filtered.slice((currentPage - 1) * 20, currentPage * 20).map((row) => {
    const matches = new Set(row.matching.map((task) => task.id));
    const counts = new Map<string, number>();
    const childrenByItem = new Map<string, { task: GenerationTask; number: number }[]>();
    for (const task of row.requests) {
      const itemId = task.draftItemId;
      if (!itemId) continue;
      const number = (counts.get(itemId) ?? 0) + 1;
      counts.set(itemId, number);
      if (!matches.has(task.id)) continue;
      const children = childrenByItem.get(itemId) ?? [];
      children.push({ task, number });
      childrenByItem.set(itemId, children);
    }
    return { ...row, childrenByItem };
  });
  const ids = [
    ...new Set(
      shown.flatMap(({ childrenByItem }) =>
        [...childrenByItem].flatMap(([id, children]) =>
          children
            .slice(0, visibleCounts[id] ?? 20)
            .flatMap(({ task }) => task.results.flatMap((result) => (result.assetId ? [result.assetId] : []))),
        ),
      ),
    ),
  ];
  const assetKey = JSON.stringify(ids);
  useEffect(() => {
    let active = true;
    if (!JSON.parse(assetKey).length) {
      setEntries([]);
      return;
    }
    void native<GalleryEntry[]>("gallery_entries", { ids: JSON.parse(assetKey) })
      .then((value) => {
        if (active) setEntries(value);
      })
      .catch((error) => errorHandler.current(error));
    return () => {
      active = false;
    };
  }, [assetKey, gallery]);
  const assets = new Map([...gallery, ...entries].map((entry) => [entry.asset.id, entry]));
  const detailTask = detail ? taskMap.get(detail) : undefined;
  const statusTime = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" });
  return (
    <div className="history-workspace">
      <div className="content-toolbar history-toolbar">
        <HistoryMode tab={tab} onTab={onTab} related={related} onExitRelated={onExitRelated} onBack={onBack} />
        {!related && (
          <>
            <div className="search-input">
              <MagnifyingGlassIcon />
              <input
                aria-label={t("searchHistory")}
                placeholder={t("searchHistory")}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPage(1);
                }}
              />
            </div>
            <Select
              aria-label={t("allStatuses")}
              value={status}
              onValueChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
            >
              <option value="all">{t("allStatuses")}</option>
              <option value="active">{t("activeTasks")}</option>
              <option value="error">{b("error")}</option>
              <option value="completed">{t("completed")}</option>
              <option value="cancelled">{b("cancelled")}</option>
            </Select>
            <Select
              aria-label={t("model")}
              value={model}
              onValueChange={(value) => {
                setModel(value);
                setPage(1);
              }}
            >
              <option value="all">{t("model")}</option>
              {models.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
            <Select
              aria-label={t("provider")}
              value={provider}
              onValueChange={(value) => {
                setProvider(value);
                setPage(1);
              }}
            >
              <option value="all">{t("provider")}</option>
              <option value="google">Google</option>
              <option value="openai">OpenAI</option>
            </Select>
            <input
              className="history-filter-date"
              type="date"
              aria-label={b("since")}
              title={b("since")}
              value={since}
              onChange={(event) => {
                setSince(event.target.value);
                setPage(1);
              }}
            />
            <input
              className="history-filter-date"
              type="date"
              aria-label={b("until")}
              title={b("until")}
              value={until}
              onChange={(event) => {
                setUntil(event.target.value);
                setPage(1);
              }}
            />
          </>
        )}
      </div>
      <div className="history-scroll">
        {!shown.length && (
          <div className="empty-state">
            <ListChecksIcon size={32} weight="thin" />
            <p>{b("emptyHistory")}</p>
          </div>
        )}
        {shown.map(({ batch, requests, matching, summary, childrenByItem }) => {
          const groups = batch.cloud!.groups;
          const canRefresh = canRefreshCloudBatch(batch, requests);
          const canResubmit = groups.some((group) => group.status === "submission-failed");
          const busy = isCloudBusy(batch.id);
          const refreshLabel = ["retrieval-failed", "retrieving"].includes(summary) ? "resume" : "refreshStatus";
          const lastCheckedAt = Math.max(0, ...groups.map((group) => group.lastCheckedAt ?? 0));
          const checkFailed = groups.some((group) => group.statusCheckError);
          const failed = failedDrafts(batch, requests);
          const saved = requests.reduce((sum, task) => sum + task.results.filter((result) => result.assetId).length, 0);
          const processed = groups.every((group) => group.processed !== undefined)
            ? groups.reduce((sum, group) => sum + group.processed!, 0)
            : undefined;
          const images = matching.flatMap((task) =>
            task.results.flatMap((result) => (result.assetId ? [result.assetId] : [])),
          );
          return (
            <section className="history-batch cloud-batch" key={batch.id}>
              <header>
                <div className="history-batch-heading">
                  <span>
                    <strong>{new Date(batch.createdAt).toLocaleString()}</strong>
                    <small>
                      {batch.cloud!.items.length} {b("items")} · {requests.length} {b("requests")} · {saved}{" "}
                      {t("saved")}
                      {matching.length !== requests.length && ` · ${t("matchingRequests")} ${matching.length}`}
                    </small>
                  </span>
                </div>
                {summary !== "completed" && <span className={`status-badge status-${summary}`}>{b(summary)}</span>}
                {summary !== "completed" && processed !== undefined && (
                  <span className="cloud-batch-summary">
                    {b("processed")} {processed}/{requests.length}
                  </span>
                )}
              </header>
              {(canRefresh || canResubmit || lastCheckedAt > 0) && (
                <div className="cloud-batch-details">
                  {canRefresh && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void resumeCloudBatch(batch.id).catch(onError)}
                    >
                      {b(refreshLabel)}
                    </button>
                  )}
                  {canResubmit && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void retryCloudSubmission(batch.id).catch(onError)}
                    >
                      {b("retrySubmission")}
                    </button>
                  )}
                  <small className="muted" role="status">
                    {checkFailed && (
                      <span className="error-text">
                        {b("statusCheckFailed")}
                        {lastCheckedAt > 0 && " · "}
                      </span>
                    )}
                    {lastCheckedAt > 0 ? (
                      <>
                        {b("lastChecked")}{" "}
                        <time dateTime={new Date(lastCheckedAt).toISOString()}>{statusTime.format(lastCheckedAt)}</time>
                      </>
                    ) : !checkFailed && groups.some((group) => group.remoteId) ? (
                      b("notChecked")
                    ) : null}
                  </small>
                </div>
              )}
              {batch.cloud!.items.map((item, index) => {
                const children = childrenByItem.get(item.id);
                if (!children?.length) return null;
                const combination = combinationById(item.draft.combinationId);
                const count = visibleCounts[item.id] ?? 20;
                return (
                  <div className="cloud-item" key={item.id}>
                    <div className="cloud-item-heading">
                      <span className="muted">{index + 1}</span>
                      <ModelIcon family={combination.family} size={18} />
                      <strong>{combination.label}</strong>
                      <span className="muted">{providerNames[combination.provider]}</span>
                      <span>
                        {children.length} {b("requests")}
                      </span>
                      <button title={b("requeue")} aria-label={b("requeue")} onClick={() => onRequeue([item.draft])}>
                        <PlusIcon size={16} />
                      </button>
                    </div>
                    <p className="batch-item-prompt cloud-item-prompt">{displayPrompt(item.draft)}</p>
                    {children.slice(0, count).map(({ task, number }) => (
                      <div className="history-task" key={task.id}>
                        <div className="history-info">
                          <div className="history-task-heading">
                            <span className="muted">
                              {t("request")} {number}
                            </span>
                            {task.status !== "completed" && (
                              <span className={`status-badge status-${task.status}`}>{t(task.status)}</span>
                            )}
                          </div>
                          <div className="history-meta">
                            <span>
                              {task.results.filter((result) => result.assetId).length} {t("saved")}
                            </span>
                            <div className="history-task-actions">
                              <button title={t("details")} aria-label={t("details")} onClick={() => setDetail(task.id)}>
                                <InfoIcon size={16} />
                              </button>
                              <button
                                title={t("restore")}
                                aria-label={t("restore")}
                                onClick={() => onRestore({ ...task.draft, requestCount: 1 })}
                              >
                                <ArrowCounterClockwiseIcon size={16} />
                              </button>
                            </div>
                          </div>
                          {task.error && <p className="error-text">{task.error}</p>}
                        </div>
                        {!!task.results.length && (
                          <div className="history-images">
                            {task.results.map((result) => {
                              const entry = result.assetId ? assets.get(result.assetId) : undefined;
                              return (
                                <button
                                  key={result.id}
                                  disabled={!entry}
                                  title={result.error ?? t("results")}
                                  onClick={() => entry && onView(entry.asset.id, images)}
                                >
                                  {entry ? (
                                    <AssetImage entry={entry} thumbnail />
                                  ) : (
                                    <span className="missing-image">{t("missing")}</span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ))}
                    {children.length > count && (
                      <button onClick={() => setVisibleCounts((value) => ({ ...value, [item.id]: count + 20 }))}>
                        + {Math.min(20, children.length - count)} {b("requests")}
                      </button>
                    )}
                  </div>
                );
              })}
              {failed.length > 0 && (
                <div className="cloud-batch-details">
                  <button onClick={() => onRequeue(failed.map((item) => item.draft))}>
                    {b("failedOnly")} · {failed.reduce((sum, item) => sum + item.draft.requestCount, 0)}
                  </button>
                </div>
              )}
              <details className="cloud-batch-details">
                <summary>
                  {b("remoteGroups")} · {groups.length}
                </summary>
                {groups.map((group) => (
                  <div className="cloud-group" key={group.id}>
                    <span>
                      {providerNames[group.provider]} · {group.model}
                      {group.status !== "completed" && ` · ${b(group.status)}`}
                    </span>
                    <code>{group.remoteId ?? group.id}</code>
                    {group.lastCheckedAt !== undefined && (
                      <small className="muted">
                        {b("lastChecked")} {statusTime.format(group.lastCheckedAt)}
                      </small>
                    )}
                    {group.statusCheckError && group.statusCheckError !== group.error && (
                      <p className="error-text">{group.statusCheckError}</p>
                    )}
                    {group.error && <p className="error-text">{group.error}</p>}
                  </div>
                ))}
              </details>
            </section>
          );
        })}
      </div>
      {pages > 1 && (
        <div className="pagination">
          <button
            disabled={currentPage === 1}
            onClick={() => (related ? setRelatedPage(currentPage - 1) : setPage(currentPage - 1))}
          >
            ←
          </button>
          <span>
            {currentPage}/{pages}
          </span>
          <button
            disabled={currentPage === pages}
            onClick={() => (related ? setRelatedPage(currentPage + 1) : setPage(currentPage + 1))}
          >
            →
          </button>
        </div>
      )}
      {detailTask && (
        <Dialog
          title={t("request")}
          className="request-dialog"
          onClose={() => setDetail(undefined)}
          footer={
            <button
              className="primary-button"
              onClick={() => {
                onRestore({ ...detailTask.draft, requestCount: 1 });
                setDetail(undefined);
              }}
            >
              {t("restore")}
            </button>
          }
        >
          <RequestDetails
            task={detailTask}
            onView={(id) =>
              onView(
                id,
                detailTask.results.flatMap((result) => (result.assetId ? [result.assetId] : [])),
              )
            }
            onError={onError}
          />
        </Dialog>
      )}
    </div>
  );
}
