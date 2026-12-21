import { crc32, deflateSync } from 'node:zlib';
import { must } from './editions.mjs';

// Keep install icons on the city origin. The default calendar is rendered
// directly into the organizer's selected color, including for older events.
function integer(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function chunk(name, pixels) {
  const body = Buffer.concat([Buffer.from(name), pixels]);
  return Buffer.concat([integer(pixels.length), body, integer(crc32(body))]);
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
export function checkedIcon(data) {
  if (data === '') return '';
  must(typeof data === 'string' && data.length <= 96000, 413, 'Choose a simpler app icon.');
  const png = Buffer.from(data, 'base64');
  must(png.length >= 50 && png.toString('base64') === data && png.subarray(0, 8).equals(signature) &&
    png.toString('ascii', 12, 16) === 'IHDR' && png.readUInt32BE(16) === 512 && png.readUInt32BE(20) === 512 &&
    png.toString('ascii', png.length - 8, png.length - 4) === 'IEND', 400, 'Choose a square PNG app icon.');
  return data;
}

export function appIcon(settings) {
  if (settings.icon) return Buffer.from(settings.icon, 'base64');
  const color = Buffer.from(settings.color.slice(1), 'hex');
  const side = 512;
  const data = Buffer.alloc((3 * side + 1) * side);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const page = x > 92 && x < 420 && y > 116 && y < 404;
      const mark = (Math.abs(x - 174) < 16 || Math.abs(x - 338) < 16) && y > 80 && y < 152;
      const frame = page && (x < 124 || x >= 388 || y < 196 || y >= 372);
      const dots = page && ((x - 152 + 80) % 80 < 46 && x >= 152 && x < 360) &&
        ((y > 228 && y < 274) || (y > 300 && y < 346));
      const offset = y * (3 * side + 1) + x * 3 + 1;
      if (frame || mark || dots) data.fill(255, offset, offset + 3);
      else color.copy(data, offset);
    }
  }
  const header = Buffer.concat([integer(side), integer(side), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))]);
}
