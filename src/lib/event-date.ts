/**
 * Event dates are calendar days (YYYY-MM-DD) with no time zone, so they are
 * read from their parts rather than through `new Date(iso)`, which would
 * shift a day for anyone west of UTC.
 */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parts(iso: string): { y: number; m: number; d: number; weekday: number } {
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
  return { y, m: (m || 1) - 1, d: d || 1, weekday };
}

/** "Saturday, November 21, 2026". */
export function eventDateLong(iso: string): string {
  const { y, m, d, weekday } = parts(iso);
  return `${DAYS[weekday]}, ${MONTHS[m]} ${d}, ${y}`;
}

/** "Sat, Nov 21". */
export function eventDateShort(iso: string): string {
  const { m, d, weekday } = parts(iso);
  return `${DAYS[weekday].slice(0, 3)}, ${MONTHS[m].slice(0, 3)} ${d}`;
}

/** Day and short month for a date tile: { day: "21", month: "Nov" }. */
export function eventDayMonth(iso: string): { day: string; month: string } {
  const { m, d } = parts(iso);
  return { day: String(d).padStart(2, "0"), month: MONTHS[m].slice(0, 3) };
}

/** Today as YYYY-MM-DD in the viewer's own time zone. */
export function todayIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** "Dec 3, 6:00 PM" in the viewer's time zone, for a moment such as a closing time. */
export function momentShort(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
