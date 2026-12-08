import { Select } from "../../components/Select";
import { useEffect, useState } from "react";
import { CaretDownIcon, CheckIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { combinations } from "../../models";
import type { ModelCombination, ProviderId } from "../../models/types";
import { providerNames } from "../../models/shared";
import { Dialog } from "../../components/Dialog";
import { ModelIcon } from "../../components/ModelIcon";
import { t } from "../../i18n";
import { native } from "../../services/native";
import { settingsText } from "../../settings/messages";

export function ModelSelector({
  value,
  onChange,
  active,
  available = combinations,
}: {
  value: ModelCombination;
  onChange: (next: ModelCombination) => void;
  active: boolean;
  available?: ModelCombination[];
}) {
  const models = [...new Map(available.map((entry) => [entry.model, entry])).values()];
  const families = [...new Set(models.map((entry) => entry.family))];
  const [open, setOpen] = useState(false),
    [search, setSearch] = useState("");
  const [family, setFamily] = useState("all");
  const [credentials, setCredentials] = useState<Map<ProviderId, boolean | undefined>>();
  useEffect(() => {
    if (!active) {
      setCredentials(undefined);
      return;
    }
    if (!open) return;
    let current = true;
    const providers = [...new Set(available.map((entry) => entry.provider))];
    void Promise.all(
      providers.map(
        async (provider) =>
          [provider, await native<boolean>("credential_present", { provider }).catch(() => undefined)] as const,
      ),
    ).then((entries) => {
      if (current) setCredentials(new Map(entries));
    });
    return () => {
      current = false;
    };
  }, [active, available, open]);
  const results = models.filter(
    (entry) =>
      (family === "all" || family === entry.family) &&
      `${entry.label} ${entry.family}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="model-select">
      <label>
        {t("model")}
        <button className="model-trigger" onClick={() => setOpen(true)}>
          <ModelIcon family={value.family} size={28} />
          <span>
            <small>{value.family}</small>
            <strong>{value.label}</strong>
          </span>
          <CaretDownIcon />
        </button>
      </label>
      <label>
        {t("provider")}
        <Select
          value={value.id}
          onValueChange={(nextValue) => onChange(available.find((entry) => entry.id === nextValue)!)}
        >
          {available
            .filter((entry) => entry.model === value.model)
            .map((entry) => (
              <option key={entry.id} value={entry.id}>
                {providerNames[entry.provider]}
                {credentials?.get(entry.provider) && ` · ${settingsText("configured")}`}
              </option>
            ))}
        </Select>
      </label>
      {open && active && (
        <Dialog title={t("model")} className="model-dialog" onClose={() => setOpen(false)}>
          <div className="search-input">
            <MagnifyingGlassIcon />
            <input
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("searchModels")}
              aria-label={t("searchModels")}
            />
          </div>
          <div className="model-browser">
            <nav>
              <button className={family === "all" ? "selected" : ""} onClick={() => setFamily("all")}>
                {t("all")}
              </button>
              {families.map((name) => (
                <button className={family === name ? "selected" : ""} key={name} onClick={() => setFamily(name)}>
                  <ModelIcon family={name} size={18} />
                  {name}
                </button>
              ))}
            </nav>
            <div className="model-options" aria-busy={!credentials}>
              {results.map((entry) => {
                const options = available.filter((option) => option.model === entry.model);
                const configured = options.filter((option) => credentials?.get(option.provider) === true);
                const sameProvider = options.find((option) => option.provider === value.provider);
                const preferred =
                  configured.find((option) => option.provider === value.provider) ??
                  configured[0] ??
                  sameProvider ??
                  entry;
                return (
                  <button
                    key={entry.model}
                    className={entry.model === value.model ? "selected" : ""}
                    disabled={!credentials}
                    onClick={() => {
                      onChange(preferred);
                      setOpen(false);
                    }}
                  >
                    <ModelIcon family={entry.family} size={24} />
                    <span>
                      <strong>{entry.label}</strong>
                      <small>
                        {!!configured.length && `${settingsText("configured")} · `}
                        {(configured.length ? configured : options)
                          .map((option) => providerNames[option.provider])
                          .join(" · ")}
                      </small>
                    </span>
                    {entry.model === value.model && <CheckIcon />}
                  </button>
                );
              })}
              {!results.length && <div className="empty-state">{t("noMatches")}</div>}
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}
