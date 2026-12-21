import type { Item } from "./allocation";
import { useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Row, rpcContract } from "./server";
import { brief, rules, sourceHint } from "./astra";

export function AstraDialog({
  row,
  item,
  close,
  visit,
}: {
  row: Row;
  item?: Item;
  close: () => void;
  visit: (thread: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, choose] = useState(() => {
    if(item) return item.step;
    const mine =
      row.team &&
      row.steps.findIndex((s) => !s.done && s.assignee === row.team?.me);
    return mine !== undefined && mine >= 0
      ? mine
      : row.steps.findIndex((s) => !s.done);
  });
  const [edits, update] = useState<Record<number, string>>({});
  const [source, include] = useState(false);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectId, select] = useState("");
  const [ready, check] = useState(false);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    fail("");
    check(false);
    rpc.call("astraReady", { projectId }).then(
      (ok) => {
        if (cancelled) return;
        check(ok);
        if (!ok) fail("GPT-6.3-Astra недоступна в этом проекте.");
      },
      () => {
        if (!cancelled) fail("Не удалось проверить доступность Astra.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, rpc]);
  const hint = sourceHint(row);
  const previous = row.runs[0];
  const text = edits[step] ?? (item && item.step===step
    ? [brief(row,step),item.reason,item.route==="approve"
      ? "Подготовь варианты и рекомендацию для решения. Остановись до изменения систем, отправки или запуска. Итог — частичная подготовка."
      : "Выполни локальную часть самостоятельно. Проверь результат, укажи доказательство, точный путь и границы проверки. Не меняй внешние системы."].join("\n\n")
    : brief(row,step));
  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    let cancelled = false;
    rpc.call("projects").then(
      (items) => {
        if (cancelled) return;
        setProjects(items);
        const home =
          (items.length === 1 ? items[0] : null);
        select(home?.id ?? "");
        if (!items.length) fail("Нет доступных проектов bb");
      },
      () => {
        if (!cancelled) fail("Не удалось загрузить проекты bb");
      },
    );
    return () => {
      cancelled = true;
      d.close();
    };
  }, [rpc, row.sharing]);
  async function send() {
    if (!ready || !projectId || busy || !text.trim()) return;
    wait(true);
    fail("");
    try {
      const thread = await rpc.call("delegate", {
        id: row.id,
        version: row.version,
        projectId,
        step,
        brief: text,
        source,
        previous: previous?.thread ?? "",
      });
      visit(thread);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Не удалось открыть сессию");
      wait(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="astra-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="fixed inset-0 m-auto w-[min(1024px,96vw)] max-w-none max-h-none overflow-hidden rounded-xl border border-border bg-background p-0 text-sm text-foreground shadow-xl backdrop:bg-black/40"
    >
      <form
        className="flex max-h-[94dvh] flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <div className="min-h-0 overflow-y-auto p-4 md:p-6">
          <h2 id="astra-title" className="text-lg font-semibold">
            Передать в GPT-6.3-Astra
          </h2>
          <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]">
            {row.title}
          </p>
          <div className="mt-5 grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_260px] md:gap-6">
            <div className="space-y-3 min-w-0">
              <label className="block font-medium">
                Что поручить
                <select
                  disabled={busy}
                  className="mt-1.5 block h-9 w-full truncate rounded-md border border-input bg-background px-2 font-normal"
                  value={step}
                  onChange={(e) => choose(Number(e.target.value))}
                >
                  <option value={-1}>Всю задачу</option>
                  {row.steps.map(
                    (s, i) =>
                      !s.done && (
                        <option key={i} value={i}>
                          {i + 1}. {s.title}
                        </option>
                      ),
                  )}
                </select>
              </label>
              <label className="block font-medium">
                Техническое задание
                <textarea
                  disabled={busy}
                  className="mt-1.5 block [field-sizing:content] min-h-56 w-full resize-none [overflow-wrap:anywhere] rounded-lg border border-input bg-transparent p-3 font-normal leading-5 focus-visible:outline-ring"
                  value={text}
                  onChange={(e) => update({ ...edits, [step]: e.target.value })}
                  maxLength={40000}
                  required
                />
              </label>
              <p className="text-xs text-muted-foreground">
                {row.sharing === "guest"
                  ? "Проверь поручение из общей карточки. Сессия откроется в твоём проекте bb. Другие участники не увидят переписку и результат. Отметь готовые пункты вручную."
                  : "Можно поправить текст перед запуском. Карточка останется без изменений."}
              </p>
            </div>
            <aside className="min-w-0 space-y-4">
              <label className="block font-medium">
                Проект bb
                <select
                  className="mt-1.5 block h-9 w-full rounded-md border border-input bg-background px-2 font-normal"
                  disabled={busy}
                  value={projectId}
                  onChange={(e) => select(e.target.value)}
                  required
                >
                  <option value="" disabled>
                    Выбери проект
                  </option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {hint && (
                <div>
                  <label className="flex items-center gap-2">
                    <Checkbox
                      disabled={busy}
                      checked={source}
                      onCheckedChange={(v) => include(v === true)}
                    />
                    {hint.includes("OneSpace")
                      ? "Указать чат OneSpace"
                      : "Указать исходную сессию"}
                  </label>
                  <p className="mt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {source
                      ? hint
                      : "Без ссылки на источник. В ТЗ попадут только данные из карточки и твои правки."}
                  </p>
                </div>
              )}
              <div className="space-y-2 border-t border-border pt-3">
                <h3 className="font-medium">Добавится к ТЗ</h3>
                <p className="text-xs leading-5 text-muted-foreground">
                  {rules}
                </p>
              </div>
              {previous && (
                <div className="space-y-1 border-t border-border pt-3">
                  <h3 className="font-medium">Уже передано</h3>
                  {row.runs.map((r) => (
                    <button
                      key={r.thread}
                      disabled={busy}
                      type="button"
                      onClick={() => visit(r.thread)}
                      className="block text-left text-xs underline [overflow-wrap:anywhere]"
                    >
                      {r.scope} ↗
                    </button>
                  ))}
                </div>
              )}
            </aside>
          </div>
        </div>
        {error && (
          <p role="alert" className="px-4 pb-2 text-destructive">
            {error}
          </p>
        )}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 md:px-6">
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>
            Отмена
          </Button>
          <Button
            type="submit"
            disabled={!ready || busy || !projectId || !text.trim()}
          >
            {busy
              ? "Запускаю…"
              : previous
                ? "Создать ещё сессию"
                : "Запустить Astra"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
