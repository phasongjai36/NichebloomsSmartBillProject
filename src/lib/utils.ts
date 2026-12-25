import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const baht = (n: number) =>
  '฿' + Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });

export const THAI_TIME_ZONE = 'Asia/Bangkok';

export function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: THAI_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function currentMonth(): string {
  return todayIso().slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split('-').map(Number);
  const d = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export const thDate = (iso: string) => {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: THAI_TIME_ZONE });
};

export const thDateTime = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', timeZone: THAI_TIME_ZONE }) +
    ' ' + d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: THAI_TIME_ZONE });
};

export const METHOD_LABEL: Record<string, string> = {
  cash: 'เงินสด',
  transfer: 'โอนเงิน',
  promptpay: 'พร้อมเพย์',
  other: 'อื่น ๆ',
};

export const METHOD_ICON: Record<string, string> = {
  cash: '💵',
  transfer: '🏦',
  promptpay: '📱',
  other: '▪️',
};

export function daysDiff(fromIso: string): number {
  if (!fromIso) return 0;
  const from = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const now = Date.parse(`${todayIso()}T00:00:00Z`);
  return Math.round((now - from) / 86400000);
}
