import * as ContextMenu from "@radix-ui/react-context-menu";
import { AllocationPanel } from "./AllocationPanel";
import type { Item } from "./allocation";
import { Members } from "./Members";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useRealtime,
  useRpc,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import type { Pair } from "./duplicates";
import type { Change } from "./changes";
import type { rpcContract, Row } from "./server";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AstraDialog } from "./AstraDialog";
import { uniqueTags } from "./tags";
import { offBoard, agenda, archived, limit, localDay, nextStep, stale } from "./workflow";
import { cn } from "@/lib/utils";
const columns = {
  todo: "Запланировано",
  doing: "В работе",
  wait: "Жду ответа",
  done: "Готово",
};
const color = {
  todo: "border border-muted-foreground",
  doing: "bg-primary",
  wait: "bg-warning",
  done: "bg-success",
};
const stages = Object.keys(columns) as Row["status"][];
const views = {
  board: "Доска",
  today: "Сегодня",
  list: "Список",
  plan: "Разбор",
  review: "Новые",
  changes: "Изменения",
  later: "Later",
  archive: "Архив",
};
type Destination = "later" | "archive";
function canMoveTo(r: Row, v: keyof typeof views): v is Destination {
  return r.sharing !== "offline" && (v === "archive" || (v === "later" && r.status !== "done"));
}
const empty: Row = {
  runs: [],
  id: "",
  who: "",
  what: "",
  remind: "",
  watch: "",
  replyAt: 0,
  waitSince: 0,
  focus: "",
  later: null,
  manualArchive: false,
  restoredAt: 0,
  changedAt: 0,
  doneAt: 0,
  title: "",
  tags: [],
  steps: [],
  notes: "",
  due: "",
  status: "todo",
  at: 0,
  source: "",
  ref: "",
  review: false,
  version: 0,
  sharing: "off",
};
function sources(r: Row) {
  return [...new Set([r.source, ...(r.origins ?? []).map(o => o.source)])].join(" + ");
}
const day = (value: number | string) =>
  new Date(
    typeof value === "string" ? value + "T12:00" : value,
  ).toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
  });
