import { createHash } from "node:crypto";
import { z } from "zod";
import type { Row } from "./server";
import {
  extractRecent,
  linked,
  type Change,
  type Evidence,
  type Signal,
} from "./changes.ts";
import { safeFragment, type Case, type Verdict } from "./verdict.ts";
import { key } from "./capture.ts";
import { similarities } from "./matcher.ts";

export const dubai = (at: number) => new Date(at + 4 * 3600000).toISOString();
export const morningDue = (at: number, last: string) =>
  +dubai(at).slice(11, 13) >= 8 && dubai(at).slice(0, 10) !== last;
const report = z.object({
  outcome: z.enum(["done", "partial", "blocked"]),
  evidence: z.string().min(8).max(300),
});
const obstacle =
  /жд[еуё]м? |ожида|нуж(?:но|ен|на)|требуется|просит|попросил|осталось|не удалось|блокир|blocked|waiting|pending|частично|ещ[её] не/iu;
const unsafeDone =
  /(?:^|\s)(?:не|нет|если|буду|надо|завтра|черновик|планируем|пример|почти|not|draft|will|almost)(?:$|[\s,.!])|[?？]/iu;
export function smartSignals(e: Evidence): Signal[] {
  if (!e.at || e.at < Date.now() - 72 * 3600000 || e.at > Date.now() + 60000)
    return [];
  if (
    e.source.startsWith("bb") &&
    !e.scope &&
    /taskboard|таск[ -]?трекер|трекер[а-я]* задач|task tracker/iu.test(
      e.context ?? "",
    )
  )
    return [];
  const raw = e.scope && e.text.match(/^TASKBOARD_RESULT (.+)$/m)?.[1];
  if (raw) {
    try {
      const result = report.parse(JSON.parse(raw));
      e = { ...e, text: result.evidence, outcome: result.outcome };
    } catch {
      return [];
    }
  }
  const found: Signal[] = [];
  for (const line of e.text.slice(0, 12000).split("\n")) {
    const text = line.trim().replace(/^[*• -]+/, "");
    if (
      text.length < 10 ||
      !safeFragment(text) ||
      /^(?:>|\x60)|таск.?трекер|taskboard|проверил качество предложений|на примере|автоотмет|автообновлен|пример сообщения|вкладк[аеу] «изменения»/iu.test(
        text,
      )
    )
      continue;
    const parts = extractRecent({ ...e, text }, 3);
    // Keep qualifications and blockers from the same line with the asserted result.
    if (
      !parts.length &&
      !e.outcome &&
      !obstacle.test(text) &&
      !/выслан|передан|одобрил|одобрен|готов[аоы]? |развернул|отослал|принял|разослал|выслала|доставлен|выложил|finished|shipped|approved/iu.test(
        text,
      )
    )
      continue;
    const base = parts[0];
    if (!base && !e.outcome && /[?？]/.test(text)) continue;
    const hash = createHash("sha256")
      .update(JSON.stringify([e.source, e.ref, e.at, key(text)]))
      .digest("hex");
    found.push({
      ...e,
      text,
      kind: base?.kind ?? "result",
      value: base?.value ?? text,
      hash,
    });
  }
  return found;
}
type Target = { r: Row; index: number; bound: boolean; unique: boolean };
export function evaluate(
  s: Signal,
  t: Target,
  v: Verdict,
  liveSince: number,
): Change | null {
  const { r, index, bound, unique } = t;
  const st = index ? r.steps[index - 1] : undefined;
  const title = st?.title ?? r.title;
  if (
    !s.text.includes(v.proof) ||
    !safeFragment(v.reason) ||
    s.at <= r.at ||
    s.at <= r.changedAt ||
    st?.done ||
    r.review ||
    r.status === "done" ||
    (s.scope && s.scope !== title && s.scope !== r.title)
  )
    return null;
  const assigned = r.team?.members.find((m) => m.id === st?.assignee);
  const fromMember = !!(
    assigned &&
    !s.mine &&
    s.direct &&
    s.sender &&
    key(assigned.name) === key(s.sender) &&
    key(s.sender).includes(" ") &&
    linked(r, s)
  );
  const astra =
    s.source === "bb · Astra" && s.outcome === "done" && s.scope === title;
  const trusted =
    astra ||
    (s.mine && s.source !== "bb · запрос" && s.source !== "bb · Astra") ||
    fromMember;
  const fresh = s.at > Math.max(liveSince, r.changedAt);
  const clear = v.clear && bound && unique && fresh;
  let kind: Change["kind"],
    value = title,
    before = "",
    automatic = false;
  if (v.action === "done") {
    if (
      !v.clear ||
      s.source === "bb · запрос" ||
      (s.outcome && s.outcome !== "done") ||
      unsafeDone.test(s.text) ||
      obstacle.test(s.text)
    )
      return null;
    if (!index && r.steps.some((x) => !x.done)) return null;
    kind = index ? "step" : "finish";
    if (!index) before = r.status;
    automatic =
      clear &&
      trusted &&
      (!assigned || fromMember || assigned.id === r.team?.me) &&
      (index > 0 ||
        (r.sharing === "off" &&
          r.steps.length === 0 &&
          (astra || linked(r, s))));
  } else if (v.action === "blocked" || v.action === "partial") {
    if (!v.clear || !bound || s.at <= r.changedAt) return null;
    kind = "progress";
    value = (v.action === "blocked" ? "Препятствие · " : "Прогресс · ") + title;
    automatic = true;
  } else if (v.action === "due") {
    if (s.kind !== "due" || r.due === s.value || !bound) return null;
    kind = "due";
    before = r.due;
    value = s.value;
    automatic =
      clear && trusted && !index && !before && !unsafeDone.test(s.text);
  } else if (v.action === "add") {
    if (
      !bound ||
      s.kind !== "add" ||
      r.steps.some((x) => key(x.title) === key(s.value))
    )
      return null;
    kind = "add";
    value = s.value;
  } else {
    if (!bound || s.at <= r.changedAt || !v.clear) return null;
    kind = "status";
    value = v.action === "waiting" ? "wait" : "doing";
    before = r.status;
    if (before === value) return null;
    automatic =
      clear &&
      trusted &&
      !index &&
      r.sharing === "off" &&
      !unsafeDone.test(s.text);
  }
  if (
    kind !== "progress" &&
    r.sharing !== "off" &&
    !(
      kind === "step" &&
      r.sharing === "joined" &&
      r.team &&
      (fromMember || astra || s.mine)
    )
  )
    automatic = false;
  return {
    id: s.hash,
    task: r.id,
    title: r.title,
    kind,
    value,
    before,
    source: s.source,
    ref: s.ref,
    quote: s.text,
    reason: v.reason,
    at: s.at,
    state: automatic ? "automatic" : "pending",
    acted: Date.now(),
  };
}

