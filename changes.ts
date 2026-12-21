import { createHash } from "node:crypto";
import { z } from "zod";
import type { Row } from "./server";
import { key } from "./capture.ts";
import { localDay } from "./workflow.ts";
import { similarities } from "./matcher.ts";

export type Evidence = {
  source: string;
  ref: string;
  at: number;
  text: string;
  mine: boolean;
  context?: string;
  sender?: string;
  scope?: string;
  outcome?: string;
  direct?: boolean;
};
export const changeSchema = z.object({
  id: z.string(),
  task: z.string(),
  title: z.string(),
  kind: z.enum(["step", "add", "finish", "due", "status", "progress"]),
  reason: z.string().optional(),
  locked: z.boolean().optional(),
  value: z.string(),
  before: z.string(),
  source: z.string(),
  ref: z.string(),
  quote: z.string(),
  at: z.number(),
  state: z.enum([
    "pending",
    "automatic",
    "accepted",
    "rejected",
    "undone",
    "obsolete",
  ]),
  acted: z.number(),
});
export type Change = z.infer<typeof changeSchema>;
export type Signal = Evidence & {
  kind: "result" | "add" | "due" | "status";
  value: string;
  hash: string;
};
const completed =
  /(?:^|\s)(?:отправил|выслал|прислал|скинул|сделал|подготовил|проверил|перен[её]с|обновил|исправил|опубликовал|запустил|подключил|получил|согласовал|подписал|оплатил|утвердил|добавил|настроил|создал|завершил|закрыл|написал|передал|позвонил|подтвердил|разместил|загрузил|внедрил|реализовал|собрал|пров[её]л|отослал|закончил|присоединил|отправлен|подключ[её]н|подписан|согласован|готов|выполнен|оплачен|исправлен|настроен|заверш[её]н|запущен|сделан|sent|done|completed|signed|confirmed|deployed|paid|finished|implemented|fixed|connected|delivered|published|approved)(?:а|и|о|ы)?(?=$|[\s.,!:])/iu;
const skip =
  /(?:парол|password|токен|api[ _-]?key|bearer |\d{8,}|[\w-]{35,}|https?:\/\/|[?？]|(?:^|\s)(?:не|нет|если|когда|чтобы|якобы|пример|возможно|представим|допустим|частично|пока|планирую|not|never|if|will|would|didn['’]t|haven['’]t|failed)(?:$|[\s,.!]))/iu;
const months =
  "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(
    " ",
  );
