import { ValidationError } from '../errors/app-error.js';
import path from 'path';

const AUDIO_MIME_BY_EXTENSION: Record<string, string> = {
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};

export interface ValidatedFileResult {
  mimeType: string;
  extension: string;
  sanitizedFilename: string;
}

const ALLOWED_MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  ...AUDIO_MIME_BY_EXTENSION,
};

/**
 * Sanitiza o nome do arquivo para evitar Path Traversal, injeções e caracteres de controle.
 */
export function sanitizeFilename(rawFilename: string): string {
  if (!rawFilename || typeof rawFilename !== 'string') {
    return 'attachment.bin';
  }

  // Remove qualquer path (Windows ou Unix)
  const basename = path.basename(rawFilename.replace(/\\/g, '/')).trim();

  // Remove caracteres nulos e perigosos
  const clean = basename.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_');

  // Trunca para no máximo 150 caracteres preservando extensão
  if (clean.length > 150) {
    const ext = path.extname(clean);
    const base = path.basename(clean, ext).substring(0, 150 - ext.length);
    return `${base}${ext}`;
  }

  return clean || 'attachment.bin';
}

/**
 * Detecta a assinatura real de bytes do arquivo.
 */
export function detectMimeTypeFromBytes(buffer: Buffer): string | null {
  if (!buffer || buffer.length === 0) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  // GIF: GIF87a ou GIF89a
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif';
  }

  // WebP: RIFF ... WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }

  // PDF: %PDF
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46
  ) {
    return 'application/pdf';
  }

  // ZIP: PK\x03\x04 ou PK\x05\x06
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06)
  ) {
    return 'application/zip';
  }

  // Texto puro / CSV: UTF-8 sem bytes nulos
  let isText = true;
  const sampleSize = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleSize; i++) {
    const byte = buffer[i];
    // Se contiver byte nulo ou controle não-tab/newline, não é texto puro
    if (byte === 0x00 || (byte < 0x09 && byte !== 0x0a && byte !== 0x0d)) {
      isText = false;
      break;
    }
  }

  if (buffer.length >= 4 && buffer.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return 'audio/webm';

  if (isText) {
    return 'text/plain';
  }

  return null;
}

/**
 * Validação rigorosa de arquivo (E3.7-b / T03 / T10).
 * - Detecta assinatura de bytes.
 * - Rejeita categoricamente HTML e SVG executável.
 * - Detecta e rejeita arquivos poliglotas maliciosos.
 * - Verifica correspondência entre extensão declarada e tipo real.
 */
export function validateFileBuffer(
  buffer: Buffer,
  rawFilename: string
): ValidatedFileResult {
  if (!buffer || buffer.length === 0) {
    throw new ValidationError('O arquivo enviado está vazio.');
  }

  const sanitizedFilename = sanitizeFilename(rawFilename);
  const ext = path.extname(sanitizedFilename).toLowerCase();

  if (!ALLOWED_MIME_BY_EXTENSION[ext]) {
    throw new ValidationError(
      `Extensão "${ext}" não permitida. Extensões aceitas: ${Object.keys(
        ALLOWED_MIME_BY_EXTENSION
      ).join(', ')}`
    );
  }

  // Inspeção em busca de executáveis e scripts maliciosos (HTML, SVG, PHP, etc.)
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192)).toString('latin1');
  const lowerSample = sample.toLowerCase();

  const dangerousPatterns = [
    /<script/i,
    /<html/i,
    /<!doctype\s+html/i,
    /<svg/i,
    /<\?xml/i,
    /<\?php/i,
    /javascript:/i,
    /onload\s*=/i,
    /onerror\s*=/i,
  ];

  for (const pattern of dangerousPatterns) {
    if (pattern.test(lowerSample)) {
      throw new ValidationError(
        'Arquivo rejeitado por conter conteúdo executável, HTML ou SVG não seguro.'
      );
    }
  }

  // Detecta MIME type real pelos magic bytes
  const detectedMime = detectMimeTypeFromBytes(buffer);

  if (!detectedMime) {
    throw new ValidationError(
      'Não foi possível validar a assinatura de bytes do arquivo ou formato binário não reconhecido.'
    );
  }

  // Verifica se a extensão bate com o tipo real
  const expectedMime = ALLOWED_MIME_BY_EXTENSION[ext];

  // Tratamento de equivalência para text/plain vs text/csv
  const isTextMatch =
    (expectedMime === 'text/plain' || expectedMime === 'text/csv') &&
    detectedMime === 'text/plain';

  if (expectedMime !== detectedMime && !isTextMatch) {
    throw new ValidationError(
      `Extensão enganosa detectada: o arquivo possui extensão "${ext}" mas conteúdo do tipo "${detectedMime}".`
    );
  }

  if (expectedMime.startsWith('audio/') && !validAudio(buffer, ext)) {
    throw new ValidationError('Arquivo de áudio inválido ou com faixa de vídeo.');
  }

  const finalMime = ext === '.csv' ? 'text/csv' : detectedMime;

  return {
    mimeType: finalMime,
    extension: ext,
    sanitizedFilename,
  };
}
/** Validação estrutural limitada pelo tamanho do arquivo (máximo 10 MiB). */
const OGG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0);
  return crc >>> 0;
});

