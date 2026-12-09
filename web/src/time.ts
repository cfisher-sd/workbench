/** "9:30 AM" */
export function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** "Tue, Dec 9" */
export function dayLabel(d: Date): string {
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

/** "just now", "4 min ago", "2 h ago" */
export function ago(iso: string, now: number): string {
  const min = Math.round((now - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

export function startOfDay(d: Date, offsetDays = 0): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + offsetDays);
  out.setHours(0, 0, 0, 0);
  return out;
}
