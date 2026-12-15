import { describe, expect, it } from 'vitest';
import { encodePng } from '../../src/server/png.js';
import { decodeServicePng } from '../png.js';

describe('PNG encoding', () => {
  it('round-trips every byte of an RGB image losslessly', async () => {
    const width = 37;
    const height = 5;
    const rgb = Buffer.from(Array.from({ length: width * height * 3 }, (_, index) => (index * 89 + 7) % 256));
    const png = await encodePng(rgb, width, height);
    const decoded = decodeServicePng(png);
    expect({ width: decoded.width, height: decoded.height }).toEqual({ width, height });
    expect(decoded.rgb.equals(rgb)).toBe(true);
  });

  it('refuses pixels that do not match the size', async () => {
    await expect(encodePng(Buffer.alloc(10), 2, 2)).rejects.toThrow('do not match');
  });
});
