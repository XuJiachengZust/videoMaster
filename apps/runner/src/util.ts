// 小工具：+08:00 时间、JSON 文件读写、追加 JSONL。
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const OFFSET_MS = 8 * 3600 * 1000;

/** 时区写死 +08:00，精确到秒，和工作区其他记录一致。 */
export function isoTime(date: Date | number = Date.now()): string {
  const ms = typeof date === 'number' ? date : date.getTime();
  if (!Number.isFinite(ms)) return isoTime(Date.now());
  const local = new Date(ms + OFFSET_MS).toISOString().slice(0, 19);
  return `${local}+08:00`;
}

/** 文件名用的时间戳：20261027-153000。 */
export function stamp(date: number = Date.now()): string {
  return new Date(date + OFFSET_MS).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** 先写临时文件再改名，避免写一半被读到。 */
export function writeJsonAtomic(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, file);
}

export function appendJsonl(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(data) + '\n');
}

export function readJsonl<T>(file: string): T[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      // 半行或坏行跳过
    }
  }
  return out;
}

/** 带 HTTP 状态码的错误，路由层直接转成响应。 */
export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
