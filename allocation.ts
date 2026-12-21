import { offBoard } from "./workflow";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Row } from "./server";

export const allocationTables = [
  "CREATE TABLE stepPlans(task TEXT,version INTEGER,step INTEGER,route TEXT,reason TEXT,PRIMARY KEY(task,step))",
  "CREATE TABLE effort(result TEXT PRIMARY KEY,day TEXT,baseline INTEGER,brief INTEGER,review INTEGER,rework INTEGER)",
];
const ref = z.object({task:z.uuid(),version:z.int().positive(),step:z.int().min(-1).max(99)});
const route = z.enum(["agent","approve","team","later"]);
export const item = ref.extend({route,reason:z.string().trim().min(1).max(240)});
export type Item = z.infer<typeof item>;
const minutes = z.int().min(0).max(10080);
export const measurement = ref.extend({baseline:minutes.positive(),brief:minutes,review:minutes,rework:minutes});
export const weekSchema = z.object({pairs:z.int(),net:z.int().nullable()});

function propose(r: Row, index: number): Pick<Item,"route"|"reason"> {
  const s = r.steps[index];
  const text = s?.title ?? r.title;
  const tag = text.match(/^\d+(?:\.\d+)* · ([^·]+) · /)?.[1];
  if (s?.assignee) return r.team?.me === s.assignee
    ? {route:"approve",reason:"Пункт закреплён за тобой. Подготовить материалы к решению."}
    : {route:"team",reason:"Уже назначен участник. Сверить результат перед повторным поручением."};
  if (tag && !/^(Codex|Claude|Astra)$/i.test(tag))
    return {route:"team",reason:"Исполнитель указан в тексте. Проверить договорённость."};
  if (/^(отложено|позже|неактуально|отменено|later)(?:\s|:|$)/i.test(text))
    return {route:"later",reason:"Проверить, можно ли снять пункт с повестки."};
  if (/соглас|утверд|запуст|включ|доступ|оплат|подпис|настро|отправ|подключ|удал|публи|выбрать|звон|приглас|купить|провести|ответить|связаться|перенос|импорт/i.test(text))
    return {route:"approve",reason:"Собрать основания и подготовить вариант. Дождаться решения до действия."};
  if (/^(?:\d+(?:\.\d+)* · (?:Codex|Claude|Astra) · )?(проверить|сверить|составить|подготовить|сравнить|изучить|разобрать|проанализировать|собрать|протестировать)\s/i.test(text))
    return {route:"agent",reason:"Выполнить доступную часть локально и показать проверяемый результат."};
  return {route:"approve",reason:"Уточнить результат и пределы поручения до исполнения."};
}

export function planner(db: ReturnType<BbPluginApi["storage"]["database"]>) {
  function forRows(rows:Row[], pending:Set<string>) {
    const saved = new Map((db.prepare("SELECT * FROM stepPlans").all() as Item[])
      .map(v=>[v.task+"/"+v.step,v]));
    const result: Item[] = [];
    for (const r of rows) {
      if (r.review || offBoard(r) || r.sharing==="offline" || pending.has(r.id) ||
          !["todo","doing"].includes(r.status)) continue;
      const indices = r.steps.length ? r.steps.flatMap((s,i)=>s.done?[]:[i]) : [-1];
      for (const step of indices) {
        const prior = saved.get(r.id+"/"+step);
        result.push(prior?.version===r.version ? prior :
          {task:r.id,version:r.version,step,...propose(r,step)});
      }
    }
    return result;
  }
  function save(items: Item[], current: Item[]) {
    const open = new Set(current.map(i=>[i.task,i.version,i.step].join("/")));
    const write = db.prepare("INSERT OR REPLACE INTO stepPlans VALUES(?,?,?,?,?)");
    db.transaction(()=>{
      for (const i of items) {
        if (!open.delete([i.task,i.version,i.step].join("/"))) throw Error("Пункт изменён или недоступен. Обнови доску.");
        write.run(i.task,i.version,i.step,i.route,i.reason);
      }
    })();
  }
  function measure(m:z.infer<typeof measurement>, rows:Row[]) {
    const r=rows.find(r=>r.id===m.task && r.version===m.version);
    if (!r || r.review || offBoard(r) || r.sharing==="offline" ||
        !(m.step===-1 ? !r.steps.length && r.status==="done" : r.steps[m.step]?.done))
      throw Error("Выбери завершённый пункт текущей версии.");
    const key=createHash("sha256").update(JSON.stringify([r.id,r.steps[m.step]?.title??null])).digest("hex");
    const added=db.prepare("INSERT OR IGNORE INTO effort VALUES(?,date('now','+4 hours'),?,?,?,?)")
      .run(key,m.baseline,m.brief,m.review,m.rework);
    if(!added.changes) throw Error("Этот результат уже учтён.");
  }
  function week(){
    return weekSchema.parse(db.prepare(`SELECT count(*) AS pairs,sum(baseline-brief-review-rework) AS net
      FROM effort WHERE day BETWEEN date('now','+4 hours','-6 days') AND date('now','+4 hours')`).get());
  }
  return {forRows,save,measure,week};
}