export async function review(
  dir: string,
  signals: Signal[],
  rows: Row[],
  since: number,
  judge: (cases: Case[]) => Promise<Verdict[]>,
) {
  const candidates = rows
    .filter(
      (r) =>
        !r.review &&
        r.status !== "done" &&
        !["guest", "offline"].includes(r.sharing),
    )
    .flatMap((r) =>
      [r.title, ...r.steps.map((s) => s.title)]
        .map((title, index) => ({
          r,
          index,
          title,
          label: index ? r.title + " → " + title : title,
        }))
        .filter(
          (t) =>
            (!t.index || !r.steps[t.index - 1]!.done) && safeFragment(t.label),
        ),
    );
  if (!signals.length || !candidates.length) return [];
  const scores = await similarities(
    dir,
    signals.map((s) => s.text),
    candidates.map((t) => t.title),
  );
  const jobs = signals.flatMap((s, i) => {
    const text = " " + key(s.text + " " + (s.context ?? "")) + " ";
    const ranked = candidates
      .flatMap(({ r, title, label, index }, j) => {
        if (
          s.at <= r.at ||
          s.at <= r.changedAt ||
          (s.scope &&
            (!r.runs.some((run) => run.thread === s.ref) ||
              (s.scope !== r.title && s.scope !== title)))
        )
          return [];
        const bound =
          linked(r, s) ||
          r.tags.some(
            (tag) =>
              key(tag).length >= 3 &&
              !["личное", "выходные"].includes(key(tag)) &&
              text.includes(" " + key(tag) + " "),
          );
        const score = scores[i]![j]!;
        if (
          !s.scope &&
          score < (bound ? (s.kind === "result" ? 0.34 : 0.17) : 0.66) &&
          !(bound && !index && s.kind !== "result")
        )
          return [];
        return [
          {
            r,
            index,
            bound,
            label,
            score: score + (bound ? 0.2 : 0) + (s.scope === title ? 1 : 0),
          },
        ];
      })
      .sort((a, b) => b.score - a.score);
    if (!ranked.length) return [];
    const targets = ranked.slice(0, 3).map((t, j) => ({
      ...t,
      unique: j === 0 && (!ranked[1] || t.score - ranked[1].score > 0.07),
    }));
    return [
      {
        s,
        targets,
        input: {
          source: s.source,
          quote: s.text,
          targets: targets.map((t) => t.label),
        },
      },
    ];
  });
  const changes: Change[] = [];
  for (let start = 0; start < jobs.length; start += 12) {
    const batch = jobs.slice(start, start + 12);
    const results = await judge(batch.map((j) => j.input));
    for (const v of results) {
      const job = batch[v.i],
        target = job?.targets[v.target];
      if (!job || !target || results.filter((o) => o.i === v.i).length !== 1)
        continue;
      const change = evaluate(job.s, target, v, since);
      if (change) changes.push(change);
    }
  }
  return changes;
}

// Older builds saved just the first sentence. Keep the latest decision for that event.
export function eventKey(c: Change) {
  return JSON.stringify([c.ref, c.at, c.task, c.kind, key(c.value)]);
}
export function distinctHistory(ordered: Change[]) {
  const used = new Set<string>();
  return ordered.filter((c) => {
    const id = eventKey(c);
    if (used.has(id)) return false;
    used.add(id);
    return true;
  });
}
