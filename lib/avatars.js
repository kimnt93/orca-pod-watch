// Bot avatars are 512px PNG files of several hundred KB beside each bot.json. They are shrunk
// here so the page gets a few KB each. Anything this reader does not handle falls back to initials.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_FILE = 4 * 1024 * 1024;
const MAX_SIDE = 2048;
const SIZE = 64;

function readPng(file) {
  if (!file.subarray(0, 8).equals(SIGNATURE)) return null;
  let header = null;
  let palette = null;
  let alphas = null;
  const data = [];
  for (let at = 8; at + 8 <= file.length;) {
    const length = file.readUInt32BE(at);
    const type = file.toString('latin1', at + 4, at + 8);
    const body = file.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') header = body;
    else if (type === 'PLTE') palette = body;
    else if (type === 'tRNS') alphas = body;
    else if (type === 'IDAT') data.push(body);
    at += 12 + length;
  }
  if (!header || !data.length) return null;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const indexed = header[9] === 3;
  const channels = { 2: 3, 3: 1, 6: 4 }[header[9]];
  // 8-bit RGB, RGBA or palette, not interlaced.
  if (header[8] !== 8 || !channels || header[12] !== 0 || (indexed && !palette)) return null;
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) return null;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) return null;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y ? pixels[(y - 1) * stride + x] : 0;
      const corner = y && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        predicted = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x] + predicted) & 255;
    }
  }
  if (!indexed) return { width, height, channels, pixels };
  const colours = Buffer.alloc(width * height * 4);
  pixels.forEach((entry, i) => {
    palette.copy(colours, i * 4, entry * 3, entry * 3 + 3);
    colours[i * 4 + 3] = alphas?.[entry] ?? 255;
  });
  return { width, height, channels: 4, pixels: colours };
}

function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

export function shrinkPng(file, size = SIZE) {
  const image = readPng(file);
  if (!image) return null;
  const { width, height, channels, pixels } = image;
  const out = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const top = Math.floor((y * height) / size);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * height) / size));
    for (let x = 0; x < size; x += 1) {
      const from = Math.floor((x * width) / size);
      const to = Math.max(from + 1, Math.floor(((x + 1) * width) / size));
      const sum = [0, 0, 0, 0];
      for (let sy = top; sy < bottom; sy += 1) {
        for (let sx = from; sx < to; sx += 1) {
          const at = (sy * width + sx) * channels;
          const alpha = channels === 4 ? pixels[at + 3] : 255;
          for (let c = 0; c < 3; c += 1) sum[c] += pixels[at + c] * alpha;
          sum[3] += alpha;
        }
      }
      const target = y * (size * 4 + 1) + 1 + x * 4;
      for (let c = 0; c < 3; c += 1) out[target + c] = sum[3] ? Math.round(sum[c] / sum[3]) : 0;
      out[target + 3] = Math.round(sum[3] / ((bottom - top) * (to - from)));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(out)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function createAvatars({ dir = join(homedir(), '.orca', 'bots') } = {}) {
  const cache = new Map();

  // Keyed by the bot id in bot.json, which is the id `bot list` gives.
  return function avatars() {
    const out = {};
    let names;
    try {
      names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return out;
    }
    for (const { name } of names) {
      try {
        const { id } = JSON.parse(readFileSync(join(dir, name, 'bot.json'), 'utf8'));
        const path = join(dir, name, 'avatar.png');
        const info = statSync(path);
        if (typeof id !== 'string' || !info.isFile() || info.size > MAX_FILE) continue;
        let hit = cache.get(path);
        if (!hit || hit.mtime !== info.mtimeMs) {
          const small = shrinkPng(readFileSync(path));
          hit = { mtime: info.mtimeMs, url: small && `data:image/png;base64,${small.toString('base64')}` };
          cache.set(path, hit);
        }
        if (hit.url) out[`bot:${id}`] = hit.url;
      } catch {
        // No avatar, or one that cannot be read: the page draws initials.
      }
    }
    return out;
  };
}
