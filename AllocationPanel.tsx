import { offBoard } from "./workflow";
import { useState } from "react";
import type { Row } from "./server";
import type { Item } from "./allocation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const routes = {agent:"Агент",approve:"На решение",team:"Команда",later:"Отложить"};
const keys = Object.keys(routes) as Item["route"][];
const help = {
  agent:"Агент самостоятельно готовит результат и проверяет его.",
  approve:"Агент готовит основания и варианты. Решение остаётся за тобой.",
  team:"Сначала проверь текущее назначение. Смена категории никого не уведомляет.",
  later:"Рекомендация для отдельного пункта. Перенести всю задачу в Later можно из карточки.",
};
type Time = {task:string;version:number;step:number;baseline:number;brief:number;review:number;rework:number};
type Props = {
  rows:Row[]; items:Item[]; busy:boolean; week:{pairs:number;net:number|null};
  edit:(r:Row)=>void; assign:(item:Item)=>void; prepare:(r:Row,i:Item)=>void;
  measure:(m:Time)=>Promise<boolean>; visit:(thread:string)=>void;
};

export function AllocationPanel({rows,items,busy,week,edit,assign,prepare,measure,visit}:Props) {
  const [filter,select]=useState<Item["route"]|"all">("all");
  const [saved,confirm]=useState(false);
  const finished=rows.filter(r=>!r.review && !offBoard(r) && r.sharing!=="offline")
    .flatMap(r=>r.steps.length ? r.steps.flatMap((s,i)=>s.done?[{r,i}]:[]) : r.status==="done"?[{r,i:-1}]:[]);
  const groups=rows.map(r=>({r,list:items.filter(i=>i.task===r.id && (filter==="all" || i.route===filter))}))
    .filter(g=>g.list.length).sort((a,b)=>(a.r.due||"9999").localeCompare(b.r.due||"9999"));
  return <div className="mx-auto max-w-4xl space-y-4 py-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-lg font-semibold">Разбор работы</h1>
      <span className="text-sm text-muted-foreground">{week.net==null?"За 7 дней пока нет замеров":
        (week.net<0?"Дополнительно потрачено ":"Сэкономлено ")+Math.abs(week.net)+" мин за 7 дней · замеров "+week.pairs}</span>
    </div>
    <div className="flex flex-wrap gap-1.5">
      {(["all",...keys] as const).map(k=><Button key={k} size="sm" variant={filter===k?"default":"outline"}
        aria-pressed={filter===k} onClick={()=>select(k)}>
        {k==="all"?"Все":routes[k]} · {k==="all"?items.length:items.filter(i=>i.route===k).length}
      </Button>)}
    </div>
    <p className="text-sm text-muted-foreground">{filter==="all"?"Личные рекомендации по открытым шагам и задачам без списка. Назначения и сроки не меняются.":help[filter]}</p>
    <details className="rounded-lg border border-border p-3 text-sm">
      <summary className="cursor-pointer font-medium">Учесть время по готовому результату</summary>
      <form className="mt-3 space-y-3" onChange={()=>confirm(false)} onSubmit={async e=>{
        e.preventDefault();
        const form=e.currentTarget, data=new FormData(form);
        const pair=finished.find(({r,i})=>r.id+"/"+r.version+"/"+i===data.get("result"));
        if(!pair)return;
        const {r,i}=pair;
        const n=(k:string)=>Number(data.get(k));
        if(await measure({task:r.id,version:r.version,step:i,baseline:n("baseline"),brief:n("brief"),review:n("review"),rework:n("rework")})){
          form.reset(); confirm(true);
        }
      }}>
        <p className="text-xs text-muted-foreground">Только измеренные минуты по принятой работе и сопоставимому ручному примеру. Из ручного времени вычтем три твоих затраты. Дата учёта — сегодня по Дубаю.</p>
        <select className="h-9 w-full truncate rounded border border-input bg-background px-2" aria-label="Готовый результат" required name="result" defaultValue="">
          <option value="">Выбери завершённый пункт</option>
          {finished.map(({r,i})=><option key={r.id+"/"+i} value={r.id+"/"+r.version+"/"+i}>{r.title}{i>=0?" · "+r.steps[i].title:""}</option>)}
        </select>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {Object.entries({baseline:"Вручную",brief:"Постановка",review:"Проверка",rework:"Исправления"}).map(([k,label])=>
            <label key={k}>{label}<Input className="mt-1" type="number" name={k} min={k==="baseline"?1:0} max={10080} required /></label>)}
        </div>
        <Button disabled={busy} size="sm" type="submit">Записать замер</Button>
        {saved && <span role="status" className="ml-2">Учтено</span>}
      </form>
    </details>
    {!groups.length && <p className="text-sm text-muted-foreground">В этой группе пока нет пунктов.</p>}
    {groups.map(({r,list})=><section key={r.id} className="rounded-lg border border-border bg-card px-3">
      <button className="flex w-full items-center justify-between gap-3 py-3 text-left text-sm font-semibold hover:underline" onClick={()=>edit(r)}>
        <span className="min-w-0 [overflow-wrap:anywhere]">{r.title}</span><span className="text-muted-foreground">{list.length} ↗</span>
      </button>
      {list.map(i=>{
        const s=r.steps[i.step], member=r.team?.members.find(m=>m.id===s?.assignee);
        const prior=r.runs.find(run=>run.scope===(s?.title??r.title));
        return <div key={i.step} className="flex flex-wrap items-center gap-2 border-t border-border py-3 text-sm">
          <div className="min-w-0 flex-1 basis-80 [overflow-wrap:anywhere]">
            {s && <div>{s.title}</div>}
            {member && <span className="text-xs font-medium">Назначено · {member.name}</span>}
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{i.reason}</p>
          </div>
          <select className="h-8 rounded-md border border-input bg-background px-2 text-xs" aria-label="Кто делает"
            value={i.route} disabled={busy} onChange={e=>{
              const route=e.target.value as Item["route"];
              assign({...i,route,reason:help[route]});
            }}>{keys.map(k=><option key={k} value={k}>{routes[k]}</option>)}</select>
          {prior ? <Button size="sm" variant="outline" onClick={()=>visit(prior.thread)}>Сессия ↗</Button> :
            (i.route==="agent" || i.route==="approve") && (r.sharing!=="guest" || r.team) &&
              <Button size="sm" variant="outline" disabled={busy} onClick={()=>prepare(r,i)}>
                {i.route==="agent"?"Поручить":"Подготовить"}
              </Button>}
        </div>;
      })}
    </section>)}
  </div>;
}
