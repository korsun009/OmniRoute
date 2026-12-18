"use client";
import { useState } from "react";
import { record } from "@omniroute/open-sse/config/nativeGateways.ts";

export default function GatewayResources({
  url,
  provider,
  ru,
}: {
  url: string;
  provider: string;
  ru: boolean;
}) {
  return (
    <div className="space-y-2">
      <Resources url={url} provider={provider} ru={ru} voices={false} />
      {provider === "polza" && <Resources url={url} provider={provider} ru={ru} voices />}
    </div>
  );
}
function Resources({
  url,
  provider,
  ru,
  voices,
}: {
  url: string;
  provider: string;
  ru: boolean;
  voices: boolean;
}) {
  const t = (r: string, en: string) => (ru ? r : en);
  const [list, setList] = useState<Record<string, unknown>[]>([]);
  const [notice, setNotice] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = url + "/gateway/resources?kind=" + (voices ? "voices" : "files");
  const button =
    "rounded-lg border border-border px-3 py-1.5 hover:bg-primary/10 disabled:opacity-40";
  async function run(method = "GET", item = "", action = "", form?: HTMLFormElement, cursor = "") {
    if (busy) return;
    if (
      method === "DELETE" &&
      !window.confirm(t("Удалить у поставщика навсегда? ", "Permanently delete upstream? ") + item)
    )
      return;
    if (
      method === "PATCH" &&
      !window.confirm(
        t("Продлить хранение? Возможна плата.", "Keep this file? Storage fees may apply.")
      )
    )
      return;
    setBusy(true);
    setNotice("");
    try {
      const call = async (method: string, query: string, body?: FormData) => {
        const response = await fetch(endpoint + query, {
          method,
          headers: { "X-OmniRoute-Resource": "1" },
          cache: "no-store",
          body,
        });
        if (!response.ok) throw Error("HTTP " + response.status);
        return record(await response.json());
      };
      if (method !== "GET") {
        const result = await call(
          method,
          "&" + new URLSearchParams({ item, action }),
          form ? new FormData(form) : undefined
        );
        form?.reset();
        setNotice(t("Готово", "Done") + " " + String(result.id ?? result.voice_id ?? ""));
      }
      if (action === "stats") {
        const stats = await call("GET", "&action=stats");
        setNotice(JSON.stringify(stats).slice(0, 1200));
        return;
      }
      const data = await call("GET", cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
      const rows = data.data ?? data.files ?? data.voices ?? data.items;
      const items = Array.isArray(rows) ? rows.map(record) : [];
      setList((prev) => (cursor ? [...prev, ...items] : items));
      if (!cursor && !items.length) setNotice((prev) => prev || t("Пока пусто", "No items yet"));
      setNext(
        voices
          ? ""
          : provider === "routerai"
            ? String(data.next_cursor ?? "")
            : items.length === 30
              ? String(Number(cursor || 1) + 1)
              : ""
      );
    } catch (e) {
      setNotice(
        (prev) =>
          (prev ? prev + " · " : "") +
          t("Не удалось выполнить запрос", "Request failed") +
          " " +
          (e instanceof Error && /^HTTP \d{3}$/.test(e.message) ? e.message : "")
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      className="rounded-lg border border-border p-3"
      onToggle={(e) => {
        if (e.currentTarget.open && !list.length) void run();
      }}
    >
      <summary className="cursor-pointer font-medium">
        {voices ? t("Свои голоса", "Custom voices") : t("Файлы подключения", "Connection files")}
      </summary>
      <form
        className="space-y-2 mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run("POST", "", "", e.currentTarget);
        }}
      >
        <p className="opacity-75">
          {voices
            ? t(
                "До 5 аудиофайлов, всего до 50 МиБ. Создание голоса может быть платным.",
                "Up to 5 audio samples, 50 MiB total. Voice creation may incur fees."
              )
            : t(
                "Файл до 50 МиБ отправится в хранилище поставщика. Хранение может быть платным.",
                "Upload up to 50 MiB to provider storage. Storage fees may apply."
              )}
        </p>
        {voices && (
          <>
            <input
              aria-label={t("Имя голоса", "Voice name")}
              name="name"
              required
              maxLength={200}
              className={button}
              placeholder={t("Имя голоса", "Voice name")}
            />
            <label className="block">
              <input type="checkbox" required name="consent" value="true" />{" "}
              {t(
                "У меня есть право на клонирование этого голоса",
                "I have the right to clone this voice"
              )}
            </label>
          </>
        )}
        <input
          type="file"
          aria-label={t("Загрузить", "Upload")}
          name={voices ? "files" : "file"}
          multiple={voices}
          accept={voices ? "audio/*" : undefined}
          required
          className="max-w-full"
        />
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} type="submit">
            {voices ? t("Создать голос", "Create voice") : t("Загрузить файл", "Upload file")}
          </button>
          <button type="button" className={button} disabled={busy} onClick={() => run()}>
            {t("Обновить", "Refresh")}
          </button>
          {provider === "polza" && !voices && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => run("GET", "", "stats")}
            >
              {t("Статистика", "Storage stats")}
            </button>
          )}
        </div>
      </form>
      <output className="break-all">{busy ? t("Загрузка…", "Loading…") : notice}</output>
      <ul className="max-h-72 overflow-auto divide-y divide-border">
        {list.map((row, index) => {
          const item = String(row.id ?? row.voice_id ?? row.voiceId ?? "");
          if (!item) return null;
          return (
            <li className="flex flex-wrap items-center gap-2 py-2" key={item + index}>
              <span className="break-all">
                {String(row.name ?? row.filename ?? row.fileType ?? "")} <code>{item}</code>
              </span>
              <button
                type="button"
                className={button}
                onClick={() =>
                  navigator.clipboard.writeText(item).then(
                    () => setNotice(t("ID скопирован", "ID copied")),
                    () => setNotice(item)
                  )
                }
              >
                {t("Копировать ID", "Copy ID")}
              </button>
              {provider === "routerai" && row.downloadable !== false && (
                <a
                  download={String(row.filename ?? item)}
                  className={button}
                  href={endpoint + "&action=content&item=" + encodeURIComponent(item)}
                >
                  {t("Скачать", "Download")}
                </a>
              )}
              {provider === "polza" && !voices && (
                <>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => run("PATCH", item, "keep")}
                  >
                    {t("Хранить", "Keep")}
                  </button>
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() => run("POST", item, "copy")}
                  >
                    {t("Создать копию", "Duplicate")}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                className={button}
                onClick={() => run("DELETE", item)}
              >
                {t("Удалить", "Delete")}
              </button>
            </li>
          );
        })}
      </ul>
      {next && (
        <button
          type="button"
          className={button}
          disabled={busy}
          onClick={() => run("GET", "", "", undefined, next)}
        >
          {t("Ещё", "More")}
        </button>
      )}
    </details>
  );
}
