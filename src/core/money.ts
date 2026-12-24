// All money is integer paise.
export function assertPaise(n: number): number {
  if (!Number.isSafeInteger(n)) throw new Error('amount is not a safe integer number of paise');
  return n;
}

/** "1,23,456.7" -> 12345670. Returns undefined for anything else. No floating point. */
export function parsePaise(s: string): number | undefined {
  const m = /^\s*(-)?\s*(\d{1,13}|\d{1,3}(?:,\d{2,3}){1,5})(?:\.(\d{1,2}))?\s*$/.exec(s);
  if (!m) return;
  const n = Number(m[2]!.replaceAll(',', '')) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(n)) return;
  return m[1] ? -n : n;
}

export function formatPaise(p: number): string {
  const abs = Math.abs(assertPaise(p));
  const rupees = Math.floor(abs / 100).toLocaleString('en-IN');
  const paise = abs % 100;
  return (p < 0 ? '-' : '') + '₹' + rupees + (paise ? '.' + String(paise).padStart(2, '0') : '');
}

export const plainAmount = (p: number) =>
  (p < 0 ? '-' : '') + Math.floor(Math.abs(p) / 100) + '.' + String(Math.abs(p) % 100).padStart(2, '0');
