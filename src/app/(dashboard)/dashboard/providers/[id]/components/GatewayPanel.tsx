"use client";
import GatewayResources from "./GatewayResources";
import { useState, useEffect } from "react";
import { useLocale } from "next-intl";
import { gateway, record, supplierList } from "@omniroute/open-sse/config/nativeGateways.ts";

type Connection = { id?: string; name?: string | null; providerSpecificData?: unknown };
type Option = { id: string; name: string; price?: string };
type Props = { providerId: string; connections: Connection[]; refresh: () => Promise<unknown> };
export default function GatewayPanel({ providerId, connections, refresh }: Props) {
  const ru = useLocale().startsWith("ru");
  const [selected, select] = useState("");
  const connection = connections.find((c) => c.id === selected) ?? connections[0];
  const info = gateway(providerId);
  if (!info) return null;
  return (
    <section className="rounded-2xl border border-border p-5 space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="font-semibold">
          {ru ? "Поставщики моделей и баланс" : "Model suppliers and balance"}
        </h2>
        {connections.length > 1 && (
          <select
            className="bg-transparent border rounded p-2"
            value={connection.id}
            onChange={(e) => select(e.target.value)}
          >
            {connections.map((c, i) => (
              <option key={c.id} value={c.id}>
                {c.name || i + 1}
              </option>
            ))}
          </select>
        )}
      </div>
      {!connection ? (
        <p className="text-sm opacity-75">
          {ru
            ? "Добавь соединение. Каталог загрузится автоматически после проверки ключа."
            : "Add a connection to sync the catalog after key verification."}
        </p>
      ) : (
        <SupplierForm
          key={connection.id}
          connection={connection}
          id={providerId}
          refresh={refresh}
          ru={ru}
        />
      )}
    </section>
  );
}
function SupplierForm({
  connection,
  id,
  refresh,
  ru,
}: {
  connection: Connection;
  id: string;
  refresh: Props["refresh"];
  ru: boolean;
}) {
  const t = (r: string, en: string) => (ru ? r : en);
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [choices, setChoices] = useState<Option[]>([]);
  const [draft, setDraft] = useState("");
  const [queue, setQueue] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [balance, setBalance] = useState("");
  const [busy, setBusy] = useState(false);
  const rules = record(record(connection.providerSpecificData).gatewaySuppliers);
  const url = "/api/providers/" + encodeURIComponent(connection.id);
  const action =
    "rounded-lg border border-border px-3 py-1.5 hover:bg-primary/10 disabled:opacity-40";
  const field = "bg-transparent rounded-lg border border-border px-3 py-2 flex-1 min-w-0";
  const manual = t(
    "Укажи ID поставщика из каталога сервиса.",
    "Enter the supplier ID from the vendor catalog."
  );
  useEffect(() => {
    const controller = new AbortController();
    fetch(url + "/models", { signal: controller.signal, cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted && Array.isArray(data.models))
          setModels(
            data.models
              .filter((m: unknown) => {
                const modes = record(m).supportedEndpoints;
                return (
                  !Array.isArray(modes) || modes.some((v) => v === "chat" || v === "responses")
                );
              })
              .map((m: unknown) => (typeof m === "string" ? m : record(m).id))
              .filter(Boolean)
          );
      })
      .catch(() => {});
    return () => controller.abort();
  }, [url]);
  useEffect(() => {
    if (!model || id === "proxyapi") return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(url + "/gateway?model=" + encodeURIComponent(model), { signal: controller.signal })
        .then((r) => r.json())
        .then((data) => {
          if (!controller.signal.aborted) setChoices(data.suppliers ?? []);
        })
        .catch(() => {});
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, model, id]);
  function choose(name: string) {
    const value = name.startsWith(id + "/") ? name.slice(id.length + 1) : name;
    setModel(value);
    setChoices([]);
    setDraft("");
    setNotice("");
    setQueue(Object.hasOwn(rules, value) ? supplierList(rules[value]) : []);
  }
  function append(value: string) {
    try {
      setQueue(supplierList([...queue, value.trim()]));
      setDraft("");
      setNotice("");
    } catch {
      setNotice(t("Проверь ID и повторы.", "Check the ID and duplicates."));
    }
  }
  async function save() {
    const next = { ...rules };
    if (queue.length) next[model] = queue;
    else delete next[model];
    setBusy(true);
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerSpecificData: { gatewaySuppliers: next } }),
      });
      if (!response.ok) throw Error();
      const saved = record(
        record((await response.json()).connection?.providerSpecificData).gatewaySuppliers
      );
      if (JSON.stringify(saved[model] ?? []) !== JSON.stringify(queue)) throw Error();
      await refresh();
      setNotice(t("Сохранено", "Saved"));
    } catch {
      setNotice(t("Не удалось сохранить правило.", "Could not save this rule."));
    } finally {
      setBusy(false);
    }
  }
  async function readBalance() {
    setBalance("…");
    try {
      const result = await (await fetch(url + "/gateway?balance=1", { cache: "no-store" })).json();
      if (typeof result.balance !== "number") throw Error();
      setBalance(
        result.balance.toLocaleString(ru ? "ru-RU" : "en-US", { maximumFractionDigits: 4 }) + " ₽"
      );
    } catch {
      setBalance(t("Баланс недоступен", "Balance unavailable"));
    }
  }
  const eligible =
    model.trim() === model &&
    model.length > 0 &&
    model.length <= 250 &&
    !/[@?&#]/.test(model) &&
    !["constructor", "__proto__", "prototype"].includes(model);
  return (
    <div className="space-y-3 text-sm">
      <div className="flex gap-3 items-center">
        <button type="button" className={action} onClick={readBalance}>
          {t("Проверить баланс", "Check balance")}
        </button>
        <output>{balance}</output>
      </div>
      {(id === "routerai" || id === "polza") && (
        <GatewayResources provider={id} url={url} ru={ru} />
      )}
      {id === "proxyapi" ? (
        <p>
          {t(
            "ProxyAPI выбирает поставщика по идентификатору модели. Для резерва между площадками используй комбо.",
            "ProxyAPI uses the model ID. Use a combo to fail over between gateways."
          )}
        </p>
      ) : (
        <fieldset disabled={busy} className="space-y-3">
          <p className="opacity-75">
            {t(
              "Для чата на этом соединении. Пустой список — автоматический выбор. Один поставщик — строго через него. Несколько — по порядку, без выхода за список.",
              "For chat on this connection. Leave empty for automatic routing, pin one supplier or order a strict fallback list."
            )}
          </p>
          <div className="flex gap-2 flex-wrap">
            <input
              aria-label={t("Модель", "Model")}
              list="gateway-models"
              placeholder={t("Введи или выбери ID модели", "Type or select a model ID")}
              className={field}
              value={model}
              onChange={(e) => choose(e.target.value)}
            />
            <datalist id="gateway-models">
              {[...new Set([...Object.keys(rules), ...models])].map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            {Object.keys(rules).length > 0 && (
              <select
                aria-label={t("Сохранённые правила", "Saved rules")}
                className={field}
                value=""
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">{t("Сохранённые правила", "Saved rules")}</option>
                {Object.keys(rules).map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
            )}
          </div>
          {eligible && (
            <>
              <div className="flex flex-wrap gap-2">
                {choices.length ? (
                  choices.map((c) => (
                    <button
                      type="button"
                      key={c.id}
                      className={action}
                      disabled={queue.includes(c.id)}
                      onClick={() => append(c.id)}
                    >
                      + {c.name} {c.price && " · " + c.price + " ₽ / 1M"}
                    </button>
                  ))
                ) : (
                  <span className="opacity-75">{manual}</span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  className={field}
                  aria-label={t("ID поставщика", "Supplier ID")}
                  placeholder={t("ID поставщика", "Supplier ID")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      append(draft);
                    }
                  }}
                />
                <button
                  type="button"
                  className={action}
                  disabled={!draft.trim()}
                  onClick={() => append(draft)}
                >
                  {t("Добавить", "Add")}
                </button>
              </div>
              <ol className="space-y-1">
                {queue.map((s, i) => (
                  <li className="flex items-center gap-2" key={s}>
                    <span className="flex-1 break-all">
                      {i + 1}. {s}
                    </span>
                    {[-1, 1].map((d) => (
                      <button
                        type="button"
                        key={d}
                        className={action}
                        aria-label={d < 0 ? t("Выше", "Up") : t("Ниже", "Down")}
                        disabled={!queue[i + d]}
                        onClick={() => {
                          const copy = [...queue];
                          copy.splice(i, 1);
                          copy.splice(i + d, 0, s);
                          setQueue(copy);
                        }}
                      >
                        {d < 0 ? "↑" : "↓"}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={action}
                      onClick={() => setQueue(queue.filter((v) => v !== s))}
                    >
                      {t("Убрать", "Remove")}
                    </button>
                  </li>
                ))}
              </ol>
              <div className="flex gap-2 items-center flex-wrap">
                <button type="button" className={action} onClick={() => setQueue([])}>
                  {t("Автовыбор", "Automatic")}
                </button>
                <button
                  type="button"
                  disabled={!!draft}
                  className="bg-primary rounded-lg text-white px-4 py-2 disabled:opacity-40"
                  onClick={save}
                >
                  {queue.length
                    ? t("Сохранить порядок", "Save order")
                    : t("Сохранить автовыбор", "Save automatic routing")}
                </button>
              </div>
            </>
          )}
          <output aria-live="polite">{notice}</output>
        </fieldset>
      )}
    </div>
  );
}