function ogg(buffer: Buffer): boolean {
  let pos = 0;
  const streams = new Map<number, { seq: number; first: number[]; identified: boolean; ended: boolean; pending: boolean }>();
  let count = 0;
  while (pos < buffer.length) {
    if (++count > 100000 || pos + 27 > buffer.length || buffer.toString('ascii', pos, pos + 4) !== 'OggS' || buffer[pos + 4] !== 0) return false;
    const flags = buffer[pos + 5]!;
    const serial = buffer.readUInt32LE(pos + 14);
    const seq = buffer.readUInt32LE(pos + 18);
    const n = buffer[pos + 26]!;
    if (pos + 27 + n > buffer.length) return false;
    const laces = buffer.subarray(pos + 27, pos + 27 + n);
    let end = pos + 27 + n;
    for (const lace of laces) end += lace;
    if (end > buffer.length) return false;
    let crc = 0;
    for (let i = pos; i < end; i++) {
      const byte = i >= pos + 22 && i < pos + 26 ? 0 : buffer[i]!;
      crc = (crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]!;
    }
    if ((crc >>> 0) !== buffer.readUInt32LE(pos + 22)) return false;
    let stream = streams.get(serial);
    if (flags & 2) {
      if (stream || seq !== 0 || flags & 1) return false;
      stream = { seq: -1, first: [], identified: false, ended: false, pending: false };
      streams.set(serial, stream);
    }
    if (!stream || stream.ended || seq !== stream.seq + 1 || !!(flags & 1) !== stream.pending || (flags & ~7)) return false;
    stream.seq = seq;
    let offset = pos + 27 + n;
    for (const lace of laces) {
      if (!stream.identified) {
        for (let i = 0; i < lace && stream.first.length < 80; i++) stream.first.push(buffer[offset + i]!);
        if (lace < 255) {
          const head = Buffer.from(stream.first);
          const valid = (head.length >= 19 && head.subarray(0, 8).equals(Buffer.from('OpusHead'))) ||
            (head.length >= 30 && head.subarray(0, 7).equals(Buffer.from([1, 118, 111, 114, 98, 105, 115]))) ||
            (head.length >= 51 && head.subarray(0, 5).equals(Buffer.from([0x7f, 70, 76, 65, 67]))) ||
            (head.length >= 80 && head.subarray(0, 8).equals(Buffer.from('Speex   ')));
          if (!valid) return false;
          stream.identified = true;
        }
      }
      offset += lace;
    }
    stream.pending = n > 0 && laces[n - 1] === 255;
    if (flags & 4) {
      if (stream.pending) return false;
      stream.ended = true;
    }
    pos = end;
  }
  // Gravadores reais podem não marcar o fim do fluxo; um pacote pela metade continua recusado.
  return streams.size > 0 && [...streams.values()].every(s => s.identified && !s.pending);
}

type Box = { type: string; start: number; end: number };
function boxes(b: Buffer, start: number, end: number): Box[] | null {
  const result: Box[] = [];
  let p = start;
  while (p < end) {
    if (result.length > 100000 || p + 8 > end) return null;
    let size = b.readUInt32BE(p);
    const type = b.toString('ascii', p + 4, p + 8);
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) return null;
      const large = b.readBigUInt64BE(p + 8);
      if (large > BigInt(end - p)) return null;
      size = Number(large);
      header = 16;
    } else if (size === 0) size = end - p;
    if (size < header || p + size > end) return null;
    result.push({ type, start: p + header, end: p + size });
    p += size;
  }
  return result;
}
function m4a(b: Buffer): boolean {
  const root = boxes(b, 0, b.length);
  if (!root) return false;
  const ftyp = root.find(x => x.type === 'ftyp');
  const moov = root.find(x => x.type === 'moov');
  if (!ftyp || !moov || !root.some(x => x.type === 'mdat' && x.end > x.start) ||
      ftyp.end - ftyp.start < 8 || (ftyp.end - ftyp.start) % 4 !== 0) return false;
  const brands = new Set([
    'M4A ', 'M4B ', 'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9',
    'mp41', 'mp42', 'dash', 'cmfc', '3gp4', '3gp5', 'qt  ',
  ]);
  let validBrand = brands.has(b.toString('ascii', ftyp.start, ftyp.start + 4));
  for (let i = ftyp.start + 8; i + 4 <= ftyp.end; i += 4) validBrand ||= brands.has(b.toString('ascii', i, i + 4));
  if (!validBrand) return false;
  const children = boxes(b, moov.start, moov.end);
  if (!children) return false;
  let audio = false;
  for (const trak of children.filter(x => x.type === 'trak')) {
    const t = boxes(b, trak.start, trak.end);
    const mdia = t?.find(x => x.type === 'mdia');
    const m = mdia && boxes(b, mdia.start, mdia.end);
    const handler = m?.find(x => x.type === 'hdlr');
    if (!handler || handler.end - handler.start < 12) return false;
    if (b.toString('ascii', handler.start + 8, handler.start + 12) !== 'soun') return false;
    const minf = m?.find(x => x.type === 'minf');
    const minfBoxes = minf && boxes(b, minf.start, minf.end);
    const stbl = minfBoxes?.find(x => x.type === 'stbl');
    const table = stbl && boxes(b, stbl.start, stbl.end);
    const stsd = table?.find(x => x.type === 'stsd');
    if (!stsd || stsd.end - stsd.start < 16 || b.readUInt32BE(stsd.start + 4) < 1) return false;
    const entries = boxes(b, stsd.start + 8, stsd.end);
    const codecs = new Set(['mp4a', 'alac', 'Opus', 'fLaC', 'ac-3', 'ec-3']);
    if (!entries || entries.length !== b.readUInt32BE(stsd.start + 4) || entries.some(x => !codecs.has(x.type))) return false;
    audio = true;
  }
  return audio;
}

