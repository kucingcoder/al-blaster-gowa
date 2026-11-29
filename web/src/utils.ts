import type { RecipientInput } from './types';

const dateTimeFmt = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'short',
  timeStyle: 'medium',
});

export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dateTimeFmt.format(dt);
}

export function formatCountdown(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const diffSec = Math.max(0, Math.ceil((target - nowMs) / 1000));
  if (diffSec < 60) return `${diffSec} dtk`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) return `${mins}m ${secs}d`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}j ${remMins}m`;
}

/**
 * Preview spintax & variables in the browser using the same syntax as the Rust anti-ban engine:
 * - `{{name}}` / `{name}` for variable substitution
 * - `{Halo|Hai|Selamat {pagi|siang}}` for nested spintax
 */
export function previewTemplate(
  template: string,
  variables: Record<string, string> = {},
): string {
  const parse = (src: string, idx: number, insideGroup: boolean): [string, number] => {
    const options: string[] = [];
    let current = '';

    while (idx < src.length) {
      if (src.startsWith('{{', idx)) {
        const end = src.indexOf('}}', idx + 2);
        if (end !== -1) {
          current += src.slice(idx, end + 2);
          idx = end + 2;
          continue;
        }
      }

      if (insideGroup && src[idx] === '|') {
        options.push(current);
        current = '';
        idx += 1;
        continue;
      }

      if (insideGroup && src[idx] === '}') {
        options.push(current);
        if (options.length === 1) {
          const single = options[0];
          const key = single.trim();
          const resolved = key in variables ? variables[key] : `{${single}}`;
          return [resolved, idx + 1];
        }
        const pick = Math.floor(Math.random() * options.length);
        return [options[pick], idx + 1];
      }

      if (src[idx] === '{') {
        const [inner, nextIdx] = parse(src, idx + 1, true);
        if (nextIdx > idx + 1 && src[nextIdx - 1] === '}') {
          current += inner;
          idx = nextIdx;
          continue;
        }
        current += '{';
        idx += 1;
        continue;
      }

      current += src[idx];
      idx += 1;
    }

    if (insideGroup) {
      options.push(current);
      return [options.join('|'), idx];
    }
    return [current, idx];
  };

  const [spun] = parse(template, 0, false);
  return spun.replace(/\{\{([^}]+)\}\}/g, (_, rawKey: string) => {
    const key = rawKey.trim();
    return key in variables ? variables[key] : '';
  });
}

/**
 * Parse lines or CSV text into RecipientInput[].
 * Supports:
 * 1) Plain phone list (one per line)
 * 2) Headered CSV (`phone,name,code` or `nomor,nama`)
 * 3) Headerless `phone,name` pairs
 */
export function parseRecipientsText(raw: string): RecipientInput[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return [];

  const splitLine = (line: string): string[] => {
    const sep = line.includes(';') && !line.includes(',') ? ';' : line.includes('\t') ? '\t' : ',';
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === sep && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };

  const firstCells = splitLine(lines[0]).map((c) => c.toLowerCase());
  const looksLikeHeader = firstCells.some((c) =>
    ['phone', 'nomor', 'no', 'hp', 'whatsapp', 'wa', 'telp'].includes(c),
  );

  if (looksLikeHeader) {
    const headers = splitLine(lines[0]).map((h) => h.trim());
    const phoneIdx = headers.findIndex((h) =>
      ['phone', 'nomor', 'no', 'hp', 'whatsapp', 'wa', 'telp'].includes(h.toLowerCase()),
    );
    const resolvedPhoneIdx = phoneIdx >= 0 ? phoneIdx : 0;

    return lines.slice(1).flatMap((line) => {
      const cols = splitLine(line);
      const phone = cols[resolvedPhoneIdx]?.trim() ?? '';
      if (!phone) return [];
      const variables: Record<string, string> = {};
      headers.forEach((h, i) => {
        if (i !== resolvedPhoneIdx && h && cols[i] !== undefined) {
          variables[h] = cols[i];
        }
      });
      return [{ phone, variables }];
    });
  }

  return lines.flatMap((line) => {
    const cols = splitLine(line);
    const phone = cols[0]?.trim() ?? '';
    if (!phone) return [];
    const variables: Record<string, string> = {};
    if (cols[1]) variables.name = cols[1];
    if (cols[2]) variables.note = cols[2];
    return [{ phone, variables }];
  });
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return 'Antri';
    case 'processing':
      return 'Mengirim';
    case 'sent':
      return 'Terkirim';
    case 'failed':
      return 'Gagal';
    case 'cancelled':
      return 'Dibatalkan';
    case 'skipped':
      return 'Dilewati';
    case 'running':
      return 'Berjalan';
    case 'paused':
      return 'Dijeda';
    case 'completed':
      return 'Selesai';
    case 'logged_in':
    case 'connected':
      return 'Terhubung';
    case 'disconnected':
      return 'Terputus';
    case 'connecting':
      return 'Menyambung';
    case 'pairing':
      return 'Menunggu Scan QR';
    case 'qr_ready':
      return 'Siap Scan QR';
    case 'pair_code_ready':
      return 'Kode Pairing Siap';
    default:
      return status;
  }
}

export function priorityLabel(priority: number): string {
  if (priority >= 10) return 'Urgent / OTP';
  if (priority >= 5) return 'Tinggi';
  return 'Normal';
}
