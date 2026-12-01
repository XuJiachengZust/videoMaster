// 读 zip（vc extract-text 读 docx、pptx）：从文件尾找中央目录，按目录里的大小读成员；
// 只认存储（0）和 deflate（8）。行为照 Python 的 zipfile（3.9）：成员名按 UTF-8 标志位解成 UTF-8 或 cp437、截掉 NUL 之后的部分，
// 同名成员取最后一个，读时核对本地文件头和 CRC；出错的说法也照它（BadZipFile → ZipError，KeyError → ZipMissing）。
// 另有一个只写存储／deflate 的 makeZip，测试造 docx、pptx 和假的 Bun 包用。
import { crc32, deflateRawSync, inflateRawSync, constants as zlibConstants } from 'node:zlib';
import { decodeUtf8, pyRepr } from './cli.ts';

/** 对应 Python 的 zipfile.BadZipFile。 */
export class ZipError extends Error {}

/** 对应 Python 的 KeyError（没有这个成员）；message 是 KeyError 的参数，str(KeyError) 是它的 repr。 */
export class ZipMissing extends Error {}

const EOCD = 0x06054b50;
const EOCD64_LOCATOR = 0x07064b50;
const EOCD64 = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const EOCD_SIZE = 22;
const EOCD64_LOCATOR_SIZE = 20;
const EOCD64_SIZE = 56;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_EXTRACT_VERSION = 63;
const UTF8_FLAG = 0x800;

/** cp437 的 0x80-0xFF（0x00-0x7F 和 ASCII 相同）。 */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';

function cp437(data: Uint8Array): string {
  let out = '';
  for (const b of data) out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  return out;
}

function decodeName(data: Uint8Array, flags: number): string {
  return flags & UTF8_FLAG ? decodeUtf8(data) : cp437(data);
}

/** Python 的 bytes repr（文件名不一致的报错里用）。 */
function bytesRepr(data: Uint8Array): string {
  let body = '';
  const hasSingle = data.includes(0x27);
  const hasDouble = data.includes(0x22);
  const quote = hasSingle && !hasDouble ? '"' : "'";
  for (const b of data) {
    const ch = String.fromCharCode(b);
    if (ch === quote || ch === '\\') body += '\\' + ch;
    else if (b === 0x0a) body += '\\n';
    else if (b === 0x0d) body += '\\r';
    else if (b === 0x09) body += '\\t';
    else if (b < 0x20 || b >= 0x7f) body += '\\x' + b.toString(16).padStart(2, '0');
    else body += ch;
  }
  return `b${quote}${body}${quote}`;
}

export type ZipEntry = {
  name: string;
  origName: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  headerOffset: number;
};

type EndRecord = { sizeCd: number; offsetCd: number; location: number; zip64: boolean };

function u64(buf: Buffer, at: number): number {
  return Number(buf.readBigUInt64LE(at));
}

/** Python 的 _EndRecData64：EOCD 前面有 zip64 定位记录时，换成 zip64 结束记录里的目录大小和位置。 */
function endRecord64(buf: Buffer, rec: EndRecord): EndRecord {
  const loc = rec.location - EOCD64_LOCATOR_SIZE;
  if (loc < 0) return rec;
  if (buf.readUInt32LE(loc) !== EOCD64_LOCATOR) return rec;
  const diskno = buf.readUInt32LE(loc + 4);
  const disks = buf.readUInt32LE(loc + 16);
  if (diskno !== 0 || disks > 1) throw new ZipError('zipfiles that span multiple disks are not supported');
  const at = loc - EOCD64_SIZE;
  if (at < 0) return rec;
  if (buf.readUInt32LE(at) !== EOCD64) return rec;
  return { sizeCd: u64(buf, at + 40), offsetCd: u64(buf, at + 48), location: rec.location, zip64: true };
}

/** Python 的 _EndRecData：先看最后 22 字节（没有注释），再在最后 64KB 里从后往前找。 */
function endRecord(buf: Buffer): EndRecord | null {
  const size = buf.length;
  if (size < EOCD_SIZE) return null;
  const tail = size - EOCD_SIZE;
  if (buf.readUInt32LE(tail) === EOCD && buf.readUInt16LE(size - 2) === 0) {
    return endRecord64(buf, { sizeCd: buf.readUInt32LE(tail + 12), offsetCd: buf.readUInt32LE(tail + 16), location: tail, zip64: false });
  }
  const from = Math.max(size - (1 << 16) - EOCD_SIZE, 0);
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const start = buf.lastIndexOf(sig);
  if (start < from) return null;
  if (start + EOCD_SIZE > size) return null;
  return endRecord64(buf, { sizeCd: buf.readUInt32LE(start + 12), offsetCd: buf.readUInt32LE(start + 16), location: start, zip64: false });
}

/** Python 的 ZipInfo._decodeExtra：zip64 扩展字段里的大小和偏移。 */
function decodeExtra(extra: Buffer, e: ZipEntry): void {
  let rest = extra;
  while (rest.length >= 4) {
    const tp = rest.readUInt16LE(0);
    const ln = rest.readUInt16LE(2);
    if (ln + 4 > rest.length) throw new ZipError(`Corrupt extra field ${tp.toString(16).padStart(4, '0')} (size=${ln})`);
    if (tp === 0x0001) {
      let data = rest.subarray(4, ln + 4);
      let field = '';
      const take = () => {
        if (data.length < 8) throw new ZipError(`Corrupt zip64 extra field. ${field} not found.`);
        const v = u64(data, 0);
        data = data.subarray(8);
        return v;
      };
      if (e.size === 0xffffffff) {
        field = 'File size';
        e.size = take();
      }
      if (e.compressedSize === 0xffffffff) {
        field = 'Compress size';
        e.compressedSize = take();
      }
      if (e.headerOffset === 0xffffffff) {
        field = 'Header offset';
        e.headerOffset = take();
      }
    }
    rest = rest.subarray(ln + 4);
  }
}

