import { useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { Row, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Props = {
  current: Row;
  displayName: string;
  busy: boolean;
  dirty: boolean;
  run: (op: () => Promise<unknown>, close?: boolean) => Promise<void>;
};
export function Members({ current, displayName, busy, dirty, run }: Props) {
  const rpc = useRpc<typeof rpcContract>();
  const [editedName, rename] = useState<string>();
  const name = editedName ?? displayName;
  const [link, setLink] = useState<{ url: string; pending: string }>();
  const [copied, copy] = useState(false);
  const [confirm, ask] = useState("");
  const { team, id, version } = current;
  const owner = !team || team.members.some((m) => m.id === team.me && m.owner);
  const latest = team?.pending.find((p) => p.id === link?.pending);
  const url = link?.url;
  const remove = (label: string, target?: string) => {
    const choice = target || "all";
    return (
      <button
        type="button"
        disabled={busy}
        className="shrink-0 rounded px-1 py-1 text-xs hover:bg-muted hover:text-foreground"
        onClick={() => {
          if (confirm !== choice) {
            ask(choice);
            return;
          }
          ask("");
          run(() => rpc.call("unshare", { id, target }), !target);
        }}
      >
        {confirm === choice ? "Подтвердить" : label}
      </button>
    );
  };
  return (
    <section className="space-y-2 border-t border-border pt-3 text-xs text-muted-foreground">
      <h3 className="text-sm font-medium text-foreground">
        Участники {team && "· " + team.members.length}
      </h3>
      {team?.members.map((m, i) => (
        <div key={m.id} className="flex items-center gap-2">
          <span
            className={
              "grid size-7 shrink-0 place-items-center rounded-full font-medium " +
              (i % 2
                ? "bg-violet-500/10 text-violet-600"
                : "bg-emerald-500/10 text-emerald-600")
            }
          >
            {m.name
              .split(/\s+/)
              .slice(0, 2)
              .map((v) => Array.from(v)[0])
              .join("")
              .toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <div className="break-words font-medium text-foreground">
              {m.name}
              {m.id === team.me ? " · ты" : ""}
            </div>
            {m.owner ? "Владелец" : "Редактор"}
          </div>
          {owner && !m.owner && remove("Отозвать", m.id)}
        </div>
      ))}
      {current.sharing === "offline" && (
        <p>Не удалось обновить доступ. Повторим автоматически.</p>
      )}
      {owner && (
        <>
          {!team && (
            <>
              <p>
                В облако попадут все поля этой задачи, включая описание и
                ожидания. Чаты и остальные задачи останутся приватными.
              </p>
              {displayName && editedName === undefined ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-foreground">
                    {displayName} · ты
                  </span>
                  <button
                    type="button"
                    className="hover:text-foreground"
                    aria-label="Изменить имя для коллег"
                    onClick={() => rename(displayName)}
                  >
                    Изменить
                  </button>
                </div>
              ) : (
                <Input
                  className="h-8"
                  value={name}
                  onChange={(e) => rename(e.target.value)}
                  maxLength={48}
                  placeholder="Твоё имя для коллег"
                  aria-label="Твоё имя для коллег"
                />
              )}
            </>
          )}
          {team?.pending.map((p, i) => (
            <div className="flex items-center justify-between gap-1" key={p.id}>
              <span>
                Ссылка {i + 1} ·{" "}
                {new Date(p.at).toLocaleTimeString("ru-RU", {
                  hour: "2-digit",
                  minute: "2-digit",
                })}{" "}
                · ждёт входа
              </span>
              {remove("Отменить", p.id)}
            </div>
          ))}
          {latest && url && (
            <>
              <Input
                readOnly
                value={url}
                aria-label="Ссылка для приглашения"
                onFocus={(e) => e.target.select()}
              />
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  run(async () => {
                    await navigator.clipboard.writeText(url);
                    copy(true);
                  })
                }
              >
                {copied ? "Скопировано" : "Скопировать ссылку"}
              </Button>
            </>
          )}
          <p>
            {dirty
              ? "Сохрани изменения перед приглашением."
              : "Одна ссылка на человека. Кто примет её первым, сможет редактировать задачу до отзыва доступа."}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={dirty || busy || (!team && !name.trim())}
            onClick={() =>
              run(async () => {
                setLink(
                  await rpc.call("shareLink", {
                    id,
                    name: team?.members[0].name ?? name,
                    version,
                  }),
                );
                copy(false);
              })
            }
          >
            {team ? "Пригласить ещё" : "Создать ссылку"}
          </Button>
        </>
      )}
      {team && (
        <>
          <details className="pt-1">
            <summary className="cursor-pointer font-medium text-foreground">
              История изменений
            </summary>
            <div className="mt-2 max-h-56 space-y-2 overflow-y-auto">
              {team.history.map((h, i) => (
                <div key={i} className="break-words">
                  <b className="text-foreground">{h.author}</b> ·{" "}
                  {new Date(h.at).toLocaleString("ru-RU", {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                  <p>{h.message}</p>
                </div>
              ))}
            </div>
          </details>
          {confirm === "all" && (
            <p>
              {owner
                ? "В облаке удалятся карточка, назначения и история. Твоя задача останется на доске."
                : "Для повторного входа понадобится новая ссылка."}
            </p>
          )}
          <div>
            {remove(owner ? "Закрыть общий доступ" : "Выйти из задачи")}
            {confirm && (
              <button className="ml-2" type="button" onClick={() => ask("")}>
                Отмена
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