function Stage({
  value,
  change,
}: {
  value: Row["status"];
  change: (s: Row["status"]) => void;
}) {
  return (
    <select
      aria-label="Статус"
      className="h-8 rounded-md border border-input bg-background px-2 text-sm"
      value={value}
      onChange={(e) => change(e.target.value as Row["status"])}
    >
      {stages.map((s) => (
        <option key={s} value={s}>
          {columns[s]}
        </option>
      ))}
    </select>
  );
}
function Progress({ steps }: { steps: Row["steps"] }) {
  const count = steps.filter((s) => s.done).length;
  return (
    <span
      className="flex items-center gap-2 text-xs tabular-nums text-muted-foreground"
      aria-label={`Выполнено ${count} из ${steps.length}`}
    >
      <span className="h-1 w-16 overflow-hidden rounded-full bg-muted">
        <span
          className={cn(
            "block h-full rounded-full",
            count === steps.length ? "bg-success" : "bg-foreground/65",
          )}
          style={{ width: (100 * count) / steps.length + "%" }}
        />
      </span>
      {count}/{steps.length}
    </span>
  );
}
export function Board() {
  const rpc = useRpc<typeof rpcContract>(),
    nav = useBbNavigate();
  const [state, set] = useState<{
    canHost: boolean;
    displayName: string;
    changes: Change[];
    analysisWarning: string;
    analyzed: number;
    smart: boolean;
    morningAt: number;
    rows: Row[];
    allocation: Item[];
    week: {pairs:number;net:number|null};
    last: number;
    warning: string;
    connected: boolean;
  }>();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((t) => t + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  const now = Date.now(),
    today = localDay(now);
  const [view, show] = useState<keyof typeof views>("board");
  const [filter, selectTag] = useState("");
  const [nickname, setNickname] = useState("");
  const [stepInput, setStepInput] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [handoff, delegate] = useState<{row:Row;item?:Item} | null>(null);
  const [editor, open] = useState<Row | null | "join">(null);
  const opened = useRef<Row | null>(null);
  const [revisit, setRevisit] = useState("");
  const [confirmHide, confirm] = useState(false);
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [code, setCode] = useState("");
  const pairing = code.trim().includes("#bb.");
  const modal = useRef<HTMLDialogElement>(null);
  const stepEntry = useRef<HTMLTextAreaElement>(null);
  const dragged = useRef<Row | null>(null);
  const [dropTarget, highlight] = useState<Destination | null>(null);
  const load = useCallback(() => {
    rpc.call("list").then(set, () => fail("Не удалось открыть доску"));
  }, [rpc]);
  useEffect(load, [load]);
  useRealtime("changed", load);
  const guest = state?.rows.some(
    (r) => !!r.team || r.sharing === "guest" || r.sharing === "offline",
  );
  useEffect(() => {
    if (guest) {
      const t = setInterval(() => {
        if (!document.hidden) load();
      }, 30000);
      return () => clearInterval(t);
    }
  }, [guest, load]);
  useEffect(() => {
    if (editor) modal.current?.showModal();
    else modal.current?.close();
  }, [!!editor]);
  function edit(row: typeof editor) {
    confirm(false);
    setRevisit(row && row !== "join" ? row.later ?? "" : "");
    setStepInput("");
    setTagInput("");
    setNickname(state?.displayName ?? "");
    setCode("");
    fail("");
    opened.current =
      row && row !== "join" && state?.rows.includes(row) ? row : null;
    open(row);
  }
  async function run(op: () => Promise<unknown>, close = false) {
    if (busy) return;
    wait(true);
    fail("");
    try {
      await op();
      if (close) edit(null);
      load();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      wait(false);
    }
  }
  const rows = state?.rows ?? [],
    review = rows
      .filter((r) => r.review)
      .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")),
    all = rows.filter((r) => !r.review),
    tags = uniqueTags(all.flatMap((r) => r.tags)).sort((a, b) =>
      a.localeCompare(b, "ru"),
    ),
    active = tags.find((t) => t.toLowerCase() === filter),
    filtered = active
      ? all.filter((r) => r.tags.some((t) => t.toLowerCase() === filter))
      : all,
    later = filtered.filter((r) => r.later != null)
      .sort((a, b) => (a.later || "9999-99").localeCompare(b.later || "9999-99")),
    revisitNow = later.filter((r) => r.later && r.later <= today),
    archiveRows = filtered.filter((r) => r.later == null && archived(r, now)),
    tasks = filtered.filter((r) => !offBoard(r) && !archived(r, now)),
    listRows = view === "archive" ? archiveRows : tasks,
    todayGroups = agenda(tasks, today),
    workload = all.filter((r) => !offBoard(r) && r.status === "doing").length,
    focused = all.filter(
      (r) => r.focus === today && r.status !== "done",
    ).length,
    fresh = { ...empty, tags: active && view !== "review" ? [active] : [] };
  const unscheduled = tasks.filter(
    (r) => r.status === "wait" && !r.remind && !r.replyAt,
  );
  const focusChoices = tasks.filter(
    (r) => r.status !== "done" && r.focus !== today,
  );
  const draft = editor === "join" ? null : editor;
  const withTags = (r: Row, extra = tagInput) => ({
    ...r,
    tags: uniqueTags([...r.tags, ...extra.split(",")]),
  });
  function commitTag(r: Row, extra = tagInput) {
    const updated = withTags(r, extra);
    if (updated.tags.length > 12 || updated.tags.some((t) => t.length > 40)) {
      fail("До 12 тегов по 40 символов");
      return;
    }
    open(updated);
    setTagInput("");
    fail("");
  }
  function withSteps(r: Row) {
    const lines = stepInput
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, ""))
      .filter(Boolean);
    return {
      ...r,
      steps: [...r.steps, ...lines.map((title) => ({ title, done: false }))],
    };
  }
  function appendSteps(r: Row) {
    const updated = withSteps(r);
    if (
      updated.steps.length > 100 ||
      updated.steps.some((s) => s.title.length > 240)
    ) {
      fail("До 100 подзадач по 240 символов");
      return;
    }
    open(updated);
    setStepInput("");
    fail("");
  }
  const current = rows.find((r) => r.id === draft?.id);
  useEffect(() => {
    if (
      current?.team &&
      draft === opened.current &&
      current !== draft &&
      !stepInput &&
      !tagInput
    ) {
      opened.current = current;
      open(current);
    }
  }, [current, draft, stepInput, tagInput]);
  const dirty =
    !!stepInput.trim() ||
    !!tagInput.trim() ||
    !!(
      current &&
      draft &&
      [
        "title",
        "notes",
        "status",
        "due",
        "who",
        "what",
        "remind",
        "watch",
        "tags",
        "steps",
        "version",
      ].some(
        (k) =>
          JSON.stringify(draft[k as keyof Row]) !==
          JSON.stringify(current[k as keyof Row]),
      )
    );
  function defer(r: Row, later: string | null, close = false) {
    return run(() => rpc.call("later", {
      id: r.id, version: r.version, from: r.later, later,
    }), close);
  }
  function archive(r: Row, enabled: boolean) {
    return run(() => rpc.call("archive", { id: r.id, version: r.version, enabled }));
  }
  function sendTo(r: Row, target: Destination) {
    return target === "later" ? defer(r, "") : archive(r, true);
  }
  const move = (r: Row, status: Row["status"]) =>
    status === "wait" && r.status !== "wait"
      ? edit({ ...r, status })
      : run(() => rpc.call("edit", { ...r, status }));
  function reorder(r: Row, target: Row, after: boolean) {
    return run(() =>
      rpc.call("reorder", { id: r.id, target: target.id, after }),
    );
  }
  function visit(thread: string) {
    delegate(null);
    edit(null);
    load();
    nav.toThread(thread);
  }
  function astraAction(r: Row, dirty = false) {
    if (
      r.review || offBoard(r) ||
      (r.sharing === "guest" && !r.team) ||
      r.sharing === "offline"
    )
      return null;
    const previous = r.runs[0];
    if (r.status === "done" && !previous) return null;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {r.status !== "done" && (
          <button
            type="button"
            disabled={busy || dirty}
            className="inline-flex min-h-6 items-center gap-1 rounded-md border border-border bg-background px-2 font-medium text-foreground hover:bg-secondary disabled:opacity-60"
            aria-label={"Передать в Astra 6.3 · " + r.title}
            onClick={() => delegate({row:r})}
          >
            ✧ Astra 6.3
          </button>
        )}
        {previous && (
          <button
            type="button"
            disabled={dirty || busy}
            className="text-muted-foreground hover:underline"
            onClick={() => visit(previous.thread)}
          >
            Сессия ↗
          </button>
        )}
        {dirty && (
          <span className="text-muted-foreground">
            Сначала сохрани изменения
          </span>
        )}
      </div>
    );
  }
  const [pairs, setPairs] = useState<Pair[]>([]);
  const revision = view === "review" ? rows.map(r => r.id + ":" + r.version).join(",") : "";
  useEffect(() => {
    let active = true;
    setPairs([]);
    if (revision) rpc.call("similar", null).then(
      result => { if (active) setPairs(result); },
      () => { if (active) fail("Не удалось проверить похожие задачи"); },
    );
    return () => { active = false; };
  }, [revision, rpc]);
  function task(r: Row) {
    const pair = r.review && pairs.find(p => p.id === r.id && p.version === r.version);
    const target = pair && rows.find(t => t.id === pair.target && t.version === pair.targetVersion);
    const board = view === "board";
    const progress = !offBoard(r) && !r.review && r.status!=="done" && state?.changes.filter(c=>c.task===r.id && c.kind==="progress" && c.state==="automatic" && c.at>r.changedAt).sort((a,b)=>b.at-a.at)[0];
    const chosen = r.focus === today;
    const next = !offBoard(r) && r.status !== "done" && nextStep(r);
    const group = board ? tasks.filter((t) => t.status === r.status) : [];
    const pos = group.indexOf(r);
    const card = (
      <article
        key={r.id}
        draggable={board}
        onDragStart={(e) => {
          dragged.current = r;
          e.dataTransfer.setData("text/plain", r.id);
        }}
        onDragOver={(e) => {
          const from = dragged.current;
          if (!from || from.status !== r.status || from.id === r.id) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          e.currentTarget.style.boxShadow =
            "inset 0 " +
            (e.clientY > box.top + box.height / 2 ? "-2px" : "2px") +
            " currentColor";
        }}
        onDragLeave={(e) => {
          e.currentTarget.style.boxShadow = "";
        }}
        onDrop={(e) => {
          e.currentTarget.style.boxShadow = "";
          const from = dragged.current;
          if (!from || from.status !== r.status || from.id === r.id) return;
          e.stopPropagation();
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          reorder(from, r, e.clientY > box.top + box.height / 2);
          dragged.current = null;
        }}
        onDragEnd={() => {
          highlight(null);
          dragged.current = null;
        }}
        className={cn(
          "group relative flex shrink-0 gap-2 text-sm",
          board
            ? "flex-col rounded-lg border border-border bg-card p-3 hover:border-muted-foreground/50"
            : "flex-wrap items-center border-b border-border py-3",
        )}
      >
        <button
          type="button"
          onClick={() => edit(r)}
          className={cn(
            "min-w-0 text-left",
            !board && "flex-1 basis-48",
            board && "cursor-grab",
          )}
        >
          <span
            className={cn(
              "block whitespace-pre-line break-words font-medium leading-5 [overflow-wrap:anywhere]",
              board && !r.review && r.status !== "done" && "pr-6",
              r.status === "done" && "text-muted-foreground line-through",
            )}
          >
            {r.title}
          </span>
          {progress && (
            <span className="mt-1 block text-xs text-muted-foreground">
              {progress.value.startsWith("Препятствие") ? "Препятствие" : "Прогресс"} · {progress.reason}
            </span>
          )}
          {r.review && r.notes && (
            <span className="mt-1 line-clamp-2 break-words text-xs leading-5 text-muted-foreground">
              {r.notes}
            </span>
          )}
          {!!r.tags.length && (
            <span className="mt-2 flex flex-wrap gap-1">
              {r.tags.map((tag) => (
                <span
                  key={tag}
                  className="max-w-full truncate rounded bg-secondary px-1.5 py-0.5 text-xs font-medium text-secondary-foreground"
                >
                  #{tag}
                </span>
              ))}
            </span>
          )}
          {next && (
            <span className="mt-2 block text-sm leading-5 [overflow-wrap:anywhere]">
              <span className="text-muted-foreground">→ </span>
              {next}
            </span>
          )}
          {!offBoard(r) && r.status === "wait" && (
            <span className="mt-2 block text-xs leading-5 [overflow-wrap:anywhere]">
              {(r.who || r.what) && (
                <span className="block">
                  {[r.who, r.what].filter(Boolean).join(" · ")}
                </span>
              )}
              <span
                className={cn(
                  (!r.remind || r.remind <= today) && "text-warning",
                )}
              >
                {r.remind
                  ? "Напомнить " +
                    (r.remind === today ? "сегодня" : day(r.remind))
                  : "Нет даты напоминания"}
              </span>
            </span>
          )}
          <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {r.review && r.status !== "todo" && (
              <span>{columns[r.status]}</span>
            )}
            {!!r.steps.length && <Progress steps={r.steps} />}
            {r.later != null && (
              <span className={r.later && r.later <= today ? "font-medium text-warning" : ""}>
                {r.later ? (r.later <= today ? "Пора пересмотреть" : "Пересмотреть " + day(r.later)) : "Без даты пересмотра"}
              </span>
            )}
            {!offBoard(r) && r.due && (
              <span
                className={
                  r.status !== "done" && r.due < today
                    ? "text-destructive"
                    : "text-foreground"
                }
              >
                {r.due === today ? "Срок сегодня" : "До " + day(r.due)}
              </span>
            )}
            {stale(r, now) && (
              <span className="rounded bg-warning/10 px-1 text-warning">
                Без движения · {Math.floor((now - r.changedAt) / 86400000)} дн.
              </span>
            )}
            <span>
              {sources(r)}
              {!!r.at && " · " + day(r.at)}
            </span>
            {r.sharing !== "off" && (
              <span>
                {
                  {
                    joined: "Вместе",
                    pending: "Приглашение",
                    offline: "Нет связи",
                    guest: "Вместе",
                  }[r.sharing]
                }
              </span>
            )}
          </span>
        </button>
        {!offBoard(r) && !r.review && r.status !== "done" && (
          <button
            type="button"
            aria-pressed={chosen}
            disabled={busy}
            title={chosen ? "Убрать из фокуса дня" : "В фокус дня"}
            aria-label={
              (chosen ? "Убрать из фокуса дня · " : "В фокус дня · ") + r.title
            }
            className={cn(
              "size-7 shrink-0 rounded text-lg leading-none hover:bg-muted",
              board && "absolute right-1.5 top-2",
              chosen ? "text-warning" : "text-muted-foreground",
            )}
            onClick={() =>
              run(() => rpc.call("focus", { id: r.id, enabled: !chosen }))
            }
          >
            {chosen ? "★" : "☆"}
          </button>
        )}
        {astraAction(r)}
        {board && group.length > 1 && (
          <div className="absolute right-1 bottom-1 flex rounded bg-card shadow-sm opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(pointer:coarse)]:static [@media(pointer:coarse)]:opacity-100">
            {[-1, 1].map((delta) => (
              <button
                key={delta}
                className="size-6 rounded hover:bg-muted disabled:opacity-30"
                disabled={busy || !group[pos + delta]}
                aria-label={(delta < 0 ? "Выше · " : "Ниже · ") + r.title}
                onClick={() => reorder(r, group[pos + delta]!, delta > 0)}
              >
                {delta < 0 ? "↑" : "↓"}
              </button>
            ))}
          </div>
        )}
        {!offBoard(r) && r.status === "wait" && !!r.replyAt && (
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-secondary p-2 text-xs">
            <button className="text-left underline" onClick={() => edit(r)}>
              Возможный ответ · {day(r.replyAt)}
            </button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => move(r, "doing")}
            >
              В работу
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                run(() =>
                  rpc.call("dismissReply", { id: r.id, replyAt: r.replyAt }),
                )
              }
            >
              Жду дальше
            </Button>
          </div>
        )}
        {archived(r, now) ? (
          <Button size="sm" variant="outline" disabled={busy || r.sharing === "offline"}
            onClick={() => archive(r, false)}>Вернуть на доску</Button>
        ) : r.later != null ? (
          <Button size="sm" variant="outline" disabled={busy || r.sharing === "offline"}
            onClick={() => defer(r, null)}>Вернуть на доску</Button>
        ) : r.review ? (
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => move(r, r.status)}
            >
              Актуально
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => run(() => rpc.call("hide", r))}
            >
              Неактуально
            </Button>
          </div>
        ) : (
          !board && <Stage value={r.status} change={(s) => move(r, s)} />
        )}
        {pair && target && (
          <div className="flex w-full flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm">
            <button type="button" className="min-w-0 flex-1 basis-48 text-left [overflow-wrap:anywhere]" onClick={() => edit(target)}>
              <span className="text-muted-foreground">Возможный дубль · {target.review ? "Новые" : "На доске"}</span>
              <span className="block font-medium">{target.title}{pair.step && " → " + pair.step}</span>
            </button>
            <div className="flex gap-1">
              {[false, true].map(apart => (
                <Button key={String(apart)} type="button" size="sm" variant={apart ? "ghost" : "outline"} disabled={busy}
                  onClick={() => run(async () => {
                    await rpc.call("resolvePair", { ...pair, apart });
                    setPairs(prev => prev.filter(p => p.id !== r.id));
                  })}>
                  {apart ? "Разные" : "Объединить"}
                </Button>
              ))}
            </div>
          </div>
        )}
      </article>
    );
    if (!board || r.sharing === "offline") return card;
    return (
      <ContextMenu.Root key={r.id} modal={false}>
        <ContextMenu.Trigger asChild>{card}</ContextMenu.Trigger>
        <ContextMenu.Content
          collisionPadding={8}
          className="z-50 min-w-40 rounded-md border border-border bg-card p-1 text-sm text-foreground shadow-md"
        >
          {(["later", "archive"] as const).map(v => canMoveTo(r, v) && (
            <ContextMenu.Item
              key={v}
              disabled={busy}
              className="cursor-pointer rounded px-3 py-2 outline-none data-[highlighted]:bg-secondary data-[disabled]:opacity-50"
              onSelect={() => sendTo(r, v)}
            >
              {v === "later" ? "Отложить в Later" : "В архив"}
            </ContextMenu.Item>
          ))}
        </ContextMenu.Content>
      </ContextMenu.Root>
    );
  }
  const changes = state?.changes ?? [];
  const pending = changes.filter((c) => c.state === "pending");
  const recentAuto = changes.filter(c=>c.state==="automatic" && localDay(c.acted)===today)
    .sort((a,b)=>b.at-a.at);
  const autoToday = recentAuto.length;
  const past = changes.filter(c => c.state !== "pending" && !recentAuto.includes(c));
  const [historyLimit, more] = useState(20);
  function changeItem(c: Change) {
    const r = rows.find((v) => v.id === c.task);
    const label = {
      progress: "Обновление",
      step: "Отметить пункт",
      finish: "Завершить задачу",
      add: "Добавить пункт",
      due: "Изменить срок",
      status: "Изменить статус",
    }[c.kind];
    const status = {
      pending: "На проверке",
      accepted: "Принято",
      automatic: c.kind==="progress" ? "Записано автоматически" : "Применено автоматически",
      undone: "Отменено",
      obsolete: "Утратило актуальность",
      rejected: "Отклонено",
    }[c.state];
    const choose = (action: "accept" | "reject" | "undo") =>
      run(() => rpc.call("decide", { id: c.id, action }));
    const when = new Date(c.at).toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const source = c.source + " · " + day(c.at) + " · " + when;
    return (
      <article
        key={c.id}
        className="flex flex-wrap items-start justify-between gap-3 border-b border-border py-4 text-sm"
      >
        <div className="min-w-0 flex-1 basis-80 space-y-1.5 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              className="text-left font-semibold hover:underline"
              disabled={!r}
              onClick={() => r && edit(r)}
            >
              {c.title}
            </button>
            {c.state !== "pending" && (
              <span
                className={cn(
                  "text-xs text-muted-foreground",
                  c.state === "automatic" && "text-success",
                )}
              >
                {status} · {day(c.acted)}
              </span>
            )}
          </div>
          <div>
            {c.kind!=="progress" && <span className="text-muted-foreground">{label} </span>}
            {c.kind === "progress" ? c.value.replace(" · "+c.title,"") : c.kind === "finish"
              ? ""
              : c.kind === "status"
                ? columns[c.before as Row["status"]] + " → " + columns[c.value as Row["status"]]
              : c.kind === "due"
                ? (c.before ? day(c.before) : "без срока") +
                  " → " +
                  day(c.value)
                : "«" + c.value + "»"}
          </div>
          {c.reason && <p className="text-sm">{c.reason}</p>}
          <blockquote className="border-l-2 border-border pl-3 text-muted-foreground">
            {c.quote.replaceAll("**","")}
          </blockquote>
          {c.ref.startsWith("thr_") ? (
            <button
              className="text-xs underline"
              onClick={() => nav.toThread(c.ref)}
            >
              {source} ↗
            </button>
          ) : (
            null
          )}
        </div>
        {c.state === "pending" ? (
          <div className="flex gap-1">
            <Button
              size="sm"
              disabled={busy || !r}
              onClick={() => choose("accept")}
            >
              Принять
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => choose("reject")}
            >
              Отклонить
            </Button>
          </div>
        ) : (
          r &&
          !c.locked &&
          (c.state === "accepted" || c.state === "automatic") && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => choose("undo")}
            >
              Откатить
            </Button>
          )
        )}
      </article>
    );
  }
  const counts = {
    board: tasks.length,
    today: new Set([...Object.values(todayGroups).flat(), ...unscheduled, ...revisitNow].map(r => r.id)).size,
    list: tasks.length,
    plan: new Set(state?.allocation?.map(item => item.task)).size,
    review: review.length,
    changes: pending.length,
    later: later.length,
    archive: archiveRows.length,
  };
  const problem = error && (
    <p role="alert" className="my-2 break-words text-sm text-destructive">
      {error}
    </p>
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-foreground">
      <header className="flex flex-wrap items-center gap-2 px-4 py-4 md:px-6">
        <div className="mr-auto flex w-full flex-wrap rounded-md border border-border p-0.5 sm:w-auto sm:max-w-full">
          {(Object.keys(views) as (keyof typeof views)[]).map((v) => (
            <button
              key={v}
              aria-pressed={v === view}
              onDragOver={e => {
                if (!dragged.current || busy || !canMoveTo(dragged.current, v)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                highlight(v);
              }}
              onDragLeave={() => highlight(null)}
              onDrop={e => {
                const r = dragged.current;
                if (!r || busy || !canMoveTo(r, v)) return;
                e.preventDefault();
                dragged.current = null;
                highlight(null);
                sendTo(r, v);
              }}
              className={cn(
                "rounded px-1 sm:px-3 py-1.5 text-xs sm:text-sm text-muted-foreground hover:text-foreground",
                "grow whitespace-nowrap sm:grow-0",
                ["board", "today", "list", "plan"].includes(v) && "basis-1/4 sm:basis-auto",
                v === view && "bg-secondary font-medium text-foreground",
                dropTarget === v && "bg-foreground text-background ring-2 ring-foreground hover:text-background",
              )}
              onClick={() => show(v)}
            >
              {views[v]} · {counts[v]}
              {v === "changes" && autoToday > 0 && (
                <span
                  className="ml-1 text-success"
                  title="Автоматически отмечено сегодня"
                >
                  ✓{autoToday}
                </span>
              )}
            </button>
          ))}
        </div>
        {state?.connected && (
          <button
            disabled={busy}
            className="mr-auto text-xs md:mr-2 text-muted-foreground hover:text-foreground"
            onClick={() => run(async () => set(await rpc.call("sync")))}
          >
            {busy
              ? "Обновление…"
              : (state.last
                  ? new Date(state.last).toLocaleTimeString("ru-RU", {
                      hour: "2-digit",
                      minute: "2-digit",
                    }) + " · "
                  : "") + "Обновить"}
          </button>
        )}
        <Button
          className="ml-auto md:ml-0"
          size="sm"
          variant="ghost"
          onClick={() => edit("join")}
        >
          По ссылке
        </Button>
        <Button size="sm" onClick={() => edit(fresh)}>
          + Задача
        </Button>
      </header>
      {view !== "plan" && view !== "review" && view !== "changes" && tags.length > 0 && (
        <div
          aria-label="Фильтр по тегам"
          className="flex shrink-0 items-center gap-1 sm:flex-wrap overflow-x-auto px-4 pb-3 md:px-6"
        >
          {["", ...tags].map((tag) => (
            <button
              type="button"
              key={tag}
              aria-pressed={(active ?? "") === tag}
              className={cn(
                "shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
                (active ?? "") === tag &&
                  "bg-secondary font-medium text-foreground",
              )}
              onClick={() => selectTag(active === tag ? "" : tag.toLowerCase())}
            >
              {tag ? "#" + tag : "Все задачи"}
            </button>
          ))}
        </div>
      )}
      {state?.warning && (
        <p className="px-4 pb-2 text-sm text-warning">{state.warning}</p>
      )}
      {state?.analysisWarning && view !== "changes" && (
        <p className="px-4 pb-2 text-sm text-warning">
          {state.analysisWarning}
        </p>
      )}
      {!editor && problem}
      {!state ? (
        <p className="px-4">Загрузка…</p>
      ) : view === "board" ? (
        <div className="flex min-h-0 flex-1 snap-x scroll-px-4 gap-3 md:scroll-px-6 overflow-x-auto px-4 pb-4 md:px-6">
          {stages.map((s) => {
            const group = tasks.filter((r) => r.status === s);
            return (
              <section
                key={s}
                className="flex min-h-0 min-w-[76vw] sm:min-w-[225px] flex-1 snap-start flex-col rounded-xl bg-muted/40 p-2"
                onDragOver={(e) => {
                  if (dragged.current) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const from = dragged.current;
                  if (from && from.status !== s) move(from, s);
                  else if (
                    from &&
                    e.target === e.currentTarget &&
                    group.length &&
                    group.at(-1) !== from
                  )
                    reorder(from, group.at(-1)!, true);
                  dragged.current = null;
                }}
              >
                <div className="mb-2 flex items-center gap-2 px-1.5 py-1">
                  <span className={cn("size-2.5 rounded-full", color[s])} />
                  <h2 className="text-sm font-semibold">{columns[s]}</h2>
                  <span
                    className={cn(
                      "text-xs tabular-nums text-muted-foreground",
                      s === "doing" &&
                        workload > limit &&
                        "rounded bg-warning/10 px-1 font-semibold text-warning",
                    )}
                    title={
                      s === "doing"
                        ? "Мягкий лимит по всем проектам"
                        : "Задач в колонке"
                    }
                  >
                    {s === "doing"
                      ? (active ? group.length + " · всего " : "") +
                        workload +
                        "/" +
                        limit
                      : group.length}
                  </span>
                  <button
                    className="ml-auto size-6 rounded text-lg leading-5 text-muted-foreground hover:bg-secondary"
                    aria-label={"Добавить в «" + columns[s] + "»"}
                    onClick={() => edit({ ...fresh, status: s })}
                  >
                    +
                  </button>
                </div>
                <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
                  {group.map(task)}
                  {!group.length && (
                    <button
                      className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground hover:text-foreground"
                      onClick={() => edit({ ...fresh, status: s })}
                    >
                      + Добавить задачу
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 md:px-6">
          {view === "plan" ? (
            state?.allocation ? <AllocationPanel rows={rows} items={state.allocation} week={state.week}
              busy={busy} edit={edit} visit={visit} prepare={(row,item)=>delegate({row,item})}
              assign={item=>run(()=>rpc.call("planSteps",{items:[item]}))}
              measure={async m=>{
                let ok=false;
                await run(async()=>{ok=await rpc.call("measure",m)});
                return ok;
              }} /> : <p>Загружаю разбор…</p>
          ) : view === "changes" ? (
            <div className="mx-auto max-w-4xl py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h1 className="text-lg font-semibold">
                  Изменения
                </h1>
                <span className="text-xs text-muted-foreground">
                  {!state.analysisWarning && (state.smart ? "Astra · bb" : "Локальный анализ")}
                  {!!state.analyzed &&
                    " · " +
                      day(state.analyzed) +
                      " " +
                      new Date(state.analyzed).toLocaleTimeString("ru-RU", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                </span>
              </div>
              {state.analysisWarning && (
                <p role="alert" className="my-2 text-sm text-warning">
                  {state.analysisWarning}
                </p>
              )}
              {state.smart && !!state.morningAt && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Утренняя сверка · {day(state.morningAt)} · {new Date(state.morningAt).toLocaleTimeString("ru-RU", {hour:"2-digit",minute:"2-digit",timeZone:"Asia/Dubai"})} Дубай
                </p>
              )}
              <div className="my-4 flex flex-wrap gap-x-5 gap-y-1 rounded-lg bg-muted px-3 py-2 text-sm">
                <span>Автоматически сегодня · <strong>{autoToday}</strong></span>
                <span>На проверке · <strong>{pending.length}</strong></span>
              </div>
              {!!pending.length && <h2 className="text-sm font-semibold">Требуют решения</h2>}
              {pending.length ? (
                pending.map(changeItem)
              ) : !autoToday && (
                <p className="mt-3 text-sm text-muted-foreground">
                  Нет предложений. Здесь появятся изменения по перепискам и
                  результатам сессий bb.
                </p>
              )}
              <h2 className="mt-8 border-t border-border pt-4 text-base font-semibold">
                {recentAuto.length ? "Обновлено сегодня" : "История"}
              </h2>
              {recentAuto.map(changeItem)}
              {!!recentAuto.length && <h2 className="mt-6 text-base font-semibold">История</h2>}
              <p className="mt-1 text-sm text-muted-foreground">
                Однозначно подтверждённые пункты отмечаются автоматически.
                Применённое изменение можно откатить, пока поле не изменилось
                снова.
              </p>
              {past.slice(0, historyLimit).map(changeItem)}
              {past.length > historyLimit && (
                <Button
                  className="my-3"
                  size="sm"
                  variant="outline"
                  onClick={() => more((n) => n + 20)}
                >
                  Показать ещё
                </Button>
              )}
            </div>
          ) : view === "review" ? (
            <>
              <p className="mb-2 text-sm text-muted-foreground">
                {review.length
                  ? "На доску попадут только подтверждённые задачи. Открой карточку, чтобы уточнить детали."
                  : "Всё разобрано. Здесь появятся задачи из «Избранного», переписок и сессий bb."}
              </p>
              {review.map(task)}
            </>
          ) : view === "later" ? (
            <div className="mx-auto max-w-4xl space-y-2 py-2">
              <h1 className="text-lg font-semibold">Later · {later.length}</h1>
              <p className="text-sm text-muted-foreground">
                {later.length ? "Сроки на паузе. В день пересмотра задача появится в «Сегодня» и останется здесь до твоего решения."
                  : "Перетащи карточку на вкладку Later или нажми на неё правой кнопкой и выбери «Отложить в Later»."}
              </p>
              {later.map(task)}
            </div>
          ) : view === "today" ? (
            <div className="mx-auto max-w-4xl space-y-5 py-2">
              <h1 className="text-lg font-semibold">
                {new Date(now)
                  .toLocaleDateString("ru-RU", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })
                  .replace(/^./, (c) => c.toUpperCase())}
              </h1>
              {revisitNow.length > 0 && (
                <section>
                  <h2 className="mb-1 text-sm font-semibold">Пересмотреть из Later · {revisitNow.length}</h2>
                  {revisitNow.map(task)}
                </section>
              )}
              {Object.entries(todayGroups).map(([name, items]) => (
                <section key={name} className="border-t border-border pt-3">
                  <h2
                    className={cn(
                      "mb-1 text-sm font-semibold",
                      name === "Просрочено" &&
                        items.length > 0 &&
                        "text-destructive",
                    )}
                  >
                    {name}{" "}
                    <span className="ml-1 font-normal text-muted-foreground">
                      {name === "Фокус дня"
                        ? focused + "/" + limit
                        : items.length}
                    </span>
                  </h2>
                  {name === "Фокус дня" &&
                    focused < limit &&
                    focusChoices.length > 0 && (
                      <select
                        aria-label="Добавить в фокус дня"
                        disabled={busy}
                        value=""
                        className="my-2 h-9 w-full max-w-sm rounded-md border border-input bg-background px-2 text-sm"
                        onChange={(e) => {
                          const id = e.currentTarget.value;
                          if (id)
                            run(() => rpc.call("focus", { id, enabled: true }));
                        }}
                      >
                        <option value="">☆ Выбрать задачу на сегодня</option>
                        {focusChoices.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.title}
                          </option>
                        ))}
                      </select>
                    )}
                  {items.length ? (
                    items.map(task)
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {name === "Фокус дня"
                        ? active && focused
                          ? "У этого проекта нет задач в фокусе."
                          : "Можно отметить до трёх задач звёздочкой на доске или в списке."
                        : "Нет задач"}
                    </p>
                  )}
                  {name === "Напомнить" && unscheduled.length > 0 && (
                    <details className="mt-2 text-sm">
                      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                        Без даты напоминания · {unscheduled.length}
                      </summary>
                      {unscheduled.map(task)}
                    </details>
                  )}
                </section>
              ))}
            </div>
          ) : listRows.length ? (
            stages.flatMap((s) => listRows.filter((r) => r.status === s).map(task))
          ) : (
            <p className="text-sm text-muted-foreground">Пока нет задач.</p>
          )}
        </div>
      )}
      <dialog
        ref={modal}
        className={cn(
          "fixed inset-0 m-auto max-h-none max-w-none overflow-hidden rounded-xl border border-border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/40",
          draft ? "w-[min(1220px,96vw)]" : "w-[min(460px,92vw)]",
        )}
        onCancel={(e) => {
          e.preventDefault();
          if (!busy) edit(null);
        }}
      >
        {editor && (
          <form
            className="flex max-h-[94dvh] flex-col text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft) {
                if (current && !current.manualArchive && !current.review && current.status !== "done" && revisit !== (draft.later ?? "") && !dirty) {
                  defer(draft, revisit, true);
                  return;
                }
                const updated = withSteps(withTags(draft));
                if (
                  updated.watch &&
                  !/^cv_[a-zA-Z0-9_-]{1,97}$/.test(updated.watch)
                ) {
                  fail("Проверь ссылку на переписку OneSpace");
                  return;
                }
                if (
                  updated.steps.length > 100 ||
                  updated.steps.some(
                    (s) => !s.title.trim() || s.title.length > 240,
                  )
                ) {
                  fail(
                    "Проверь названия подзадач. До 100 пунктов по 240 символов.",
                  );
                  return;
                }
                if (
                  updated.tags.length > 12 ||
                  updated.tags.some((t) => t.length > 40)
                ) {
                  fail("До 12 тегов по 40 символов");
                  return;
                }
                run(
                  () =>
                    draft.id
                      ? rpc.call("edit", updated)
                      : rpc.call("add", updated),
                  true,
                );
              } else
                run(
                  () =>
                    rpc.call(
                      "acceptLink",
                      pairing ? { url: code } : { url: code, name: nickname },
                    ),
                  true,
                );
            }}
          >
            <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4 md:px-6 md:py-5">
              <h2 className="text-sm font-medium text-muted-foreground">
                {!draft
                  ? "Присоединиться к задаче"
                  : draft.id
                    ? sources(draft) + (draft.at ? " · " + day(draft.at) : "")
                    : "Новая задача"}
              </h2>
              {draft ? (
                <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_290px] lg:gap-6">
                  <div className="flex min-w-0 flex-col gap-3">
                    <textarea
                      required
                      autoFocus
                      maxLength={300}
                      rows={1}
                      aria-label="Название"
                      placeholder="Что нужно сделать?"
                      className="min-w-0 resize-none [field-sizing:content] rounded bg-transparent text-xl font-semibold leading-7 focus-visible:outline-ring"
                      value={draft.title}
                      onChange={(e) =>
                        open({ ...draft, title: e.target.value })
                      }
                    />
                    <textarea
                      maxLength={4000}
                      rows={1}
                      aria-label="Описание"
                      placeholder="Описание"
                      className="min-w-0 resize-none [field-sizing:content] rounded-md border border-input bg-transparent p-2 leading-5"
                      value={draft.notes}
                      onChange={(e) =>
                        open({ ...draft, notes: e.target.value })
                      }
                    />
                    {draft.status === "wait" && (
                      <div className="grid gap-3 rounded-lg bg-muted/50 p-3 md:grid-cols-[1fr_1.5fr_175px]">
                        <label className="min-w-0">
                          От кого ждём
                          <Input
                            className="mt-1 h-9"
                            maxLength={120}
                            placeholder="Имя"
                            value={draft.who}
                            onChange={(e) =>
                              open({ ...draft, who: e.target.value })
                            }
                          />
                        </label>
                        <label className="min-w-0">
                          Что ждём
                          <textarea
                            rows={1}
                            className="mt-1 block w-full resize-none rounded-md border border-input bg-transparent px-2 py-1.5 leading-5 [field-sizing:content]"
                            maxLength={500}
                            value={draft.what}
                            onChange={(e) =>
                              open({ ...draft, what: e.target.value })
                            }
                          />
                        </label>
                        <label className="min-w-0">
                          Когда напомнить
                          <Input
                            type="date"
                            className="mt-1 h-9"
                            value={draft.remind}
                            onChange={(e) =>
                              open({ ...draft, remind: e.target.value })
                            }
                          />
                        </label>
                        {state?.connected &&
                          !["guest", "offline"].includes(draft.sharing) &&
                          (draft.ref.startsWith("cv_") &&
                          draft.source !== "Telegram" &&
                          !draft.watch ? (
                            <p className="text-xs text-muted-foreground md:col-span-3">
                              Проверяем ответы в исходной переписке. Для группы
                              укажи точное имя.
                            </p>
                          ) : (
                            <label className="text-xs md:col-span-3">
                              Чат OneSpace для ответов · только тебе
                              <Input
                                className="mt-1 h-9"
                                placeholder="Ссылка на чат или cv_…"
                                value={draft.watch}
                                onChange={(e) => {
                                  const v = e.target.value.trim();
                                  open({
                                    ...draft,
                                    watch:
                                      v.match(
                                        /[?&]c=(cv_[a-zA-Z0-9_-]+)/,
                                      )?.[1] ?? v,
                                  });
                                }}
                              />
                            </label>
                          ))}
                      </div>
                    )}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label htmlFor="new-step" className="font-medium">
                          Подзадачи
                        </label>
                        {!!draft.steps.length && (
                          <Progress steps={draft.steps} />
                        )}
                      </div>
                      <div>
                        {draft.steps.map((step, i) => {
                          const change = (patch: Partial<typeof step>) =>
                            open({
                              ...draft,
                              steps: draft.steps.map((s, j) =>
                                i === j ? { ...s, ...patch } : s,
                              ),
                            });
                          return (
                            <div
                              key={i}
                              className="group flex items-center gap-1 border-b border-border px-1 py-0.5"
                            >
                              <Checkbox
                                aria-label={"Выполнено · " + step.title}
                                checked={step.done}
                                onCheckedChange={(v) =>
                                  change({ done: v === true })
                                }
                              />
                              <textarea
                                rows={1}
                                aria-label={"Подзадача " + (i + 1)}
                                maxLength={240}
                                value={step.title}
                                className={cn(
                                  "min-w-0 flex-1 resize-none rounded bg-transparent px-1 py-1 leading-5 [field-sizing:content] [overflow-wrap:anywhere]",
                                  step.done &&
                                    "text-muted-foreground line-through",
                                )}
                                onChange={(e) =>
                                  change({ title: e.target.value })
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    stepEntry.current?.focus();
                                  }
                                }}
                              />
                              {current?.team && (
                                <select
                                  className="max-w-[25%] rounded bg-muted p-1 text-xs"
                                  aria-label={
                                    "Ответственный за пункт " + (i + 1)
                                  }
                                  value={step.assignee ?? ""}
                                  onChange={(e) =>
                                    change({
                                      assignee: e.target.value || undefined,
                                    })
                                  }
                                >
                                  <option value="">Никто</option>
                                  {current.team.members.map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.name}
                                    </option>
                                  ))}
                                </select>
                              )}
                              {[-1, 1].map((delta) => (
                                <button
                                  type="button"
                                  key={delta}
                                  aria-label={
                                    (delta < 0
                                      ? "Поднять пункт "
                                      : "Опустить пункт ") +
                                    (i + 1)
                                  }
                                  disabled={!draft.steps[i + delta]}
                                  className="size-6 shrink-0 rounded text-muted-foreground opacity-60 hover:bg-secondary group-hover:opacity-100 disabled:invisible"
                                  onClick={() => {
                                    const steps = [...draft.steps];
                                    steps.splice(i, 1);
                                    steps.splice(i + delta, 0, step);
                                    open({ ...draft, steps });
                                  }}
                                >
                                  {delta < 0 ? "↑" : "↓"}
                                </button>
                              ))}
                              <button
                                type="button"
                                aria-label={"Убрать подзадачу " + (i + 1)}
                                className="size-7 rounded text-base text-muted-foreground hover:bg-secondary"
                                onClick={() =>
                                  open({
                                    ...draft,
                                    steps: draft.steps.filter(
                                      (_, j) => i !== j,
                                    ),
                                  })
                                }
                              >
                                ×
                              </button>
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex items-center gap-1 rounded-md border border-input px-2 py-1 focus-within:border-ring">
                        <textarea
                          ref={stepEntry}
                          id="new-step"
                          rows={stepInput.includes("\n") ? 3 : 1}
                          className="min-w-0 flex-1 resize-none bg-transparent py-1 outline-none [field-sizing:content]"
                          placeholder="Добавить пункт или вставить список"
                          value={stepInput}
                          onChange={(e) => setStepInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              e.key === "Enter" &&
                              !e.shiftKey &&
                              !e.nativeEvent.isComposing
                            ) {
                              e.preventDefault();
                              appendSteps(draft);
                            }
                          }}
                        />
                        <button
                          type="button"
                          aria-label="Добавить подзадачи"
                          className="size-7 rounded text-lg hover:bg-secondary disabled:text-muted-foreground"
                          disabled={!stepInput.trim()}
                          onClick={() => appendSteps(draft)}
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                  <aside className="flex min-w-0 flex-col gap-4 border-t border-border pt-4 lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
                    <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
                      <span>Статус</span>
                      <Stage
                        value={draft.status}
                        change={(s) => open({ ...draft, status: s })}
                      />
                      <span>Срок</span>
                      <Input
                        aria-label="Срок"
                        type="date"
                        className="h-8 w-auto min-w-0"
                        value={draft.due}
                        onChange={(e) =>
                          open({ ...draft, due: e.target.value })
                        }
                      />
                    </div>
                    {current && !current.manualArchive && !current.review && current.status !== "done" && current.sharing !== "offline" && (
                      <div className="space-y-2 rounded-md border border-border p-3">
                        <label htmlFor="later-date" className="block font-medium">Later · Дата пересмотра</label>
                        <p className="text-xs text-muted-foreground">
                          {dirty ? "Сначала сохрани изменения карточки." : "Только для тебя. Без даты задача останется в Later без напоминаний."}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input id="later-date" type="date" aria-label="Дата пересмотра"
                            className="h-8 min-w-0 flex-1 basis-32" value={revisit} disabled={busy || dirty}
                            onChange={e => setRevisit(e.target.value)} />
                          <Button type="button" variant="outline" size="sm"
                            disabled={busy || dirty || draft.later === revisit}
                            onClick={() => defer(draft, revisit, true)}>
                            {draft.later == null ? "В Later" : "Сохранить дату"}
                          </Button>
                        </div>
                        {draft.later != null && (
                          <Button type="button" size="sm" variant="outline" disabled={busy || dirty}
                            onClick={() => defer(draft, null, true)}>Вернуть на доску</Button>
                        )}
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <label className="font-medium" htmlFor="task-tags">
                        Теги
                      </label>
                      <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-input p-1.5 focus-within:border-ring">
                        {draft.tags.map((t) => (
                          <button
                            key={t}
                            type="button"
                            aria-label={"Убрать тег " + t}
                            className="max-w-full truncate rounded bg-secondary px-2 py-1 text-xs font-medium"
                            onClick={() =>
                              open({
                                ...draft,
                                tags: draft.tags.filter((tag) => tag !== t),
                              })
                            }
                          >
                            #{t} ×
                          </button>
                        ))}
                        <input
                          id="task-tags"
                          className="min-w-24 flex-1 bg-transparent px-1 py-1 outline-none"
                          value={tagInput}
                          placeholder={
                            draft.tags.length ? "Ещё тег" : "Например, Проект"
                          }
                          onChange={(e) => setTagInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (
                              (e.key === "Enter" || e.key === ",") &&
                              !e.nativeEvent.isComposing
                            ) {
                              e.preventDefault();
                              commitTag(draft);
                            }
                          }}
                        />
                        {tagInput.trim() && (
                          <button
                            type="button"
                            className="text-xs font-medium px-1"
                            onClick={() => commitTag(draft)}
                          >
                            Добавить
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {tags
                          .filter(
                            (t) =>
                              !draft.tags.some(
                                (d) => d.toLowerCase() === t.toLowerCase(),
                              ) &&
                              t
                                .toLowerCase()
                                .includes(
                                  tagInput
                                    .trim()
                                    .replace(/^#/, "")
                                    .toLowerCase(),
                                ),
                          )
                          .slice(0, 6)
                          .map((t) => (
                            <button
                              key={t}
                              type="button"
                              className="max-w-full truncate rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                              onClick={() => commitTag(draft, t)}
                            >
                              + {t}
                            </button>
                          ))}
                      </div>
                    </div>
                    {current && astraAction(current, dirty)}
                    {!!draft.origins?.length && (
                      <details className="rounded-md border border-border px-3 py-2 text-sm">
                        <summary className="cursor-pointer font-medium">
                          Источники · {draft.origins.length}
                        </summary>
                        {draft.origins.map((o, i) => (
                          <div key={i} className="mt-2 border-t border-border pt-2 [overflow-wrap:anywhere]">
                            <div className="text-xs text-muted-foreground">
                              {o.source} · {day(o.at)}
                              {o.ref && o.ref !== draft.ref && (o.source === "bb" ? (
                                <button type="button" className="ml-2 underline" onClick={() => nav.toThread(o.ref)}>Открыть сессию</button>
                              ) : (
                                null
                              ))}
                            </div>
                            <div className="whitespace-pre-wrap">
                              {o.source === "OneSpace" && draft.origins?.some(
                                other => other.source !== "OneSpace" && other.quote === o.quote,
                              ) ? o.title : o.quote || o.title}
                            </div>
                          </div>
                        ))}
                      </details>
                    )}
                    {draft.ref &&
                      (draft.source === "bb" ? (
                        <button
                          type="button"
                          className="text-left underline"
                          onClick={() => nav.toThread(draft.ref)}
                        >
                          Открыть сессию
                        </button>
                      ) : (
                        null
                      ))}
                    {draft.status === "wait" && draft.watch && (
                      null
                    )}
                    {current &&
                      !current.review &&
                      (state?.canHost || current.team) && (
                        <Members
                          key={current.id}
                          current={current}
                          displayName={state?.displayName ?? ""}
                          dirty={dirty}
                          busy={busy}
                          run={run}
                        />
                      )}
                    {draft.team && !current && <p>Доступ к задаче закрыт.</p>}
                    {current && draft.version !== current.version && (
                      <p>
                        Карточка изменилась. Закрой и открой её заново перед
                        редактированием.
                      </p>
                    )}
                  </aside>
                </div>
              ) : (
                <>
                  <p>
                    Вставь приглашение от владельца. Если уже открыл задачу в
                    браузере, возьми там ссылку «Добавить в bb».
                  </p>
                  <Input
                    required
                    type="password"
                    autoFocus
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Ссылка на задачу"
                  />
                  {pairing ? (
                    <p>
                      Подключится твой профиль из браузера. Доступ сохранится и
                      там.
                    </p>
                  ) : (
                    <Input
                      required
                      maxLength={48}
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder="Твоё имя для коллег"
                    />
                  )}
                </>
              )}
            </div>
            {error && <div className="shrink-0 px-4">{problem}</div>}
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-background px-3 py-3 md:px-6">
              {current?.sharing === "off" && (
                <Button
                  type="button"
                  className="mr-auto"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    confirmHide || current.review
                      ? run(
                          () =>
                            rpc.call("hide", {
                              id: current.id,
                              version: draft!.version,
                            }),
                          true,
                        )
                      : confirm(true)
                  }
                >
                  {current.review
                    ? "Неактуально"
                    : confirmHide
                      ? "Точно убрать"
                      : "Убрать"}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => edit(null)}
              >
                Отмена
              </Button>
              <Button
                type="submit"
                disabled={
                  busy ||
                  current?.sharing === "offline" ||
                  (!!draft?.team && !current) ||
                  (current && current.version !== draft?.version) ||
                  (!!draft && !draft.title.trim())
                }
              >
                {busy
                  ? "Подожди…"
                  : draft && !dirty && revisit !== (draft.later ?? "")
                    ? (draft.later == null ? "Отложить" : "Обновить")
                  : !draft
                    ? "Присоединиться"
                    : draft.review
                      ? "Актуально"
                      : draft.id
                        ? "Сохранить"
                        : "Добавить"}
              </Button>
            </div>
          </form>
        )}
      </dialog>
      {handoff && (
        <AstraDialog row={handoff.row} item={handoff.item} close={() => delegate(null)} visit={visit} />
      )}
    </div>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "board",
    title: "Switchouse Tasks",
    icon: "ListTodo",
    path: "board",
    component: Board,
  });
});
