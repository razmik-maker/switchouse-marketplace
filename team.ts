import { z } from "zod";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { card, type Card } from "./share";
const origin = "https://bb-taskboard-rz-75bd.vercel.app/";
const id = z.uuid();
export const nickname = z.string().trim().min(1).max(48);
export const team = z.object({
  me: id,
  revision: z.number().int(),
  members: z.array(z.object({ id, name: nickname, owner: z.boolean() })),
  pending: z.array(z.object({ id, at: z.number() })),
  history: z.array(
    z.object({ at: z.number(), author: nickname, by: id, message: z.string() }),
  ),
});
const snapshot = team.extend({ card });
type Snapshot = z.infer<typeof snapshot>;
type Link = {
  local: string;
  remote: string;
  key: string;
  owner: number;
  data: Snapshot;
};
const token = () => randomBytes(32).toString("base64url");
class Denied extends Error {}
async function request(l: Pick<Link, "remote" | "key">, params: object) {
  const res = await fetch(origin + "api/task", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(14000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: l.remote, key: l.key, ...params }),
  });
  const data = await res.json();
  if (res.status === 403)
    throw new Denied("Доступ закрыт или ссылка уже использована.");
  if (!res.ok) throw Error(data.error || "Не удалось обновить задачу");
  return data;
}
export function teamwork(
  bb: BbPluginApi,
  db: ReturnType<BbPluginApi["storage"]["database"]>,
  read: (id: string) => Card,
  edit: (id: string, v: Card & { watch?: string }) => void,
) {
  const provision = join(bb.storage.experimental_directory(), "provision");
  const links = new Map<string, Link>();
  const offline = new Set<string>();
  for (const entry of db.prepare("SELECT * FROM teamLinks").all() as (Omit<
    Link,
    "data"
  > & { data: string })[]) {
    links.set(entry.local, {
      ...entry,
      data: snapshot.parse(JSON.parse(entry.data)),
    });
  }
  const busy = new Set<string>();
  async function locked<T>(id: string, op: () => Promise<T>) {
    if (busy.has(id)) throw Error("Дождись сохранения");
    busy.add(id);
    try {
      return await op();
    } finally {
      busy.delete(id);
    }
  }
  function forget(l: Link) {
    db.prepare("DELETE FROM teamLinks WHERE local=?").run(l.local);
    links.delete(l.local);
    offline.delete(l.local);
  }
  function apply(l: Link, raw: unknown, watch?: string) {
    const next = snapshot.parse(raw);
    if (l.data && next.revision < l.data.revision) return;
    db.transaction(() => {
      if (l.owner) {
        const current = read(l.local);
        edit(l.local, { ...next.card, version: current.version, watch });
      }
      db.prepare(
        "INSERT INTO teamLinks VALUES(?,?,?,?,?) ON CONFLICT(local) DO UPDATE SET data=excluded.data",
      ).run(l.local, l.remote, l.key, l.owner, JSON.stringify(next));
    })();
    l.data = next;
    links.set(l.local, l);
    offline.delete(l.local);
  }
  async function poll(l: Link) {
    if (busy.has(l.local)) return;
    try {
      const data = await request(l, {
        action: "read",
        revision: l.data.revision,
      });
      if (links.get(l.local) !== l || busy.has(l.local)) return;
      offline.delete(l.local);
      if (!data.unchanged) apply(l, data);
    } catch (e) {
      if (links.get(l.local) !== l || busy.has(l.local)) return;
      if (!l.owner && e instanceof Denied) forget(l);
      else offline.add(l.local);
    }
  }
  let refresh: Promise<unknown> | undefined;
  return {
    links,
    busy,
    offline,
    canHost: existsSync(provision),
    async release(version: string) {
      for (const link of links.values()) {
        if (link.owner) continue;
        try {
          return await request(link, { action: "release", version });
        } catch (e) {
          if (!(e instanceof Denied)) throw e;
        }
      }
    },
    async verifyGuest(local: string) {
      const l = links.get(local);
      if (!l || l.owner || busy.has(local))
        throw Error("Проверь доступ к общей задаче");
      await poll(l);
      if (!links.has(local) || offline.has(local) || busy.has(local))
        throw Error("Не удалось подтвердить доступ к задаче");
    },
    refresh() {
      return (refresh ??= Promise.all([...links.values()].map(poll)).finally(
        () => {
          refresh = undefined;
        },
      ));
    },
    invite(local: string, name: string, version: number) {
      return locked(local, async () => {
        const value = read(local);
        if (value.version !== version) throw Error("Обнови карточку");
        const invite = token();
        const previous = links.get(local);
        if (previous && !previous.owner) throw Error("Только для владельца");
        const l = previous ?? {
          local,
          remote: randomUUID(),
          key: token(),
          owner: 1,
          data: undefined!,
        };
        const params = previous
          ? { action: "invite", invite }
          : {
              action: "create",
              invite,
              name,
              creator: readFileSync(provision, "utf8").trim(),
              card: card.parse(value),
            };
        apply(l, await request(l, params));
        return {
          url: origin + "#" + l.remote + "." + invite,
          pending: l.data.pending.at(-1)!.id,
        };
      });
    },
    async join(url: string, name?: string) {
      const paired = url.trim().startsWith(origin + "#bb.");
      const [remote, invite, ...rest] = url
        .trim()
        .slice(origin.length + (paired ? 4 : 1))
        .split(".");
      if (
        !url.trim().startsWith(origin + "#") ||
        !id.safeParse(remote).success ||
        !/^[-\w]{43}$/.test(invite || "") ||
        rest.length
      )
        throw Error("Нужна ссылка Taskboard");
      if ([...links.values()].some((l) => l.remote === remote))
        throw Error("Задача уже на доске");
      const l: Link = {
        local: randomUUID(),
        remote,
        key: token(),
        owner: 0,
        data: undefined!,
      };
      const payload = paired
        ? { action: "connect", invite }
        : { action: "join", invite, name: nickname.parse(name) };
      apply(l, await request(l, payload));
      return l.data.members.find((m) => m.id === l.data.me)!.name;
    },
    save(local: string, v: Card & { watch?: string }) {
      return locked(local, async () => {
        const l = links.get(local)!;
        const current = l.owner ? read(local) : l.data.card;
        if (v.version !== current.version)
          throw Error("Задача изменилась. Открой её заново.");
        apply(
          l,
          await request(l, {
            action: "edit",
            card: card.parse({ ...v, version: l.data.card.version }),
          }),
          v.watch,
        );
      });
    },
    remove(local: string, target?: string) {
      return locked(local, async () => {
        const l = links.get(local)!;
        if (target) {
          apply(l, await request(l, { action: "revoke", target }));
          return;
        }
        await request(l, {
          action: l.owner ? "close" : "leave",
          revision: l.data.revision,
        });
        if (l.owner) {
          const current = read(local);
          edit(local, {
            ...current,
            steps: current.steps.map(({ title, done }) => ({ title, done })),
          });
        }
        forget(l);
      });
    },
  };
}