export class ZipReader {
  readonly entries: ZipEntry[] = [];
  private byName = new Map<string, ZipEntry>();
  private buf: Buffer;

  constructor(buf: Buffer) {
    this.buf = buf;
    const rec = endRecord(buf);
    if (!rec) throw new ZipError('File is not a zip file');
    let concat = rec.location - rec.sizeCd - rec.offsetCd;
    if (rec.zip64) concat -= EOCD64_SIZE + EOCD64_LOCATOR_SIZE;
    const startDir = rec.offsetCd + concat;
    if (startDir < 0) throw new ZipError('Bad offset for central directory');
    const dir = buf.subarray(startDir, startDir + rec.sizeCd);
    let p = 0;
    while (p < rec.sizeCd) {
      if (dir.length - p < CENTRAL_SIZE) throw new ZipError('Truncated central directory');
      if (dir.readUInt32LE(p) !== CENTRAL) throw new ZipError('Bad magic number for central directory');
      const flags = dir.readUInt16LE(p + 8);
      const nameLen = dir.readUInt16LE(p + 28);
      const extraLen = dir.readUInt16LE(p + 30);
      const commentLen = dir.readUInt16LE(p + 32);
      const nameStart = p + CENTRAL_SIZE;
      const rawName = decodeName(dir.subarray(nameStart, nameStart + nameLen), flags);
      const nul = rawName.indexOf('\0');
      const e: ZipEntry = {
        name: nul >= 0 ? rawName.slice(0, nul) : rawName,
        origName: rawName,
        flags,
        method: dir.readUInt16LE(p + 10),
        crc: dir.readUInt32LE(p + 16),
        compressedSize: dir.readUInt32LE(p + 20),
        size: dir.readUInt32LE(p + 24),
        headerOffset: dir.readUInt32LE(p + 42),
      };
      const extractVersion = dir[p + 6];
      if (extractVersion > MAX_EXTRACT_VERSION) throw new Error(`zip file version ${(extractVersion / 10).toFixed(1)}`);
      decodeExtra(dir.subarray(nameStart + nameLen, nameStart + nameLen + extraLen), e);
      e.headerOffset += concat;
      this.entries.push(e);
      this.byName.set(e.name, e);
      p += CENTRAL_SIZE + nameLen + extraLen + commentLen;
    }
  }

  /** 成员名，按中央目录的顺序（同名的都列出来，和 Python 的 namelist() 一样）。 */
  names(): string[] {
    return this.entries.map((e) => e.name);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  read(name: string): Buffer {
    const e = this.byName.get(name);
    if (!e) throw new ZipMissing(`There is no item named ${pyRepr(name)} in the archive`);
    const buf = this.buf;
    const at = e.headerOffset;
    if (at < 0 || buf.length - at < LOCAL_SIZE) throw new ZipError('Truncated file header');
    if (buf.readUInt32LE(at) !== LOCAL) throw new ZipError('Bad magic number for file header');
    const nameLen = buf.readUInt16LE(at + 26);
    const extraLen = buf.readUInt16LE(at + 28);
    const fname = buf.subarray(at + LOCAL_SIZE, at + LOCAL_SIZE + nameLen);
    if (e.flags & 0x20) throw new Error('compressed patched data (flag bit 5)');
    if (e.flags & 0x40) throw new Error('strong encryption (flag bit 6)');
    if (decodeName(fname, e.flags) !== e.origName) {
      throw new ZipError(`File name in directory ${pyRepr(e.origName)} and header ${bytesRepr(fname)} differ.`);
    }
    if (e.flags & 0x1) throw new Error(`File ${pyRepr(name)} is encrypted, password required for extraction`);
    const start = at + LOCAL_SIZE + nameLen + extraLen;
    const packed = buf.subarray(start, start + e.compressedSize);
    let data: Buffer;
    if (e.method === 0) data = packed;
    else if (e.method === 8) data = inflateRawSync(packed, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    else throw new Error(`compression type ${e.method}（只认存储和 deflate）`);
    data = data.subarray(0, e.size);
    if (crc32(data) >>> 0 !== e.crc >>> 0) throw new ZipError(`Bad CRC-32 for file ${pyRepr(name)}`);
    return data;
  }
}

// ---------- 写（测试用） ----------

export type ZipInput = { name: string; data: Buffer | string; method?: 0 | 8 };

/** 写一个简单的 zip：成员名按 UTF-8（非 ASCII 时打 UTF-8 标志），存储或 deflate，没有 zip64。 */
export function makeZip(files: ZipInput[], opts: { comment?: string } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data;
    const method = f.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(f.name, 'utf8');
    const flags = /[^\x00-\x7f]/.test(f.name) ? UTF8_FLAG : 0;
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(LOCAL_SIZE);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(CENTRAL_SIZE);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0o644 << 16, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += LOCAL_SIZE + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const comment = Buffer.from(opts.comment ?? '', 'utf8');
  const end = Buffer.alloc(EOCD_SIZE);
  end.writeUInt32LE(EOCD, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, dir, end, comment]);
}
