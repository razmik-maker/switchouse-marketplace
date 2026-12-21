export type Watch = { id: string; ref: string; since: number; who: string };
export type Conversation = {
  title?: string | null;
  channel: string;
  participants: { id: string; name?: string | null }[];
  messages: { from: string; ts: string; text: string }[];
};
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
export function possibleReply(c: Conversation, w: Watch) {
  const direct =
    c.participants.length === 1 && (!c.title || c.channel === "gmail");
  const who = normalize(w.who);
  if (!direct && !who) return 0;
  let since = w.since;
  for (const m of c.messages)
    if (m.from === "me" && Date.parse(m.ts) > since) since = Date.parse(m.ts);
  for (const m of [...c.messages].reverse()) {
    if (
      m.from === "me" ||
      !m.from ||
      !m.text.trim() ||
      /^(?:привет|здравствуй(?:те)?|доброе утро|добрый (?:день|вечер)|как дела|hello|hi|hey|good morning)(?:[,! .?]+(?:как дела|how are you))?[!.,? ]*$/iu.test(
        m.text.trim(),
      ) ||
      !(Date.parse(m.ts) > since)
    )
      continue;
    const sender = normalize(m.from);
    if (
      who
        ? sender === who ||
          (direct && (" " + sender + " ").includes(" " + who + " "))
        : direct
    )
      return Date.parse(m.ts);
  }
  return 0;
}
