import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { key, type Candidate } from "./capture.ts";
import { hashtags, uniqueTags } from "./tags.ts";
import { installed, similarities } from "./matcher.ts";
import type { Card } from "./share";
import type { Change } from "./changes";
import type { Row } from "./server";

export const origin = z.object({
  source: z.string(),
  ref: z.string(),
  at: z.number(),
  quote: z.string(),
  title: z.string(),
});
type Entry = z.infer<typeof origin> & {
  local: string;
  message: string;
  native: string | null;
};
type RecordRow = Pick<
  Row,
  "id" | "version" | "title" | "source" | "due" | "status" | "notes"
> & {
  hidden: number;
  review: number;
  tags: string;
  steps: string;
};
type Db = ReturnType<BbPluginApi["storage"]["database"]>;
export const migrations = [
  "CREATE TABLE origins(local TEXT, source TEXT, ref TEXT, at INTEGER, message TEXT, quote TEXT, title TEXT, native TEXT UNIQUE)",
  "CREATE INDEX originTask ON origins(local)",
  "INSERT INTO origins SELECT id,source,ref,at,'',CASE WHEN version=1 THEN title ELSE '' END,title,NULL FROM tasks WHERE source NOT IN ('OneSpace','Вручную')",
  "INSERT INTO origins SELECT t.id,'OneSpace',t.ref,t.at,'','',t.title,l.task FROM oneSpaceLinks l JOIN tasks t ON t.id=l.local WHERE t.source='OneSpace' AND l.step IS NULL",
  "CREATE TABLE separateTasks(a TEXT, b TEXT, PRIMARY KEY(a,b))",
];
export const pair = z.object({
  id: z.uuid(),
  target: z.uuid(),
  version: z.number(),
  targetVersion: z.number(),
  step: z.string(),
});
export type Pair = z.infer<typeof pair>;
const normalize = (s: string) =>
  s
    .normalize("NFC")
    .toLowerCase()
    .replace(/^(?:[-*•]|\d{1,2}[.)]|\[ \])\s*/u, "")
    .replace(/\s+/g, " ")
    .trim();

// A message can contain several independent actions. Require the same item too.
function same(a: Entry, b: Entry, saved: string) {
  if (a.source === b.source && normalize(a.title) !== normalize(b.title))
    return false;
  if (!a.quote || !b.quote) {
    if (!a.message || !b.message || normalize(a.title) !== normalize(b.title))
      return false;
  } else if (normalize(a.quote) !== normalize(b.quote)) return false;
  if (a.ref && b.ref && a.ref !== b.ref) return false;
  if (a.message && b.message)
    return a.message === b.message && !!(a.ref || b.ref);
  if (a.ref && a.ref === b.ref && a.at === b.at) return true;
  const other = a.source === "OneSpace" ? b : a;
  if ((a.source === "OneSpace") === (b.source === "OneSpace")) return false;
  if (other.source === "bb" || Math.abs(a.at - b.at) > 30 * 60000) return false;
  if (a.ref && a.ref === b.ref) return normalize(a.quote).length >= 12;
  return (
    !!saved &&
    other.source === "Telegram" &&
    other.ref === saved &&
    normalize(a.quote).length >= 24
  );
}