function deadline(s: string, at: number) {
  if (
    !/(?:срок|дедлайн|переносим|перенесли|перен[её]с|перенести на|новая дата|deadline|due date|rescheduled)/iu.test(
      s,
    )
  )
    return "";
  if (/(?:срок|дедлайн) (?:был|прош[её]л|ист[её]к)/iu.test(s)) return "";
  const rel = s.match(
    /(?:^|\s)(послезавтра|завтра|сегодня|tomorrow|today)(?=$|[\s.!])/iu,
  );
  if (rel)
    return localDay(
      at +
        (/послезавтра/i.test(rel[1]!)
          ? 2
          : /завтра|tomorrow/i.test(rel[1]!)
            ? 1
            : 0) *
          86400000,
    );
  const iso = s.match(/\b\d{4}-\d\d-\d\d\b/);
  if (iso) return z.iso.date().safeParse(iso[0]).success ? iso[0] : "";
  const m = s
    .toLowerCase()
    .match(
      /(?:^|\s)(\d{1,2})(?:[./](\d{1,2})|\s+([а-я]+))(?:(?:[./]|\s+)(20\d\d))?(?=$|[\s,.!])/u,
    );
  if (!m) return "";
  const month = m[2] ? Number(m[2]) : months.indexOf(m[3]!) + 1;
  const date = [
    m[4] ?? localDay(at).slice(0, 4),
    String(month).padStart(2, "0"),
    m[1]!.padStart(2, "0"),
  ].join("-");
  return z.iso.date().safeParse(date).success && (m[4] || date >= localDay(at))
    ? date
    : "";
}
export function extract(e: Evidence): Signal[] {
  return extractRecent(e,1);
}
export function extractRecent(e: Evidence, days: number): Signal[] {
  const results: Signal[] = [];
  if (!e.at || !Number.isFinite(e.at) || e.at < Date.now() - days * 86400000)
    return results;
  for (const raw of e.text
    .slice(0, 12000)
    .split(/\n|(?<=[.!?])\s+(?=[А-ЯЁA-Z])/u)) {
    if (/^\s*[>|`]/.test(raw)) continue;
    const checked =
      /^\s*(?:✅|\[[xX]\])/.test(raw) && e.mine && e.source === "Избранное";
    const text = raw
      .replace(/^\s*\[[xX]\]\s*/, "")
      .replace(/^[\s*•✅\-]+/u, "")
      .replaceAll("**", "")
      .trim();
    const extraRequest =
      /^(?:можешь|можете|сможете|сможешь) (?:ещ[её] |также |дополнительно )?(?:прислать|добавить|отправить|подключить|подготовить|сделать) .{4,}[?？]$/iu.test(
        text,
      );
    if (
      text.length < 6 ||
      text.length > 400 ||
      skip.test(extraRequest ? text.slice(0, -1) : text)
    )
      continue;
    const due = deadline(text, e.at);
    const add = text.match(
      /(?:^|\s)(?:ещ[её] нужно|нужно также|дополнительно нужно|надо ещё|также нужно|новая подзадача|добавь(?:те)? (?:пункт|подзадачу)|please also)[: ]+(.{5,240})$/iu,
    );
    const request =
      /^(?:пожалуйста,? )?(?:подключите|добавьте|пришлите|подготовьте|обновите|отправьте|сделайте|добавь|подключи|пришли|отправь|подготовь|please (?:add|send|prepare))\s+.{4,}/iu.test(
        text,
      );
    const status = /(?:^|\s)(?:взял(?:а|и)? в работу|статус[: ]+в работе)(?:$|[\s.,!])/iu.test(text)
      ? "doing"
      : /(?:^|\s)(?:жду|ждём|ждем|ожидаю|ожидаем) (?:ответа|согласования|подтверждения)(?:$|[\s.,!])/iu.test(text)
        ? "wait" : "";
    const kind = due
      ? "due"
      : add || request || extraRequest
        ? "add"
        : checked || completed.test(text)
          ? "result"
          : status ? "status" : null;
    if (!kind) continue;
    const value = kind === "status" ? status : due || add?.[1] || text;
    if (kind === "add" && value.length > 240) continue;
    const hash = createHash("sha256")
      .update(JSON.stringify([e.source, e.ref, e.at, key(text)]))
      .digest("hex");
    results.push({
      ...e,
      text: checked ? "✅ " + text : text,
      kind,
      value,
      hash,
    });
  }
  return results;
}
const inflections: Record<string, string> = {
  отправил: "отправить",
  подготовил: "подготовить",
  сделал: "сделать",
  проверил: "проверить",
  обновил: "обновить",
  исправил: "исправить",
  опубликовал: "опубликовать",
  запустил: "запустить",
  подключил: "подключить",
  получил: "получить",
  согласовал: "согласовать",
  подписал: "подписать",
  оплатил: "оплатить",
  утвердил: "утвердить",
  добавил: "добавить",
  настроил: "настроить",
  создал: "создать",
  написал: "написать",
  передал: "передать",
  подтвердил: "подтвердить",
  загрузил: "загрузить",
  собрал: "собрать",
  sent: "send",
  signed: "sign",
  published: "publish",
  confirmed: "confirm",
  deployed: "deploy",
  paid: "pay",
  fixed: "fix",
};
function exact(s: Signal, title: string) {
  if (
    s.source === "Избранное" &&
    s.mine &&
    s.text.startsWith("✅ ") &&
    key(s.text) === key(title)
  )
    return true;
  const [verb, ...words] = key(s.text)
    .replace(/^(?:я|мы|i|we) /, "")
    .split(" ");
  const action = inflections[verb!] ?? inflections[verb!.replace(/[аи]$/, "")];
  return (
    !!action &&
    words.join(" ").length >= 6 &&
    [action, ...words].join(" ") === key(title) &&
    !/(?:[,;:«»"“”]|(?:^|\s)(?:или|и|ли|только|почти|но|наверное|кажется|and|or|almost)(?:\s|$))/iu.test(
      s.text,
    )
  );
}
export function linked(r: Row, e: Evidence) {
  return (
    r.runs?.some((run) => run.thread === e.ref) ||
    (r.ref === e.ref &&
      (r.source !== "Telegram" ||
        (e.source === "Избранное" && e.text.startsWith("✅ "))) &&
      !!r.ref) ||
    (r.origins?.some(o => o.ref === e.ref && !!o.ref &&
      (e.source !== "Избранное" || e.text.startsWith("✅ "))) ?? false) ||
    (r.watch === e.ref && !!r.watch)
  );
}
export async function analyze(
  dir: string,
  signals: Signal[],
  rows: Row[],
  liveSince: number,
) {
  const active = rows.filter(
    (r) =>
      !r.review &&
      r.status !== "done" &&
      !["guest", "offline"].includes(r.sharing),
  );
  const targets = active.flatMap((r) =>
    [r.title, ...r.steps.map((s) => s.title)].map((title, index) => ({
      r,
      title,
      index,
    })),
  );
  if (!targets.length || !signals.length) return [];
  const scores = await similarities(
    dir,
    signals.map((s) => (s.value && s.kind === "add" ? s.value : s.text)),
    targets.map((t) => t.title),
  );
  const result: Change[] = [];
  signals.forEach((s, i) => {
    const text = " " + key(s.text + " " + (s.context ?? "")) + " ";
    const ranked = targets
      .map(({ r, title, index }, j) => {
        const bound = linked(r, s);
        const tag = r.tags.some(
          (t) =>
            key(t).length >= 3 &&
            !["личное", "выходные"].includes(key(t)) &&
            text.includes(" " + key(t) + " "),
        );
        const same = exact(s, title);
        const score = scores[i]![j]!;
        return {
          r,
          title,
          index,
          bound,
          tag,
          same,
          score,
          rank: (same ? 1 : score) + (bound ? 0.18 : 0) + (tag ? 0.12 : 0),
        };
      })
      .sort((a, b) => b.rank - a.rank);
    const relevant =
      s.kind === "result" ? ranked : ranked.filter((t) => t.tag || t.bound);
    const first = relevant[0];
    if (!first) return;
    const { r, index, title, score, bound, tag, same } = first;
    const other = relevant.find((t) => t.r !== r);
    const gap = first.rank - (ranked[1]?.rank ?? 0);
    const anchored = bound || tag;
    if (
      s.at <= r.at ||
      (r.status === "wait" && r.waitSince && !s.mine && s.at <= r.waitSince) ||
      (r.status === "wait" &&
        r.who &&
        !s.mine &&
        s.sender &&
        !(" " + key(s.sender) + " ").includes(" " + key(r.who) + " "))
    )
      return;
    let kind: Change["kind"],
      value = s.value,
      before = "",
      automatic = false;
    if (s.kind === "result") {
      if (!same && (score < (anchored ? 0.58 : 0.82) || gap < 0.065)) return;
      if (same && gap < 0.05) return;
      if (index && r.steps[index - 1]?.done) return;
      kind = index ? "step" : "finish";
      if (!index && r.steps.some((st) => !st.done)) return;
      value = title;
      before = index ? "" : r.status;
      automatic =
        !!index &&
        same &&
        s.mine &&
        anchored &&
        s.at > Math.max(liveSince, r.changedAt) &&
        !ranked.slice(1).some((t) => t.same) &&
        r.sharing === "off" &&
        s.at <= Date.now() + 60000;
    } else {
      const anchors = ranked.filter((t) => !t.index && (t.bound || t.tag));
      if (
        !anchored ||
        (anchors.length > 1 &&
          other &&
          (first.rank - other.rank < 0.13 || (!tag && score < 0.55)))
      )
        return;

      kind = s.kind;
      if (kind === "status") {
        if (value === r.status || s.at <= r.changedAt || (!tag && !s.mine)) return;
        before = r.status;
      } else if (kind === "due") {
        if (value === r.due) return;
        before = r.due;
      } else if (
        r.steps.length >= 100 ||
        ranked.some(
          (t) => t.r === r && (t.score > 0.87 || key(t.title) === key(value)),
        )
      )
        return;
    }
    result.push({
      id: s.hash,
      task: r.id,
      title: r.title,
      kind,
      value,
      before,
      source: s.source,
      ref: s.ref,
      quote: s.text,
      at: s.at,
      state: automatic ? "automatic" : "pending",
      acted: Date.now(),
    });
  });
  return result;
}

// Patch one field only. Never replace a newer checklist with a snapshot.
export function patch(r: Row, c: Change, undo = false): Row | null {
  if (
    r.id !== c.task ||
    r.review ||
    r.title !== c.title ||
    (!undo && r.status === "done")
  )
    return null;
  if (c.kind === "progress") return r;
  if (c.kind === "due")
    return r.due === (undo ? c.value : c.before)
      ? { ...r, due: undo ? c.before : c.value }
      : null;
  if (c.kind === "status")
    return r.status === (undo ? c.value : c.before)
      ? { ...r, status: (undo ? c.before : c.value) as Row["status"] }
      : null;
  if (c.kind === "finish")
    return r.status === (undo ? "done" : c.before) &&
      (undo || r.steps.every((s) => s.done))
      ? { ...r, status: undo ? (c.before as Row["status"]) : "done" }
      : null;
  const matching = r.steps.filter((s) => key(s.title) === key(c.value));
  if (c.kind === "add" && !undo)
    return matching.length || r.steps.length >= 100
      ? null
      : { ...r, steps: [...r.steps, { title: c.value, done: false }] };
  const step = matching[0];
  if (!step || matching.length !== 1 || step.title !== c.value) return null;
  if (c.kind === "add")
    return step.done
      ? null
      : { ...r, steps: r.steps.filter((s) => s !== step) };
  if (step.done !== undo) return null;
  return {
    ...r,
    steps: r.steps.map((s) => (s === step ? { ...s, done: !undo } : s)),
  };
}
