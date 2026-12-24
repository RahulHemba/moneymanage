// Calendar dates are local "YYYY-MM-DD" strings. Never derived with toISOString().
const pad = (n: number) => String(n).padStart(2, '0');

export const localDate = (d: Date = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthOf = (date: string) => date.slice(0, 7);
export const daysInMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
export const shiftMonth = (month: string, by: number) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};
export const dayDiff = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function build(y: number, m: number, d: number): string | undefined {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(`${y}-${pad(m)}`)) return;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Indian day-first formats: dd-mm-yy, dd/mm/yyyy, dd-Mon-yy, ddMonyy, and ISO. */
export function parseDate(text: string): string | undefined {
  let m = /\b(20\d\d)-(\d\d)-(\d\d)\b/.exec(text);
  if (m) return build(+m[1]!, +m[2]!, +m[3]!);
  m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(text);
  if (m) return build(+m[3]!, +m[2]!, +m[1]!);
  m = /\b(\d{1,2})[- ]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}[- ,]{0,2}(\d{4}|\d{2})\b/i.exec(text);
  if (m) return build(+m[3]!, MONTHS.indexOf(m[2]!.toLowerCase()) + 1, +m[1]!);
  return;
}