export function duplicates(
  db: Db,
  saved: string,
  insert: (
    v: Omit<Card, "version">,
    source: string,
    ref: string,
    at: number,
    review: boolean,
  ) => string,
  shared: (id: string) => boolean,
) {
  const get = (id: string) =>
    db.prepare("SELECT * FROM tasks WHERE id=?").get(id) as
      RecordRow | undefined;
  const separated = (a: string, b: string) =>
    !!db
      .prepare("SELECT 1 FROM separateTasks WHERE a=? AND b=?")
      .get(...[a, b].sort());
  function combine(from: RecordRow, to: RecordRow, step = "") {
    // Only untouched inbox items may disappear. Keep the original row for recovery.
    if (
      !from.review ||
      from.hidden ||
      from.version !== 1 ||
      from.status !== "todo" ||
      from.notes ||
      from.steps !== "[]" ||
      shared(from.id)
    )
      return false;
    const tags = uniqueTags([...JSON.parse(to.tags), ...JSON.parse(from.tags)]);
    if (tags.length > 12 || (from.due && to.due && from.due !== to.due))
      return false;
    const title =
      to.review && to.version === 1 && from.source === "OneSpace"
        ? from.title
        : to.title;
    const due = to.due || from.due;
    if (
      !to.hidden &&
      (title !== to.title || due !== to.due || JSON.stringify(tags) !== to.tags)
    ) {
      if (shared(to.id) || step || to.status === "done") return false;
      db.prepare(
        "UPDATE tasks SET title=?,tags=?,due=?,version=version+1 WHERE id=?",
      ).run(title, JSON.stringify(tags), due, to.id);
    }
    db.prepare(
      "UPDATE oneSpaceLinks SET local=?,step=coalesce(step,?) WHERE local=?",
    ).run(to.id, step || null, from.id);
    db.prepare("UPDATE origins SET local=? WHERE local=?").run(to.id, from.id);
    db.prepare("UPDATE tasks SET hidden=1 WHERE id=?").run(from.id);
    return true;
  }

  function reconcile() {
    const entries = db
      .prepare("SELECT * FROM origins WHERE quote!='' OR message!=''")
      .all() as Entry[];
    const changes = (
      db.prepare("SELECT details FROM changeLog").all() as { details: string }[]
    )
      .map((c) => JSON.parse(c.details) as Change)
      .filter((c) => c.kind === "add" && c.ref && c.state !== "obsolete");
    let changed = false;
    for (const a of entries) {
      if (a.source !== "OneSpace") continue;
      const matches = new Set(
        entries
          .filter((b) => b.local !== a.local && same(a, b, saved))
          .map((b) => b.local),
      );
      if (!matches.size && a.ref && a.quote) {
        // A request already routed to Changes must not also appear in New.
        // The mirror only resolves the step once that exact item exists.
        const routed = changes.filter(
          (c) =>
            c.ref === a.ref &&
            Math.abs(c.at - a.at) <= 30 * 60000 &&
            normalize(c.quote) === normalize(a.quote),
        );
        if (routed.length === 1) {
          const c = routed[0]!,
            to = get(c.task);
          const from = get(a.local)!;
          if (
            to &&
            !to.hidden &&
            !to.review &&
            !separated(from.id, to.id) &&
            combine(from, to, c.value)
          ) {
            changed = true;
            for (const e of entries) if (e.local === from.id) e.local = to.id;
          }
        }
        continue;
      }
      if (matches.size !== 1) continue;
      const b = [...matches][0]!;
      if (separated(a.local, b)) continue;
      // Check both directions. A broad quote may have generated multiple AI tasks.
      const other = entries.find((o) => o.local === b && same(a, o, saved))!;
      if (
        entries.some(
          (o) =>
            o.local !== a.local &&
            o.source === "OneSpace" &&
            same(o, other, saved),
        )
      )
        continue;
      const left = get(a.local)!,
        right = get(b)!;
      const keepRight = right.hidden || !right.review || right.version > 1;
      const [from, to] = keepRight ? [left, right] : [right, left];
      if (!combine(from, to)) continue;
      changed = true;
      for (const e of entries) if (e.local === from.id) e.local = to.id;
    }
    return changed;
  }

  function add(c: Candidate, due = "") {
    if (
      c.native &&
      db.prepare("SELECT 1 FROM oneSpaceLinks WHERE task=?").get(c.native)
    )
      return false;
    const parsed = hashtags(c.title);
    const id = insert(
      { ...parsed, steps: [], notes: "", due, status: "todo" },
      c.source,
      c.ref,
      c.at,
      c.review,
    );
    db.prepare("INSERT INTO origins VALUES(?,?,?,?,?,?,?,?)").run(
      id,
      c.source,
      c.ref,
      c.at,
      c.message ?? "",
      c.quote ?? (c.source === "OneSpace" ? "" : c.title),
      c.title,
      c.native ?? null,
    );
    if (c.native)
      db.prepare("INSERT INTO oneSpaceLinks(task,local) VALUES(?,?)").run(
        c.native,
        id,
      );
    return true;
  }

  const resolve = db.transaction((p: Pair, apart: boolean) => {
    const from = get(p.id),
      to = get(p.target);
    if (
      !from ||
      !to ||
      from.id === to.id ||
      from.hidden ||
      to.hidden ||
      !from.review ||
      to.status === "done" ||
      from.version !== p.version ||
      to.version !== p.targetVersion ||
      (p.step &&
        JSON.parse(to.steps).filter(
          (s: Card["steps"][number]) => s.title === p.step && !s.done,
        ).length !== 1)
    )
      throw Error("Карточки изменились. Обновите список.");
    if (apart)
      db.prepare("INSERT OR IGNORE INTO separateTasks VALUES(?,?)").run(
        ...[from.id, to.id].sort(),
      );
    else if (separated(from.id, to.id) || !combine(from, to, p.step))
      throw Error(
        "Есть разные сроки, теги или правки. Обе карточки сохранены.",
      );
  });

  async function suggestions(rows: Row[], dir: string) {
    const local = rows.filter((r) => r.status !== "done" && get(r.id));
    const candidates = local.filter((r) => r.review && r.version === 1);
    if (!candidates.length) return [];
    const targets = local.flatMap((r) => [
      { r, step: "", title: r.title },
      ...r.steps
        .filter((s) => !s.done)
        .map((s) => ({ r, title: s.title, step: s.title })),
    ]);
    const scores = installed(dir)
      ? await similarities(
          dir,
          candidates.map((r) => r.title),
          targets.map((t) => t.title),
        ).catch(() => [])
      : [];
    const result: Pair[] = [];
    for (const [i, r] of candidates.entries()) {
      let best: Pair | undefined,
        high = 0.8;
      for (const [j, t] of targets.entries()) {
        if (
          t.r.id === r.id ||
          (t.r.review && t.r.version === 1 && t.r.id > r.id)
        )
          continue;
        const sameQuote =
          !t.step &&
          r.origins?.some(
            (o) =>
              o.quote &&
              t.r.origins?.some(
                (other) =>
                  other.quote && normalize(o.quote) === normalize(other.quote),
              ),
          );
        const score =
          sameQuote || key(r.title) === key(t.title)
            ? 1
            : (scores[i]?.[j] ?? 0);
        if (score <= high || separated(r.id, t.r.id)) continue;
        high = score;
        best = {
          id: r.id,
          target: t.r.id,
          version: r.version,
          targetVersion: t.r.version,
          step: t.step,
        };
      }
      if (best) result.push(best);
    }
    return result;
  }
  return { add, reconcile, resolve, suggestions };
}
