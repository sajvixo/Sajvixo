import assert from 'node:assert/strict';
import test from 'node:test';
import { extractExifCaptureTimestamp, parseDateFromFilename } from './exifDate';

function buildMinimalJpegWithExif(dateStr: string, littleEndian: boolean): Uint8Array {
  // Build TIFF block:
  // 0..7: Header ('II'/'MM', 42, IFD0 offset = 8)
  // 8..21: IFD0 (1 entry: tag 0x8769 ExifIFD pointing to 26, next IFD = 0)
  // 26..39: ExifIFD (1 entry: tag 0x9003 DateTimeOriginal, ASCII count 20, offset 44)
  // 44..63: "YYYY:MM:DD HH:MM:SS\0"
  const tiffLen = 64;
  const app1PayloadLen = 2 + 6 + tiffLen; // segLen field + "Exif\0\0" + tiff
  const out = new Uint8Array(2 + 2 + app1PayloadLen + 2);
  const view = new DataView(out.buffer);

  out[0] = 0xff;
  out[1] = 0xd8; // SOI
  out[2] = 0xff;
  out[3] = 0xe1; // APP1
  view.setUint16(4, app1PayloadLen, false);
  // "Exif\0\0"
  out[6] = 0x45;
  out[7] = 0x78;
  out[8] = 0x69;
  out[9] = 0x66;
  out[10] = 0;
  out[11] = 0;

  const t = 12;
  out[t] = littleEndian ? 0x49 : 0x4d;
  out[t + 1] = littleEndian ? 0x49 : 0x4d;
  view.setUint16(t + 2, 42, littleEndian);
  view.setUint32(t + 4, 8, littleEndian);

  // IFD0 at t + 8
  view.setUint16(t + 8, 1, littleEndian);
  view.setUint16(t + 10, 0x8769, littleEndian); // ExifIFDPointer
  view.setUint16(t + 12, 4, littleEndian); // LONG
  view.setUint32(t + 14, 1, littleEndian);
  view.setUint32(t + 18, 26, littleEndian);
  view.setUint32(t + 22, 0, littleEndian);

  // ExifIFD at t + 26
  view.setUint16(t + 26, 1, littleEndian);
  view.setUint16(t + 28, 0x9003, littleEndian); // DateTimeOriginal
  view.setUint16(t + 30, 2, littleEndian); // ASCII
  view.setUint32(t + 32, 20, littleEndian);
  view.setUint32(t + 36, 44, littleEndian);
  view.setUint32(t + 40, 0, littleEndian);

  for (let i = 0; i < 19 && i < dateStr.length; i++) {
    out[t + 44 + i] = dateStr.charCodeAt(i);
  }
  out[t + 63] = 0;

  // EOI
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

test('extractExifCaptureTimestamp reads little-endian and big-endian JPEG EXIF DateTimeOriginal', () => {
  const expected = Date.UTC(2025, 3, 12, 18, 30, 45);
  const leJpeg = buildMinimalJpegWithExif('2025:04:12 18:30:45', true);
  const beJpeg = buildMinimalJpegWithExif('2025:04:12 18:30:45', false);

  assert.equal(extractExifCaptureTimestamp(leJpeg, 'image/jpeg'), expected);
  assert.equal(extractExifCaptureTimestamp(beJpeg, 'image/jpeg'), expected);
  assert.equal(extractExifCaptureTimestamp(leJpeg, 'image/png'), null);
  assert.equal(extractExifCaptureTimestamp(new Uint8Array([1, 2, 3]), 'image/jpeg'), null);
  assert.equal(extractExifCaptureTimestamp(leJpeg.subarray(0, 18), 'image/jpeg'), null);
});

test('parseDateFromFilename detects common smartphone and camera timestamps', () => {
  assert.equal(
    parseDateFromFilename('IMG_20250412_183045.jpg'),
    Date.UTC(2025, 3, 12, 18, 30, 45)
  );
  assert.equal(
    parseDateFromFilename('Screenshot_2025-07-04_09-15-00.png'),
    Date.UTC(2025, 6, 4, 9, 15, 0)
  );
  assert.equal(
    parseDateFromFilename('atelier-2025-11-22.webp'),
    Date.UTC(2025, 10, 22, 0, 0, 0)
  );
  assert.equal(parseDateFromFilename('courtyard-golden-hour.jpg'), null);
});
