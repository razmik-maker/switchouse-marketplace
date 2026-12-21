// Each invitation opens an isolated, temporary endpoint. The tunnel sees
// encrypted envelopes only. Never pass the board, source or thread IDs here.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { uniqueTags } from "./tags.ts";
export const fields = z.object({
  tags: z.array(z.string().trim().min(1).max(40)).max(12).transform(uniqueTags),
  steps: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(240),
        done: z.boolean(),
        assignee: z.uuid().optional(),
      }),
    )
    .max(100),
  title: z.string().trim().min(1).max(300),
  notes: z.string().max(4000),
  who: z.string().trim().max(120).optional(),
  what: z.string().trim().max(500).optional(),
  remind: z.union([z.literal(""), z.iso.date()]).optional(),
  due: z.union([z.literal(""), z.iso.date()]),
  status: z.enum(["todo", "doing", "wait", "done"]),
});
export const card = fields.extend({ version: z.number().int().positive() });
export type Card = z.infer<typeof card>;
const token = () => randomBytes(32).toString("base64url");
function seal(key: string, value: unknown) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}
function open(key: string, data: string) {
  const b = Buffer.from(data, "base64url");
  const d = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    b.subarray(0, 12),
  );
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([d.update(b.subarray(28)), d.final()]).toString(),
  );
}
const request = z.object({
  nonce: z.string().length(43),
  edit: card.optional(),
});
const response = z.object({
  nonce: z.string(),
  value: card,
  session: z.string().length(43).optional(),
  conflict: z.boolean(),
});
export function channel(read: () => Card, save: (edit: Card) => void) {
  let secret = token(),
    joined = false;
  const invitation = secret;
  return {
    invitation,
    joined: () => joined,
    handle(data: string) {
      const { nonce, edit } = request.parse(open(secret, data));
      const key = secret;
      if (!joined && edit) throw Error();
      const conflict = !!edit && edit.version !== read().version;
      if (edit && !conflict) save(edit);
      const value = card.parse(read());
      if (!joined) {
        secret = token();
        joined = true;
        return seal(key, { nonce, value, session: secret, conflict: false });
      }
      return seal(key, { nonce, value, conflict });
    },
  };
}
export async function exchange(code: string, edit?: Card) {
  const match =
    /^bbtask:([a-z0-9-]{3,100}\.trycloudflare\.com):([\w-]{43})$/.exec(
      code.trim(),
    );
  if (!match) throw Error("Неверный код приглашения");
  const [, host, key] = match,
    nonce = token();
  const res = await fetch("https://" + host + "/card", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(9000),
    body: seal(key!, { nonce, edit }),
  });
  if (!res.ok || !res.body) throw Error("Доступ закрыт или владелец не в сети");
  // Tunnel proxies can change Content-Length or use chunked encoding.
  const reader = res.body.getReader();
  let payload = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    payload += Buffer.from(value).toString("ascii");
    if (payload.length > 262144) {
      await reader.cancel();
      throw Error("Неверный ответ");
    }
  }
  const result = response.parse(open(key!, payload));
  if (result.nonce !== nonce) throw Error("Повтор ответа");
  if (result.conflict)
    throw Error("Карточка уже изменилась. Откройте её заново.");
  return {
    value: result.value,
    code: result.session ? "bbtask:" + host + ":" + result.session : code,
  };
}
export async function hostCard(
  read: () => Card,
  save: (edit: Card) => void,
  changed: () => void,
  ended: () => void,
) {
  const peer = channel(read, save);
  const server = createServer({ requestTimeout: 12000 }, async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/card") throw Error();
      let body = "";
      for await (const part of req) {
        body += part;
        if (body.length > 262144) throw Error();
      }
      const first = !peer.joined();
      const answer = peer.handle(body);
      res
        .writeHead(200, {
          "Content-Length": answer.length,
          "Cache-Control": "no-store",
        })
        .end(answer);
      if (first) changed();
    } catch {
      res.writeHead(403).end();
    }
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr !== "string") resolve(addr.port);
    });
  });
  const child = spawn(
    "/opt/homebrew/bin/cloudflared",
    ["tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:" + port],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(expiry);
    child.kill();
    server.close();
    server.closeAllConnections();
    ended();
  };
  const expiry = setTimeout(stop, 86400000);
  child.once("exit", stop);
  try {
    const host = await new Promise<string>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(Error("Не удалось создать туннель Cloudflare"));
      };
      const timer = setTimeout(fail, 18000);
      child.once("error", fail);
      child.once("exit", fail);
      child.stderr.on("data", (buf) => {
        const domain = String(buf).match(
          /https:\/\/([a-z0-9-]+\.trycloudflare\.com)/,
        )?.[1];
        if (domain) {
          clearTimeout(timer);
          resolve(domain);
        }
      });
    });
    return {
      code: "bbtask:" + host + ":" + peer.invitation,
      stop,
      joined: peer.joined,
    };
  } catch (e) {
    stop();
    throw e;
  }
}
