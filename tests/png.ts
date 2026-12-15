import { crc32, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Each chunk's type and body, checking its CRC. */
function chunks(png: Buffer): { type: string; body: Buffer }[] {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('Not a PNG.');
  const found: { type: string; body: Buffer }[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (png.readUInt32BE(offset + 8 + length) !== crc32(body, crc32(png.subarray(offset + 4, offset + 8))))
      throw new Error(`Bad ${type} CRC.`);
    found.push({ type, body });
    offset += 12 + length;
  }
  return found;
}

function unfilterSub(filtered: Buffer, width: number, height: number): Buffer {
  const stride = width * 3;
  if (filtered.length !== (stride + 1) * height) throw new Error('Wrong pixel data length.');
  const rgb = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) {
    if (filtered[row * (stride + 1)] !== 1) throw new Error('Expected Sub-filtered rows.');
    for (let x = 0; x < stride; x++) {
      const left = x < 3 ? 0 : rgb[row * stride + x - 3]!;
      rgb[row * stride + x] = (filtered[row * (stride + 1) + 1 + x]! + left) & 0xff;
    }
  }
  return rgb;
}

/** RGB8 pixels of a PNG written by the service's encoder (8-bit RGB, Sub-filtered rows), checking every CRC. */
export function decodeServicePng(png: Buffer): { width: number; height: number; rgb: Buffer } {
  const found = chunks(png);
  const header = found[0];
  if (header?.type !== 'IHDR' || found.at(-1)?.type !== 'IEND') throw new Error('Missing IHDR or IEND.');
  if (header.body[8] !== 8 || header.body[9] !== 2 || header.body[12] !== 0)
    throw new Error('Not 8-bit RGB without interlace.');
  const width = header.body.readUInt32BE(0);
  const height = header.body.readUInt32BE(4);
  const data = Buffer.concat(found.filter(({ type }) => type === 'IDAT').map(({ body }) => body));
  return { width, height, rgb: unfilterSub(inflateSync(data), width, height) };
}
