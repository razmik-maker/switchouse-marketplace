export type Origin = "Telegram" | "Переписка" | "Просьба" | "bb" | "OneSpace";
export type Candidate = {
  title: string;
  source: Origin;
  ref: string;
  at: number;
  review: boolean;
  message?: string;
  quote?: string;
  native?: string;
};
const action =
  /(?:^|[\s/])(?:[а-яё]{1,}(?:ать|ить|еть|уть|ять|ыть|оть|чь)(?:ся)?|внести|привезти|провести|перевести|найти|дойти|уйти|пойти|взять|проверит|follow[ -]?up|send|call|book|pay|check|finish|prepare|review|update|write|schedule|fix|contact)(?=\s|$|[,./!])/iu;
const explicit =
  /^(?:задача|todo|напомни(?: мне)?|запиши (?:в задачи|задачу)|добавь (?:в задачи|задачу)|мне (?:надо|нужно)|не забыть)\s*[:—-]?\s+/iu;
const promise =
  /^(?:(?:ок|да|хорошо|договорились)[,.! ]+)?(?:я |завтра |сегодня |до вечера ){0,2}(?:пришлю|скину|вышлю|отправлю|подготовлю|согласую|проверю|уточню|оплачу|свяжусь|позвоню|сделаю|напишу|соберу|дам доступ|i['’]ll (?:send|check|prepare|call|share|pay))\s+/iu;
const directRequest =
  /^(?:(?:привет|добрый день|пожалуйста)[!, .]+)?(?:(?:можешь|можете|сможешь|сможете|прошу) (?:пожалуйста,? )?(?:отправить|прислать|скинуть|проверить|оплатить|подготовить|согласовать|подписать|уточнить)|(?:пришли|пришлите|отправь|отправьте|скинь|скиньте|проверь|проверьте|подпиши|подпишите|согласуй|согласуйте)(?:,? пожалуйста,?)?|(?:can|could) you (?:please )?(?:send|share|review|sign|prepare|confirm))\s+.{4,}/iu;
const unsafe =
  /(?:https?:\/\/|www\.|парол|password|токен|api[_ -]?key|bearer |\b\d{8,}\b|[\w-]{35,}|\[x\]|✅|☑|^готово|^сделано|^отмен|^не (?:надо|нужно)|^если |^можно бы|^иде[яи](?:\s|:))/iu;
export function key(s: string) {
  return s
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
export function capture(
  text: string,
  source: Origin,
  ref: string,
  at: number,
  now = Date.now(),
  message?: string,
): Candidate[] {
  const self = source === "Telegram",
    result: Candidate[] = [];
  if (text.length > 12000 || !Number.isFinite(at) || at < now - 7 * 86400000)
    return [];
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length && result.length < 30; i++) {
    const raw = lines[i]!;
    const line = raw.replace(/^(?:[-*•]|\d{1,2}[.)]|\[ \])\s*/, "").trim();
    const marked = explicit.test(line);
    let title = line.replace(explicit, "").trim();
    if (
      self &&
      /^(?:связаться с|написать|позвонить|отправить)[: ]*$/iu.test(title)
    ) {
      const names = [];
      while (/^[-•*]\s+/.test(lines[i + 1] ?? ""))
        names.push(lines[++i]!.slice(1).trim());
      if (names.length)
        title = title.replace(/:$/, "") + " " + names.join(", ");
    }
    if (source === "Просьба") {
      if (!directRequest.test(title)) continue;
      title = title.replace(/[?？]$/, "");
    }
    if (
      title.length < 6 ||
      title.length > 300 ||
      unsafe.test(title) ||
      unsafe.test(raw) ||
      /[?？]/.test(title) ||
      !title.includes(" ")
    )
      continue;
    const promised = promise.test(title);
    if (source === "Переписка" && !promised) continue;
    if (source === "bb" && !(promised || (marked && action.test(title))))
      continue;
    if (self && !marked && !promised && !action.test(title)) continue;
    result.push({
      title,
      source,
      ref,
      at,
      review: true,
      ...(message ? { message, quote: line } : {}),
    });
  }
  return result;
}
