/**
 * Zero-dependency JPEG EXIF capture-date parser and camera filename timestamp detector.
 * Runs safely in both Web Workers and Node.js with strict bounds checking.
 */

function parseExifDateString(raw: string): number | null {
  // Standard EXIF format: "YYYY:MM:DD HH:MM:SS"
  const match = raw.match(/(\d{4})[:\-](\d{2})[:\-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);

  if (
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const ts = Date.UTC(year, month - 1, day, hour, minute, second);
  return Number.isFinite(ts) ? ts : null;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || length <= 0 || offset + length > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < length; i++) {
    const code = bytes[offset + i];
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out;
}

function readIfdString(
  view: DataView,
  bytes: Uint8Array,
  tiffStart: number,
  entryOffset: number,
  count: number,
  littleEndian: boolean
): string {
  if (count <= 4) {
    return readAscii(bytes, entryOffset + 8, count);
  }
  if (entryOffset + 12 > bytes.byteLength) return '';
  const relOffset = view.getUint32(entryOffset + 8, littleEndian);
  return readAscii(bytes, tiffStart + relOffset, Math.min(count, 32));
}

function scanIfdForDates(
  view: DataView,
  bytes: Uint8Array,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean
): {
  dateTimeOriginal: number | null;
  createDate: number | null;
  modifyDate: number | null;
  exifIfdOffset: number | null;
} {
  const result = {
    dateTimeOriginal: null as number | null,
    createDate: null as number | null,
    modifyDate: null as number | null,
    exifIfdOffset: null as number | null,
  };

  const start = tiffStart + ifdOffset;
  if (start < tiffStart || start + 2 > bytes.byteLength) return result;
  const entryCount = view.getUint16(start, littleEndian);
  if (entryCount > 256) return result;

  for (let i = 0; i < entryCount; i++) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > bytes.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    const type = view.getUint16(entryOffset + 2, littleEndian);
    const count = view.getUint32(entryOffset + 4, littleEndian);

    if (tag === 0x8769 && (type === 4 || type === 3)) {
      const subOffset =
        type === 4
          ? view.getUint32(entryOffset + 8, littleEndian)
          : view.getUint16(entryOffset + 8, littleEndian);
      result.exifIfdOffset = subOffset;
    } else if (type === 2 && count >= 19) {
      if (tag === 0x9003) {
        result.dateTimeOriginal = parseExifDateString(
          readIfdString(view, bytes, tiffStart, entryOffset, count, littleEndian)
        );
      } else if (tag === 0x9004) {
        result.createDate = parseExifDateString(
          readIfdString(view, bytes, tiffStart, entryOffset, count, littleEndian)
        );
      } else if (tag === 0x0132) {
        result.modifyDate = parseExifDateString(
          readIfdString(view, bytes, tiffStart, entryOffset, count, littleEndian)
        );
      }
    }
  }

  return result;
}

/**
 * Extracts EXIF DateTimeOriginal (preferred), CreateDate, or ModifyDate from JPEG bytes.
 * Returns epoch milliseconds (UTC) or null if unavailable/non-JPEG.
 */
export function extractExifCaptureTimestamp(
  bytes: Uint8Array,
  mimeType?: string
): number | null {
  if (bytes.byteLength < 12) return null;
  if (mimeType && mimeType !== 'image/jpeg' && mimeType !== 'image/jpg') {
    return null;
  }
  // Check JPEG SOI marker (0xFF 0xD8)
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  const maxScan = Math.min(bytes.byteLength, 256 * 1024);

  while (offset + 4 <= maxScan) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    offset += 2;

    // Start of scan or end of image
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    if (offset + 2 > bytes.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > bytes.byteLength) break;

    if (marker === 0xe1 && segLen >= 16) {
      // APP1: check "Exif\0\0"
      if (readAscii(bytes, offset + 2, 6) === 'Exif') {
        const tiffStart = offset + 8;
        if (tiffStart + 8 <= bytes.byteLength) {
          const byteOrder = readAscii(bytes, tiffStart, 2);
          const littleEndian = byteOrder === 'II';
          const bigEndian = byteOrder === 'MM';
          if (littleEndian || bigEndian) {
            const magic = view.getUint16(tiffStart + 2, littleEndian);
            if (magic === 42) {
              const firstIfdOffset = view.getUint32(tiffStart + 4, littleEndian);
              const ifd0 = scanIfdForDates(view, bytes, tiffStart, firstIfdOffset, littleEndian);
              if (ifd0.exifIfdOffset !== null) {
                const sub = scanIfdForDates(
                  view,
                  bytes,
                  tiffStart,
                  ifd0.exifIfdOffset,
                  littleEndian
                );
                if (sub.dateTimeOriginal !== null) return sub.dateTimeOriginal;
                if (sub.createDate !== null) return sub.createDate;
              }
              if (ifd0.dateTimeOriginal !== null) return ifd0.dateTimeOriginal;
              if (ifd0.createDate !== null) return ifd0.createDate;
              if (ifd0.modifyDate !== null) return ifd0.modifyDate;
            }
          }
        }
      }
    }

    offset += segLen;
  }

  return null;
}

/**
 * Extracts a calendar date/time embedded in common camera/smartphone filenames:
 * e.g. IMG_20250412_183045.jpg, PXL_20250412_183045123.jpg, 2025-04-12_18-30-45.png, 2025-04-12.jpg.
 */
export function parseDateFromFilename(filename: string): number | null {
  // Compact YYYYMMDD[_-]HHMMSS
  const compactDateTime = filename.match(
    /(?:^|[^\d])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[_\-T ]([01]\d|2[0-3])([0-5]\d)([0-5]\d)(?:[^\d]|$)/
  );
  if (compactDateTime) {
    return Date.UTC(
      Number(compactDateTime[1]),
      Number(compactDateTime[2]) - 1,
      Number(compactDateTime[3]),
      Number(compactDateTime[4]),
      Number(compactDateTime[5]),
      Number(compactDateTime[6])
    );
  }

  // Separated YYYY-MM-DD[ _T]HH[:.-]MM[:.-]SS
  const sepDateTime = filename.match(
    /(?:^|[^\d])((?:19|20)\d{2})[\-._](0[1-9]|1[0-2])[\-._](0[1-9]|[12]\d|3[01])[ _\-T]([01]\d|2[0-3])[:.\-]([0-5]\d)(?:[:.\-]([0-5]\d))?(?:[^\d]|$)/
  );
  if (sepDateTime) {
    return Date.UTC(
      Number(sepDateTime[1]),
      Number(sepDateTime[2]) - 1,
      Number(sepDateTime[3]),
      Number(sepDateTime[4]),
      Number(sepDateTime[5]),
      Number(sepDateTime[6] ?? 0)
    );
  }

  // Separated date-only YYYY-MM-DD
  const sepDate = filename.match(
    /(?:^|[^\d])((?:19|20)\d{2})[\-._](0[1-9]|1[0-2])[\-._](0[1-9]|[12]\d|3[01])(?:[^\d]|$)/
  );
  if (sepDate) {
    return Date.UTC(Number(sepDate[1]), Number(sepDate[2]) - 1, Number(sepDate[3]));
  }

  // Compact date-only YYYYMMDD (only if preceded by common prefix or boundary)
  const compactDate = filename.match(
    /(?:^|[_\- ])((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:$|[_\- .])/
  );
  if (compactDate) {
    return Date.UTC(Number(compactDate[1]), Number(compactDate[2]) - 1, Number(compactDate[3]));
  }

  return null;
}
