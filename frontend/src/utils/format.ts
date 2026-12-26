const price = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const ecuador = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Guayaquil', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const weekdays = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DAY_MS = 24 * 60 * 60_000;

/** $1,234.50. The API sends the price as text. */
export const formatPrice = (value: number | string) => price.format(Number(value));

function inEcuador(date: Date) {
  const parts = Object.fromEntries(ecuador.formatToParts(date).map(({ type, value }) => [type, value]));
  return { ...parts, date: `${parts.year}-${parts.month}-${parts.day}` } as Record<string, string>;
}

/** "Hoy, 10:42", "Ayer, 16:10" or "21 dic, 09:05", with the time of Ecuador. */
export function formatMoment(value: string) {
  const moment = inEcuador(new Date(value));
  const today = inEcuador(new Date());
  let day = `${Number(moment.day)} ${months[Number(moment.month) - 1]}`;
  if (moment.date === today.date) day = 'Hoy';
  // Ecuador does not change its clocks: a day always lasts 24 hours.
  else if (moment.date === inEcuador(new Date(Date.now() - DAY_MS)).date) day = 'Ayer';
  else if (moment.year !== today.year) day += ' ' + moment.year;
  return `${day}, ${moment.hour}:${moment.minute}`;
}

/** "jue 24 dic", for a date without time such as "2026-12-24". */
export function formatDay(value: string) {
  const day = new Date(value + 'T00:00:00Z');
  return `${weekdays[day.getUTCDay()]} ${day.getUTCDate()} ${months[day.getUTCMonth()]}`;
}