type Element = { id: number; start: number; end: number; unknown: boolean };
function element(b: Buffer, p: number, limit: number): Element | null {
  if (p >= limit) return null;
  const first = b[p]!;
  let ilen = 1;
  while (ilen <= 4 && !(first & (0x80 >> (ilen - 1)))) ilen++;
  if (ilen > 4 || p + ilen >= limit) return null;
  let id = 0;
  for (let i = 0; i < ilen; i++) id = id * 256 + b[p + i]!;
  p += ilen;
  const sf = b[p]!;
  let slen = 1;
  while (slen <= 8 && !(sf & (0x80 >> (slen - 1)))) slen++;
  if (slen > 8 || p + slen > limit) return null;
  let size = BigInt(sf & (0xff >> slen));
  for (let i = 1; i < slen; i++) size = size * 256n + BigInt(b[p + i]!);
  const unknown = size === (1n << BigInt(7 * slen)) - 1n;
  const start = p + slen;
  if (!unknown && size > BigInt(limit - start)) return null;
  return { id, start, end: unknown ? limit : start + Number(size), unknown };
}
function webm(b: Buffer): boolean {
  const header = element(b, 0, b.length);
  if (!header || header.id !== 0x1a45dfa3 || header.unknown) return false;
  let doc = false;
  for (let p = header.start; p < header.end;) {
    const e = element(b, p, header.end);
    if (!e || e.unknown) return false;
    if (e.id === 0x4282) doc = b.toString('ascii', e.start, e.end) === 'webm';
    p = e.end;
  }
  const segment = element(b, header.end, b.length);
  if (!doc || !segment || segment.id !== 0x18538067 || segment.end !== b.length) return false;
  let audio = false;
  let media = false;
  let p = segment.start;
  let loops = 0;
  while (p < segment.end) {
    if (++loops > 100000) return false;
    const e = element(b, p, segment.end);
    if (!e) return false;
    if (e.id === 0x1654ae6b && !e.unknown) {
      let t = e.start;
      while (t < e.end) {
        const entry = element(b, t, e.end);
        if (!entry || entry.unknown) return false;
        if (entry.id === 0xae) {
          let type = -1;
          let codec = '';
          for (let q = entry.start; q < entry.end;) {
            const field = element(b, q, entry.end);
            if (!field || field.unknown) return false;
            if (field.id === 0x83 && field.end - field.start === 1) type = b[field.start]!;
            if (field.id === 0x86) codec = b.toString('ascii', field.start, field.end);
            q = field.end;
          }
          if (type !== 2 || !['A_OPUS', 'A_VORBIS'].includes(codec)) return false;
          audio = true;
        }
        t = entry.end;
      }
    }
    if (e.id === 0x1f43b675) {
      let childPos = e.start;
      while (childPos < e.end) {
        const child = element(b, childPos, e.end);
        if (!child) return false;
        // Cluster aberto termina onde começa outro elemento do Segment, que também pode ser aberto.
        if (e.unknown && [0x1f43b675, 0x1654ae6b, 0x1549a966, 0x1c53bb6b, 0x114d9b74].includes(child.id)) break;
        if (child.unknown) return false;
        if ((child.id === 0xa3 || child.id === 0xa0) && child.end > child.start) media = true;
        childPos = child.end;
      }
      p = childPos;
    } else if (e.unknown) {
      return false;
    } else p = e.end;
  }
  return audio && media;
}

export function validAudio(buffer: Buffer, extension: string): boolean {
  if (extension === '.ogg') return ogg(buffer);
  if (extension === '.m4a') return m4a(buffer);
  if (extension === '.webm') return webm(buffer);
  return false;
}
