import { allocationTables, planner, item, measurement, weekSchema } from "./allocation";
import { review, smartSignals, dubai, morningDue, distinctHistory, eventKey } from "./review";
import { classify, safeFragment } from "./verdict";
import { team, teamwork, nickname } from "./team";
import { model, rules, sourceHint, resultRule } from "./astra";
import { join } from "node:path";
import {
  analyze,
  extract,
  patch,
  changeSchema,
  type Evidence,
  type Change,
} from "./changes";
import { installed } from "./matcher";
import { randomUUID } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { capture, key, type Candidate } from "./capture";
import { duplicates, migrations, origin, pair } from "./duplicates";
import { offBoard, localDay, weekly, limit, archived } from "./workflow";
import { card, fields, exchange, hostCard, type Card } from "./share";

const watch = z
  .string()
  .regex(/^(?:cv_[a-zA-Z0-9_-]+)?$/)
  .max(100);
const runLink = z.object({
  thread: z.string(),
  scope: z.string(),
  at: z.number(),
});
// Private board preference. Null = active, empty string = Later without a review date.
const laterDate = z.union([z.literal(""), z.iso.date()]).nullable();
const row = card.extend({
  later: laterDate.default(null),
  manualArchive: z.boolean().default(false),
  restoredAt: z.number().default(0),
  team: team.optional(),
  runs: z.array(runLink).default([]),
  who: z.string().default(""),
  what: z.string().default(""),
  remind: z.string().default(""),
  watch: watch.default(""),
  replyAt: z.number().default(0),
  waitSince: z.number().default(0),
  focus: z.string().default(""),
  changedAt: z.number().default(0),
  doneAt: z.number().default(0),
  id: z.string(),
  source: z.string(),
  ref: z.string(),
  at: z.number(),
  review: z.boolean(),
  origins: z.array(origin).optional(),
  sharing: z.enum(["off", "pending", "joined", "guest", "offline"]),
});
export type Row = z.infer<typeof row>;
const id = z.string().uuid();
const state = z.object({
  canHost: z.boolean(),
  displayName: z.string(),
  changes: z.array(changeSchema),
  analysisWarning: z.string(),
  analyzed: z.number(),
  smart: z.boolean(),
  morningAt: z.number(),
  rows: z.array(row),
  allocation: z.array(item),
  week: weekSchema,
  last: z.number(),
  warning: z.string(),
  connected: z.boolean(),
});
export const rpcContract = defineRpcContract({
  astraReady: {
    input: z.object({ projectId: z.string().min(1) }),
    output: z.boolean(),
  },
  projects: {
    input: z.null(),
    output: z.array(z.object({ id: z.string(), name: z.string() })),
  },
  delegate: {
    input: z.object({
      id,
      version: z.number().int(),
      step: z.number().int().min(-1).max(99),
      brief: z.string().trim().min(1).max(40000),
      source: z.boolean(),
      projectId: z.string().min(1),
      previous: z.string(),
    }),
    output: z.string(),
  },
  similar: { input: z.null(), output: z.array(pair) },
  resolvePair: { input: pair.extend({ apart: z.boolean() }), output: z.boolean() },
  decide: {
    input: z.object({
      id: z.string().length(64),
      action: z.enum(["accept", "reject", "undo"]),
    }),
    output: z.boolean(),
  },
  planSteps: { input: z.object({ items:z.array(item).min(1).max(500) }), output:z.boolean() },
  measure: { input:measurement, output:z.boolean() },
  list: { input: z.null(), output: state },
  sync: { input: z.null(), output: state },
  add: {
    input: fields.extend({
      watch: watch.optional(),
      tags: fields.shape.tags.default([]),
      steps: fields.shape.steps.default([]),
    }),
    output: z.boolean(),
  },
  edit: {
    input: card.extend({ id, watch: watch.optional() }),
    output: z.boolean(),
  },
  reorder: {
    input: z.object({ id, target: id, after: z.boolean() }),
    output: z.boolean(),
  },
  archive: { input: z.object({ id, version: z.int().positive(), enabled: z.boolean() }), output: z.boolean() },
  later: { input: z.object({ id, version: z.int().positive(), from: laterDate, later: laterDate }), output: z.boolean() },
  focus: { input: z.object({ id, enabled: z.boolean() }), output: z.boolean() },
  dismissReply: {
    input: z.object({ id, replyAt: z.number().positive() }),
    output: z.boolean(),
  },
  hide: { input: z.object({ id, version: z.number() }), output: z.boolean() },
  shareLink: {
    input: z.object({ id, name: nickname, version: z.number().int() }),
    output: z.object({ url: z.string(), pending: id }),
  },
  acceptLink: {
    input: z.object({ url: z.string().max(300), name: nickname.optional() }),
    output: z.boolean(),
  },
  unshare: {
    input: z.object({ id, target: id.optional() }),
    output: z.boolean(),
  },
  invite: { input: z.object({ id }), output: z.string() },
  revoke: { input: z.object({ id }), output: z.boolean() },
  join: { input: z.object({ code: z.string().max(200) }), output: z.boolean() },
});
export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    smart: {
      type: "boolean",
      label: "Анализ через bb · передавать Astra короткие фрагменты и связанные пункты",
      default: false,
    },
  });
  const smart = (await settings.get()).smart;
  let morningAt = (await bb.storage.kv.get<number>("morningAt")) ?? 0;
  const saved = "";
  const db = bb.storage.database();
  bb.storage.migrate(db, [
    `CREATE TABLE tasks(id TEXT PRIMARY KEY,title TEXT,notes TEXT,due TEXT,status TEXT,version INTEGER,source TEXT,ref TEXT,at INTEGER,review INTEGER,hidden INTEGER DEFAULT 0,fingerprint TEXT)`,
    "CREATE TABLE seen(sourceKey TEXT PRIMARY KEY)",
    "ALTER TABLE tasks ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE tasks ADD COLUMN steps TEXT NOT NULL DEFAULT '[]'",
    ...["who", "what", "remind", "watch"].map(
      (k) => "ALTER TABLE tasks ADD COLUMN " + k + " TEXT NOT NULL DEFAULT ''",
    ),
    ...["changedAt", "doneAt", "waitSince", "replyAt"].map(
      (k) =>
        "ALTER TABLE tasks ADD COLUMN " + k + " INTEGER NOT NULL DEFAULT 0",
    ),
    "UPDATE tasks SET changedAt=unixepoch()*1000, doneAt=CASE WHEN status='done' THEN unixepoch()*1000 ELSE 0 END, waitSince=CASE WHEN status='wait' THEN unixepoch()*1000 ELSE 0 END",
    "CREATE TABLE boardPrefs(id TEXT PRIMARY KEY, position INTEGER, focus TEXT DEFAULT '')",
    "CREATE TABLE changeLog(id TEXT PRIMARY KEY,task TEXT,details TEXT,acted INTEGER)",
    "CREATE INDEX changeTask ON changeLog(task)",
    "CREATE TABLE astraRuns(thread TEXT PRIMARY KEY,task TEXT NOT NULL,scope TEXT NOT NULL,at INTEGER NOT NULL)",
    "CREATE TABLE teamLinks(local TEXT PRIMARY KEY, remote TEXT UNIQUE, key TEXT, owner INTEGER, data TEXT)",
    "CREATE TABLE oneSpaceLinks(task TEXT PRIMARY KEY, local TEXT NOT NULL, step TEXT)",
    ...migrations,
    "ALTER TABLE boardPrefs ADD COLUMN later TEXT DEFAULT NULL",
    ...allocationTables,
    "ALTER TABLE boardPrefs ADD COLUMN manualArchive INTEGER DEFAULT 0",
    "ALTER TABLE boardPrefs ADD COLUMN restoredAt INTEGER DEFAULT 0",
  ]);
  const planning = planner(db);
  const cloud = teamwork(bb, db, read, edit);
  let displayName = nickname.safeParse(await bb.storage.kv.get("displayName")).data ?? "";
  async function rememberName(name: string) {
    if (name === displayName) return;
    await bb.storage.kv.set("displayName", name);
    displayName = name;
  }
  if (!displayName) {
    const links = [...cloud.links.values()];
    const existing = (links.find((link) => link.owner) ?? links[0])?.data;
    const me = existing?.members.find((member) => member.id === existing.me);
    if (me) await rememberName(me.name);
  }
  const dir = join(bb.storage.experimental_directory(), "matcher");
  const liveSince =
    (await bb.storage.kv.get<number>("liveSince")) ?? Date.now();
  await bb.storage.kv.set("liveSince", liveSince);
  const smartSince = (await bb.storage.kv.get<number>("smartSince")) ?? Date.now();
  if (smart) await bb.storage.kv.set("smartSince",smartSince);
  let analyzed = (await bb.storage.kv.get<number>("analyzed")) ?? 0;
  let analysisWarning = installed(dir)
    ? ""
    : "Локальная модель не установлена. Авторазбор выключен.";
  const signal = () => bb.realtime.publish("changed", true);
  const hosts = new Map<string, Awaited<ReturnType<typeof hostCard>>>();
  const guests = new Map<
    string,
    { code: string; value: Card; offline: boolean }
  >();
  let disposed = false;
  bb.onDispose(() => {
    disposed = true;
    for (const h of hosts.values()) h.stop();
    guests.clear();
  });
  const add = db.prepare(
    "INSERT INTO tasks(id,title,notes,due,status,version,source,ref,at,review,fingerprint,tags,steps,who,what,remind,watch,changedAt,doneAt,waitSince) VALUES(?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  function insert(
    v: z.infer<typeof fields> & { watch?: string },
    source = "Вручную",
    ref = "",
    at = Date.now(),
    review = false,
  ) {
    const now = Date.now();
    const id = randomUUID();
    add.run(
      id,
      v.title,
      v.notes,
      v.due,
      v.status,
      source,
      ref,
      at,
      Number(review),
      key(v.title),
      JSON.stringify(v.tags),
      JSON.stringify(v.steps),
      v.who ?? "",
      v.what ?? "",
      v.remind ?? "",
      v.watch ?? "",
      now,
      v.status === "done" ? now : 0,
      v.status === "wait" ? now : 0,
    );
    return id;
  }
  const dedup = duplicates(db, saved, insert, (id) =>
    hosts.has(id) || starting.has(id) || cloud.links.has(id) || cloud.busy.has(id),
  );
  const ingest = db.transaction(
    (items: Candidate[], routed = new Set<string>()) => {
      let changed = false;
      for (const c of items) {
        const fingerprint = key(c.title);
        const legacy = [c.source, c.ref, c.at, fingerprint].join("|");
        const mark = db.prepare("INSERT OR IGNORE INTO seen VALUES(?)");
        if (c.message) {
          const item = JSON.stringify([c.source, c.ref, c.message, c.quote || c.title]);
          if (!mark.run(item).changes) continue;
          if (db.prepare("SELECT 1 FROM seen WHERE sourceKey=?").get(legacy)) {
            db.prepare("UPDATE origins SET message=?,quote=? WHERE source=? AND ref=? AND at=? AND message='' AND title=?")
              .run(c.message, c.quote || c.title, c.source, c.ref, c.at, c.title);
            changed = true;
            continue;
          }
        } else if (!mark.run(legacy).changes) continue;
        if (routed.has(c.ref + "|" + c.at + "|" + fingerprint)) continue;
        if (dedup.add(c)) changed = true;
      }
      if (changed) dedup.reconcile();
      return changed;
    },
  );
  type Stored = Omit<Row, "tags" | "steps" | "review"> & {
    tags: string;
    steps: string;
    review: number;
  };
  function decode(r: Stored) {
    return {
      ...r,
      tags: JSON.parse(r.tags),
      steps: JSON.parse(r.steps),
      review: !!r.review,
    };
  }
  function read(id: string) {
    return card.parse(
      decode(
        db
          .prepare("SELECT * FROM tasks WHERE id=? AND hidden=0 AND review=0")
          .get(id) as Stored,
      ),
    );
  }
  function edit(id: string, v: Card & { watch?: string }) {
    const prev = db
      .prepare("SELECT * FROM tasks WHERE id=? AND version=? AND hidden=0")
      .get(id, v.version) as Stored | undefined;
    if (!prev) throw Error("Задача изменилась. Откройте её заново.");
    const now = Date.now();
    const who = v.who ?? prev.who,
      what = v.what ?? prev.what,
      remind = v.remind ?? prev.remind,
      link = v.watch ?? prev.watch;
    const steps = JSON.stringify(v.steps),
      tags = JSON.stringify(v.tags);
    const restart =
      prev.status !== v.status ||
      !!prev.review ||
      prev.who !== who ||
      prev.what !== what ||
      prev.watch !== link;
    if (
      !restart &&
      prev.title === v.title &&
      prev.notes === v.notes &&
      prev.due === v.due &&
      prev.remind === remind &&
      prev.steps === steps &&
      prev.tags === tags
    )
      return;
    db.prepare(
      `UPDATE tasks SET title=?, notes=?, due=?, status=?,tags=?,steps=?,version=version+1,review=0,
      who=?,what=?,remind=?,watch=?,changedAt=?,doneAt=?,waitSince=?,replyAt=? WHERE id=? AND version=? AND hidden=0`,
    ).run(
      v.title,
      v.notes,
      v.due,
      v.status,
      tags,
      steps,
      who,
      what,
      remind,
      link,
      now,
      v.status === "done" ? prev.doneAt || now : 0,
      v.status === "wait" ? (restart ? now : prev.waitSince) : 0,
      restart ? 0 : prev.replyAt,
      id,
      v.version,
    );
    if (prev.status !== v.status)
      db.prepare(
        "UPDATE boardPrefs SET position=NULL,focus=CASE WHEN ?='done' THEN '' ELSE focus END, later=CASE WHEN ?='done' THEN NULL ELSE later END WHERE id=?",
      ).run(v.status, v.status, id);
    refreshChanges(id);
    signal();
  }
  function history(task?: string): Change[] {
    const q = task
      ? db
          .prepare(
            "SELECT details FROM changeLog WHERE task=? ORDER BY acted DESC",
          )
          .all(task)
      : db.prepare("SELECT details FROM changeLog ORDER BY acted DESC").all();
    return distinctHistory((q as { details: string }[]).map((v) => JSON.parse(v.details)));
  }
  function record(c: Change) {
    db.prepare(
      "INSERT INTO changeLog VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET details=excluded.details,acted=excluded.acted",
    ).run(c.id, c.task, JSON.stringify(c), c.acted);
  }
  function refreshChanges(task: string) {
    const item = db
      .prepare("SELECT * FROM tasks WHERE id=? AND hidden=0")
      .get(task) as Stored | undefined;
    const r = item && row.parse({ ...decode(item), sharing: "off" });
    for (const c of history(task)) {
      if (c.state === "pending" && (!r || !patch(r, c)))
        record({ ...c, state: "obsolete", acted: Date.now() });
      if (
        ["automatic", "accepted"].includes(c.state) &&
        !c.locked &&
        (!r || !patch(r, c, true))
      )
        record({ ...c, locked: true });
    }
  }
  async function decide(id: string, action: "accept" | "reject" | "undo") {
    const item = db
      .prepare("SELECT details FROM changeLog WHERE id=?")
      .get(id) as { details: string } | undefined;
    if (!item) throw Error("Изменение не найдено");
    const c: Change = JSON.parse(item.details);
    const undo = action === "undo";
    if (
      c.locked ||
      (undo
        ? !["automatic", "accepted"].includes(c.state)
        : c.state !== "pending")
    )
      throw Error("Решение уже принято");
    if (action !== "reject" && c.kind !== "progress") {
      const r = list().rows.find((r) => r.id === c.task);
      const updated = r && patch(r, c, undo);
      if (!updated) throw Error("Поле уже изменилось. Проверь карточку.");
      if (cloud.links.has(c.task)) await cloud.save(c.task, updated);
      else if (cloud.busy.has(c.task)) throw Error("Дождись сохранения");
      else edit(c.task, updated);
    }
    record({
      ...c,
      state: undo ? "undone" : action === "reject" ? "rejected" : "accepted",
      acted: Date.now(),
    });
    refreshChanges(c.task);
  }
  // Recheck legacy proposals against their exact target, never an accepted decision.
  async function recheck() {
    const old=history().filter(c=>c.state==="pending" && !c.reason &&
      safeFragment(c.quote) && safeFragment(c.title+" → "+c.value)).slice(0,12);
    if(!old.length)return;
    const decisions=await classify(bb,old.map(c=>({source:c.source,quote:c.quote,targets:[c.title+" → "+c.value]})));
    if(disposed)return;
    const now=history();
    db.transaction(()=>{
      for(const [i,c] of old.entries()){
        if(!now.some(x=>x.id===c.id && x.state==="pending"))continue;
        const verdict=decisions.find(v=>v.i===i && v.target===0 && c.quote.includes(v.proof) && safeFragment(v.reason));
        const relevant=verdict && (verdict.action==="done" ? ["step","finish"].includes(c.kind) :
          verdict.action==="started"||verdict.action==="waiting" ? c.kind==="status": verdict.action===c.kind);
        const progress=verdict?.clear && (verdict.action==="blocked"||verdict.action==="partial");
        if(progress)record({...c,kind:"progress",value:(verdict.action==="blocked"?"Препятствие · ":"Прогресс · ")+c.value,
            reason:verdict.reason,state:"automatic",acted:Date.now()});
        else record({...c,reason:verdict?.reason??"Подтверждения в источнике недостаточно",state:relevant?"pending":"obsolete"});
      }
    })();
    signal();
  }
  async function processEvidence(evidence: Evidence[], onlyTask?: string) {
    const routed = new Set<string>();
    if (!installed(dir)) return routed;
    const prefix = smart ? "review:" : "ai:";
    const candidates = [
      ...new Map(evidence.flatMap(e => smart ? smartSignals(e) : extract(e)).map((e) => [e.hash, e])).values(),
    ].filter(
      (e) =>
        !db.prepare("SELECT 1 FROM seen WHERE sourceKey=?").get(prefix + e.hash),
    );
    if (!candidates.length) return routed;
    try {
      const rows = list().rows.filter((r) => !offBoard(r) && (!onlyTask || r.id === onlyTask));
      const matches: Change[] = [];
      if (smart) {
        matches.push(...await review(dir,candidates,rows,smartSince,cases=>classify(bb,cases)));
        matches.sort((a,b)=>b.at-a.at);
        for(const change of matches) {
          if(change.state!=="automatic" || change.kind==="progress")continue;
          if(matches.some(other=>other.task===change.task && other.at>=change.at && other.id!==change.id &&
            (other.kind==="progress" || (other.kind===change.kind && other.kind!=="step" && other.value!==change.value))))change.state="pending";
        }
      } else for (let i = 0; i < candidates.length; i += 64) {
        if (disposed) return routed;
        matches.push(
          ...(await analyze(dir, candidates.slice(i, i + 64), rows, liveSince)),
        );
      }
      if (disposed) return routed;
      const shared: {c:Change; version:number}[] = [];
      db.transaction(() => {
        const nowRows = list().rows;
        const known = history();
        for (const c of matches) {
          const r = nowRows.find((v) => v.id === c.task);
          if (!r || offBoard(r) || !patch(r, c) || known.some((v) => v.id === c.id || eventKey(v) === eventKey(c))) continue;
          routed.add(c.ref + "|" + c.at + "|" + key(c.quote));
          if (
            known.some(
              (v) =>
                v.task === c.task &&
                v.kind === c.kind &&
                key(v.value) === key(c.value) &&
                (v.state === "pending" ||
                  (v.quote === c.quote &&
                    v.ref === c.ref &&
                    (v.at === c.at ||
                      (c.source === "bb · результат" &&
                        Math.abs(v.at - c.at) < 86400000)))),
            )
          )
            continue;
          if (c.state === "automatic" && c.kind !== "progress") {
            const live = list().rows.find((v) => v.id === r.id)!;
            const updated = patch(live, c);
            if (!updated) continue;
            if (
              r.version !== rows.find((v) => v.id === r.id)?.version ||
              (live.sharing !== "off" && !(smart && live.team && live.sharing === "joined" && c.kind === "step")) ||
              cloud.busy.has(r.id)
            )
              c.state = "pending";
            else if(live.sharing === "joined") {
              c.state="pending";
              shared.push({c,version:live.version});
            } else edit(r.id, updated);
          }
          record(c);
          known.push(c);
        }
        if (matches.some(c => c.kind === "add")) dedup.reconcile();
        for (const e of candidates)
          db.prepare("INSERT OR IGNORE INTO seen VALUES(?)").run(
            prefix + e.hash,
          );
      })();
      for (const {c,version} of shared) {
        if(disposed)return routed;
        const r=list().rows.find(v=>v.id===c.task && !offBoard(v) && v.version===version && v.sharing==="joined");
        const next=r && patch(r,c);
        if(!next || !history(c.task).some(v=>v.id===c.id && v.state==="pending"))continue;
        try {
          await cloud.save(c.task,next);
          record({...c,state:"automatic",acted:Date.now()});
        } catch { /* Keep the proposal for manual review on a revision conflict. */ }
      }
      analyzed = Date.now();
      await bb.storage.kv.set("analyzed", analyzed);
      analysisWarning = "";
    } catch {
      analysisWarning =
        smart ? "Анализ через bb временно недоступен. Автоотметки приостановлены до повторной проверки." :
        "Не удалось сопоставить сообщения с задачами. Проверь локальную модель.";
    }
    return routed;
  }
  let last = (await bb.storage.kv.get<number>("last")) ?? 0;
  let warning = "";
  function list() {
    const origins = db.prepare("SELECT * FROM origins").all() as (z.infer<typeof origin> & { local: string })[];
    const prefs = new Map(
      (
        db.prepare("SELECT * FROM boardPrefs").all() as {
          id: string;
          focus: string;
          later: string | null;
          manualArchive: number;
          restoredAt: number;
          position: number | null;
        }[]
      ).map((p) => [p.id, p]),
    );
    const rows = (
      db
        .prepare(
          "SELECT * FROM tasks WHERE hidden=0 ORDER BY at DESC,rowid ASC",
        )
        .all() as Stored[]
    ).map((r) => {
      const h = hosts.get(r.id);
      return row.parse({
        ...decode(r),
        origins: origins.filter(o => o.local === r.id),
        sharing: h ? (h.joined() ? "joined" : "pending") : "off",
      });
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const [id, g] of guests)
      rows.unshift(
        row.parse({
          ...g.value,
          id,
          review: false,
          source: "Общая",
          ref: "",
          at: 0,
          sharing: g.offline ? "offline" : "guest",
        }),
      );
    for (const l of cloud.links.values()) {
      const owner = byId.get(l.local);
      const sharing = cloud.offline.has(l.local)
        ? "offline"
        : l.owner
          ? "joined"
          : "guest";
      if (owner) {
        owner.sharing = sharing;
        owner.team = team.parse(l.data);
      } else if (!l.owner && sharing === "guest" && l.data.members.some(m => !m.owner && m.id === l.data.me)) {
        rows.unshift(
          row.parse({
            ...l.data.card,
            team: l.data,
            id: l.local,
            source: "Общая",
            ref: "",
            at: 0,
            review: false,
            sharing,
          }),
        );
        byId.set(l.local, rows[0]!);
      }
    }
    for (const link of db
      .prepare("SELECT * FROM astraRuns ORDER BY at DESC,rowid DESC")
      .all() as (z.infer<typeof runLink> & { task: string })[]) {
      const { task, ...run } = link;
      byId.get(task)?.runs.push(run);
    }
    const deferred = new Set<string>();
    for (const r of rows) {
      const pref = prefs.get(r.id);
      r.focus = pref?.focus ?? "";
      r.manualArchive = !!pref?.manualArchive;
      r.restoredAt = pref?.restoredAt ?? 0;
      if (pref?.later != null && !r.review && r.status !== "done") {
        r.later = pref.later;
      }
      if (offBoard(r)) deferred.add(r.id);
    }
    const rank = (r: Row) =>
      prefs.get(r.id)?.position ?? Number.MAX_SAFE_INTEGER;
    rows.sort((a, b) => rank(a) - rank(b));
    const changes = history().filter(c => c.state !== "pending" || !deferred.has(c.task));
    return {
      rows,
      allocation: planning.forRows(rows,new Set(changes.filter(c=>c.state==="pending").map(c=>c.task))),
      week: planning.week(),
      canHost: cloud.canHost,
      displayName,
      last,
      warning: warning || boardWarning,
      connected: !!saved,
      changes,
      smart, morningAt,
      analysisWarning,
      analyzed,
    };
  }
  let boardWarning = "";
  let boardAt = 0;
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const run = db
      .prepare("SELECT task,scope FROM astraRuns WHERE thread=?")
      .get(thread.id) as { task: string; scope: string } | undefined;
    if (run) {
      // Never re-import the generated brief as a new task. A draft may still need sending.
      if (lastAssistantText)
        await processEvidence(
          [
            {
              text: lastAssistantText,
              source: "bb · Astra",
              scope: run.scope,
              ref: thread.id,
              at: Date.now(),
              mine: false,
            },
          ],
          run.task,
        );
      if (!disposed) signal();
      return;
    }
    if (thread.parentThreadId || thread.originPluginId) return;
    const prompts = await bb.sdk.threads.promptHistory({
      threadId: thread.id,
      limit: 3,
    });
    const items = prompts.flatMap((p) =>
      capture(
        p.input.map((b) => (b.type === "text" ? b.text : "")).join("\n"),
        "bb",
        thread.id,
        p.createdAt,
        undefined,
        p.id,
      ),
    );
    if (disposed) return;
    const evidence: Evidence[] = prompts.map((p) => ({
      text: p.input.map((b) => (b.type === "text" ? b.text : "")).join("\n"),
      source: "bb · запрос",
      ref: thread.id,
      at: p.createdAt,
      mine: true,
      context: thread.title ?? "",
    }));
    if (lastAssistantText)
      evidence.push({
        text: lastAssistantText,
        source: "bb · результат",
        ref: thread.id,
        at: Date.now(),
        mine: true,
        context: thread.title ?? "",
      });
    const routed = await processEvidence(evidence);
    if (!disposed) {
      ingest(items, routed);
      signal();
    }
  });
  const starting = new Set<string>();
  const launching = new Set<string>();
  async function projects() {
    return (await bb.sdk.projects.list())
      .filter((p) => p.kind === "standard")
      .map(({ id, name }) => ({ id, name }));
  }
  async function astraReady({ projectId }: { projectId: string }) {
    const options = await bb.sdk.providers.models({
      projectId,
      providerId: "codex",
    });
    return (
      !options.modelLoadError && options.models.some((m) => m.model === model)
    );
  }
  function movable(id: string, version: number) {
    const r = list().rows.find(r => r.id === id);
    if (!r || r.review || r.sharing === "offline" || cloud.busy.has(id) || r.version !== version)
      throw Error("Карточка изменилась или недоступна. Открой её заново.");
    return r;
  }
  bb.rpc.register(rpcContract, {
    projects,
    astraReady,
    planSteps: async ({items}) => {
      planning.save(items,list().allocation);
      signal();
      return true;
    },
    measure: async (m) => {
      planning.measure(m,list().rows);
      signal();
      return true;
    },
    delegate: async (v) => {
      if (launching.has(v.id))
        throw Error("Для этой задачи уже создаётся сессия");
      launching.add(v.id);
      try {
        const validate = () => {
          const r = list().rows.find((r) => r.id === v.id);
          if (
            !r ||
            r.review || offBoard(r) ||
            r.status === "done" ||
            r.sharing === "offline" ||
            (r.sharing === "guest" && (!r.team || v.source))
          )
            throw Error("Выбери активную задачу на своей доске");
          if (
            r.version !== v.version ||
            (v.step !== -1 && (!r.steps[v.step] || r.steps[v.step]!.done))
          )
            throw Error("Задача изменилась. Открой ТЗ заново.");
          if ((r.runs[0]?.thread ?? "") !== v.previous)
            throw Error("Сессия уже создана. Открой её из карточки.");
          return r;
        };
        const guest = validate().sharing === "guest";
        if (!(await projects()).some((p) => p.id === v.projectId))
          throw Error("Проект bb недоступен");
        if (!(await astraReady(v)))
          throw Error(
            "GPT-6.3-Astra недоступна в этом проекте. Сессия не создана.",
          );
        if (guest) await cloud.verifyGuest(v.id);
        const r = validate();
        const scope = v.step === -1 ? r.title : r.steps[v.step]!.title;
        const thread = await bb.sdk.threads.spawn({
          projectId: v.projectId,
          environment: { type: "project-default" },
          providerId: "codex",
          model,
          title: scope.replace(/\s+/g, " ").slice(0, 100),
          visibility: "visible",
          prompt: [v.brief, v.source ? sourceHint(r) : "", rules, smart ? resultRule : ""]
            .filter(Boolean)
            .join("\n\n"),
        });
        db.prepare(
          "INSERT INTO astraRuns(thread,task,scope,at) VALUES(?,?,?,?)",
        ).run(thread.id, r.id, scope, Date.now());
        signal();
        return thread.id;
      } finally {
        launching.delete(v.id);
      }
    },
    similar: async () => dedup.suggestions(list().rows, dir),
    resolvePair: async (v) => {
      dedup.resolve(v, v.apart);
      signal();
      return true;
    },
    decide: async ({ id, action }) => {
      await decide(id, action);
      signal();
      return true;
    },
    shareLink: async ({ id, name, version }) => {
      if (hosts.has(id) || starting.has(id) || !cloud.canHost)
        throw Error("Нет доступа к созданию ссылок");
      const first = !cloud.links.has(id);
      const link = await cloud.invite(id, name, version);
      if (first) await rememberName(name);
      signal();
      return link;
    },
    acceptLink: async ({ url, name }) => {
      const memberName = await cloud.join(url, name);
      await rememberName(memberName);
      signal();
      return true;
    },
    unshare: async ({ id, target }) => {
      await cloud.remove(id, target);
      signal();
      return true;
    },
    list: async () => {
      await cloud.refresh();
      await Promise.all(
        [...guests].map(async ([, g]) => {
          try {
            const old = g.value;
            const update = await exchange(g.code);
            if (old === g.value) g.value = update.value;
            g.offline = false;
          } catch {
            g.offline = true;
          }
        }),
      );
      return list();
    },
    sync: async () => {
      await cloud.refresh();
      return list();
    },
    add: async (v) => {
      insert(v);
      signal();
      return true;
    },
    edit: async (v) => {
      if (cloud.busy.has(v.id)) throw Error("Дождись сохранения");
      if (cloud.links.has(v.id)) {
        await cloud.save(v.id, v);
        signal();
        return true;
      }
      const g = guests.get(v.id);
      if (g) {
        const r = await exchange(g.code, card.parse(v));
        g.value = r.value;
        signal();
      } else edit(v.id, v);
      return true;
    },
    reorder: async ({ id, target, after }) => {
      const rows = list().rows.filter((r) => !r.review && !offBoard(r));
      const r = rows.find((r) => r.id === id);
      const group = rows.filter((v) => v.status === r?.status && v.id !== id);
      const index = group.findIndex((v) => v.id === target);
      if (!r || index < 0) throw Error("Обновите доску");
      group.splice(index + Number(after), 0, r);
      db.transaction(() => {
        const set = db.prepare(
          "INSERT INTO boardPrefs(id,position) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET position=excluded.position",
        );
        group.forEach((v, i) => set.run(v.id, i));
      })();
      signal();
      return true;
    },
    archive: async ({ id, version, enabled }) => {
      const r = movable(id, version);
      if (r.later != null || archived(r, Date.now()) === enabled)
        throw Error("Карточка перемещена. Обнови доску.");
      const restoredAt = !enabled && r.status === "done" ? Date.now() : 0;
      db.prepare(
        "INSERT INTO boardPrefs(id,manualArchive,restoredAt) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET manualArchive=excluded.manualArchive,restoredAt=excluded.restoredAt,focus=''",
      ).run(id, Number(enabled), restoredAt);
      signal();
      return true;
    },
    later: async ({ id, version, from, later }) => {
      const r = movable(id, version);
      if (r.manualArchive || r.status === "done" || r.later !== from)
        throw Error("Карточка изменилась или недоступна. Открой её заново.");
      db.prepare(
        "INSERT INTO boardPrefs(id,later) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET later=excluded.later,focus=''",
      ).run(id, later);
      signal();
      return true;
    },
    focus: async ({ id, enabled }) => {
      const rows = list().rows.filter((r) => !r.review && !offBoard(r) && r.status !== "done");
      const today = localDay();
      if (!rows.some((r) => r.id === id)) throw Error("Задача недоступна");
      if (
        enabled &&
        rows.filter((r) => r.focus === today && r.id !== id).length >= limit
      )
        throw Error("В фокусе уже три задачи. Сними звезду с одной из них.");
      db.prepare(
        "INSERT INTO boardPrefs(id,focus) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET focus=excluded.focus",
      ).run(id, enabled ? today : "");
      signal();
      return true;
    },
    dismissReply: async ({ id, replyAt }) => {
      db.prepare(
        "UPDATE tasks SET waitSince=?,replyAt=0 WHERE id=? AND replyAt=? AND status='wait'",
      ).run(replyAt, id, replyAt);
      signal();
      return true;
    },
    hide: async ({ id, version }) => {
      if (
        hosts.has(id) ||
        starting.has(id) ||
        cloud.links.has(id) ||
        cloud.busy.has(id)
      )
        throw Error("Сначала закройте доступ");
      if (
        !db
          .prepare(
            "UPDATE tasks SET hidden=1 WHERE id=? AND version=? AND hidden=0",
          )
          .run(id, version).changes
      )
        throw Error("Уже разобрано");
      refreshChanges(id);
      signal();
      return true;
    },
    invite: async ({ id }) => {
      if (cloud.links.has(id) || cloud.busy.has(id))
        throw Error("Уже есть общий доступ");
      read(id);
      const active = hosts.get(id);
      if (active) {
        if (active.joined()) throw Error("Участник уже подключён");
        return active.code;
      }
      if (starting.has(id)) throw Error("Приглашение создаётся");
      starting.add(id);
      try {
        const host = await hostCard(
          () => read(id),
          (v) => edit(id, v),
          signal,
          () => {
            hosts.delete(id);
            if (!disposed) signal();
          },
        );
        if (disposed) {
          host.stop();
          throw Error("Плагин остановлен");
        }
        hosts.set(id, host);
        signal();
        return host.code;
      } finally {
        starting.delete(id);
      }
    },
    revoke: async ({ id }) => {
      hosts.get(id)?.stop();
      guests.delete(id);
      signal();
      return true;
    },
    join: async ({ code }) => {
      const r = await exchange(code);
      guests.set(randomUUID(), { ...r, offline: false });
      signal();
      return true;
    },
  });
  bb.cli.register({
    name: "switchouse-tasks",
    summary: "Проверка импорта задач",
    commands: [
      {
        name: "status",
        usage: "bb switchouse-tasks status",
        summary: "Состояние доски",
      },
      { name:"recheck",usage:"bb switchouse-tasks recheck",summary:"Перепроверить прежние предложения без изменения статусов" },
      { name:"check-ai", usage:"bb switchouse-tasks check-ai", summary:"Тест модели на двух вымышленных сообщениях" },
      {
        name: "weekly",
        usage: "bb switchouse-tasks weekly",
        summary: "Задачи для еженедельного разбора",
      },
      {
        name: "sync",
        usage: "bb switchouse-tasks sync",
        summary: "Обновить общие карточки",
      },
    ],
    async run(args) {
      if(args[0]==="recheck" && smart)await recheck();
      if (args[0] === "check-ai") {
        try {
          const replies = await classify(bb, [
            {quote:"Я отправил макет лендинга заказчику",targets:["Отправить макет лендинга заказчику"]},
            {quote:"Проверили заявку. Для одобрения нужен второй администратор.",targets:["Получить одобрение заявки"]},
          ]);
          return {exitCode:0,stdout:JSON.stringify(replies.map(r=>[r.i,r.action,r.clear]))};
        } catch(e) {
          const msg = e instanceof Error ? e.message : "";
          return {exitCode:1,stdout:/^(HTTP \d+|route|empty|sensitive)$/.test(msg)?msg:"Модель не ответила в ожидаемом формате"};
        }
      }
      if (args[0] === "sync") { await cloud.refresh(); }
      const { rows, last, warning, connected, changes } = list();
      if (args[0] === "weekly")
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            date: localDay(),
            warning,
            tasks: weekly(rows, Date.now()),
          }),
        };
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          boardAt, smart, morningAt,
          pending: changes.filter((c) => c.state === "pending").length,
          automatic: history().filter((c) => c.state === "automatic").length,
          analysisWarning,
          analyzed,
          board: rows.filter((r) => !r.review && !offBoard(r) && !archived(r, Date.now()))
            .length,
          later: rows.filter((r) => r.later != null).length,
          review: rows.filter((r) => r.review).length,
          last,
          warning,
          connected,
        }),
      };
    },
  });
}
