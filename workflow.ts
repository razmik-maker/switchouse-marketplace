import type { Row } from "./server";

export const limit = 3;
export const week = 7 * 86400000;
export function localDay(now = Date.now()) {
  const d = new Date(now);
  return new Date(now - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}
export function offBoard(r: Row) {
  return r.later != null || r.manualArchive;
}
export function archived(r: Row, now: number) {
  return (
    !r.review && (r.manualArchive || (r.status === "done" && !!r.doneAt &&
      now - Math.max(r.doneAt, r.restoredAt ?? 0) >= week))
  );
}
export function stale(r: Row, now: number) {
  return (
    !r.review && !offBoard(r) &&
    r.status !== "done" &&
    !!r.changedAt &&
    now - r.changedAt > week
  );
}
export const nextStep = (r: Row) => r.steps.find((s) => !s.done)?.title;
export function agenda(rows: Row[], today: string) {
  const open = rows.filter((r) => !r.review && !offBoard(r) && r.status !== "done");
  return {
    Просрочено: open
      .filter((r) => r.due && r.due < today)
      .sort((a, b) => a.due.localeCompare(b.due)),
    "Фокус дня": open.filter((r) => r.focus === today),
    Сегодня: open.filter((r) => r.due === today),
    Напомнить: open
      .filter(
        (r) =>
          r.status === "wait" && (r.replyAt || (r.remind && r.remind <= today)),
      )
      .sort(
        (a, b) => b.replyAt - a.replyAt || a.remind.localeCompare(b.remind),
      ),
  };
}
export function weekly(rows: Row[], now: number) {
  const today = localDay(now);
  return rows
    .filter(
      (r) =>
        !r.review && !offBoard(r) &&
        r.status !== "done" &&
        (stale(r, now) ||
          (r.due && r.due < today) ||
          (r.status === "wait" && (r.replyAt || r.remind <= today))),
    )
    .map((r) => ({
      title: r.title,
      status: r.status,
      next: nextStep(r),
      due: r.due,
      daysIdle: r.changedAt ? Math.floor((now - r.changedAt) / 86400000) : null,
      waiting:
        r.status === "wait"
          ? {
              who: r.who,
              what: r.what,
              remind: r.remind,
              possibleReply: !!r.replyAt,
            }
          : undefined,
    }));
}
