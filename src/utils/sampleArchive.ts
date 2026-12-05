import { zipSync, strToU8, type Zippable } from 'fflate';

function createWarmAmbientWavBytes(durationSec = 4): Uint8Array {
  const sampleRate = 22050;
  const numSamples = sampleRate * durationSec;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Warm major ninth pad chord (C4, E4, G4, D5) with soft fade in/out
  const freqs = [261.63, 329.63, 392.0, 587.33];
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envIn = Math.min(1, t / 0.8);
    const envOut = Math.min(1, (durationSec - t) / 1.0);
    const env = envIn * envOut;
    let sample = 0;
    for (const f of freqs) {
      sample += Math.sin(2 * Math.PI * f * t);
    }
    sample = (sample / freqs.length) * 0.35 * env;
    view.setInt16(44 + i * 2, Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), true);
  }

  return new Uint8Array(buffer);
}

function createMinimalCataloguePdfBytes(): Uint8Array {
  const textContent = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    '4 0 obj << /Length 244 >> stream',
    'BT /F1 20 Tf 72 700 Td (SAJVIXO Botanical & Atelier Monograph 2026) Tj ET',
    'BT /F1 12 Tf 72 664 Td (10 curated garden macros, twilight flora, and architectural studies.) Tj ET',
    'BT /F1 11 Tf 72 636 Td (Unpack, preview thumbnails, enhance, and compose offline slideshows.) Tj ET',
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'xref',
    '0 6',
    '0000000000 65535 f ',
    '0000000009 00000 n ',
    '0000000058 00000 n ',
    '0000000115 00000 n ',
    '0000000241 00000 n ',
    '0000000537 00000 n ',
    'trailer << /Size 6 /Root 1 0 R >>',
    'startxref',
    '606',
    '%%EOF',
  ].join('\n');
  return strToU8(textContent);
}

async function fetchAssetBytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Could not load sample asset: ${url}`);
  }
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Generates a rich multi-folder .zip File in memory containing 10 vibrant botanical
 * and editorial photographs with staggered capture timestamps, structured JSON,
 * curatorial notes, a PDF catalogue sheet, and a PCM WAV ambient track.
 */
export async function createSampleCreativeZip(): Promise<File> {
  const [
    crimsonRoseBytes,
    orangeGerberaBytes,
    goldenHibiscusBytes,
    stripedRoseBytes,
    bougainvilleaBytes,
    indigoPansyBytes,
    atelierBytes,
    courtyardBytes,
    ceramicBytes,
    botanicalBytes,
  ] = await Promise.all([
    fetchAssetBytes('/src/assets/images/sample_crimson_rose_1796438856490.jpg'),
    fetchAssetBytes('/src/assets/images/sample_orange_gerbera_1796438856949.jpg'),
    fetchAssetBytes('/src/assets/images/sample_golden_hibiscus_1796438858589.jpg'),
    fetchAssetBytes('/src/assets/images/sample_striped_rose_1796438859567.jpg'),
    fetchAssetBytes('/src/assets/images/sample_twilight_bougainvillea_1796438860010.jpg'),
    fetchAssetBytes('/src/assets/images/sample_indigo_pansy_1796438861811.jpg'),
    fetchAssetBytes('/src/assets/images/hero_atelier_workspace_1796193348142.jpg'),
    fetchAssetBytes('/src/assets/images/sample_arch_courtyard_1796193347038.jpg'),
    fetchAssetBytes('/src/assets/images/sample_ceramic_stilllife_1796193349184.jpg'),
    fetchAssetBytes('/src/assets/images/sample_botanical_glass_1796193348526.jpg'),
  ]);

  const notesText = `SAJVIXO BOTANICAL & ATELIER ARCHIVE — 2026 EDITION

Curated Set Summary (10 Photographs)
------------------------------------
Garden Macros & Twilight Flora
01. crimson-rose_2026-03-01.jpg           — Deep velvet crimson rose (1:1)
02. orange-gerbera_2026-03-01.jpg         — Tangerine gerbera macro (1:1)
03. striped-rose_2026-03-02.jpg           — Variegated crimson & cream rose (3:4)
04. golden-hibiscus_2026-03-02.jpg        — Golden hibiscus with ruby throat (4:3)
05. indigo-pansy_2026-03-03.jpg           — Royal indigo velvet pansy (4:3)
06. twilight-bougainvillea_2026-03-04.jpg — Dusk magenta bougainvillea (16:9)

Atelier Studies
07. courtyard-golden-hour_2026-03-05.jpg
08. travertine-ceramic_2026-03-05.jpg
09. amber-botanical_2026-03-06.jpg
10. studio-workspace_2026-03-06.jpg

Workflow Tip:
Select the photographs and click "Slideshow" to test Magic Arrange across
Smart Auto, Sort by Date, Sort by File Name, and Visual Rhythm modes.
`;

  const manifestJson = JSON.stringify(
    {
      collection: 'Botanical & Atelier Monograph 2026',
      photoCount: 10,
      aspectRatiosIncluded: ['16:9', '4:3', '3:4', '1:1'],
      folders: [
        'botanical-blooms/roses',
        'botanical-blooms/garden',
        'botanical-blooms/twilight',
        'atelier-studies',
      ],
      audioTrack: 'warm-ambient-chord.wav',
    },
    null,
    2
  );

  // Store pre-compressed JPEG photos with level: 0 (store) for faster bundling & extraction,
  // and assign realistic staggered mtime dates so Magic Arrange date sorting works richly.
  const entries: Zippable = {
    'botanical-monograph/botanical-blooms/garden/golden-hibiscus_2026-03-02.jpg': [
      goldenHibiscusBytes,
      { level: 0, mtime: new Date('2026-03-02T16:30:12Z') },
    ],
    'botanical-monograph/botanical-blooms/roses/crimson-rose_2026-03-01.jpg': [
      crimsonRoseBytes,
      { level: 0, mtime: new Date('2026-03-01T08:15:00Z') },
    ],
    'botanical-monograph/botanical-blooms/twilight/twilight-bougainvillea_2026-03-04.jpg': [
      bougainvilleaBytes,
      { level: 0, mtime: new Date('2026-03-04T18:12:30Z') },
    ],
    'botanical-monograph/botanical-blooms/garden/orange-gerbera_2026-03-01.jpg': [
      orangeGerberaBytes,
      { level: 0, mtime: new Date('2026-03-01T14:22:10Z') },
    ],
    'botanical-monograph/botanical-blooms/roses/striped-rose_2026-03-02.jpg': [
      stripedRoseBytes,
      { level: 0, mtime: new Date('2026-03-02T09:10:45Z') },
    ],
    'botanical-monograph/botanical-blooms/garden/indigo-pansy_2026-03-03.jpg': [
      indigoPansyBytes,
      { level: 0, mtime: new Date('2026-03-03T10:45:00Z') },
    ],
    'botanical-monograph/atelier-studies/courtyard-golden-hour_2026-03-05.jpg': [
      courtyardBytes,
      { level: 0, mtime: new Date('2026-03-05T09:15:00Z') },
    ],
    'botanical-monograph/atelier-studies/travertine-ceramic_2026-03-05.jpg': [
      ceramicBytes,
      { level: 0, mtime: new Date('2026-03-05T11:20:00Z') },
    ],
    'botanical-monograph/atelier-studies/amber-botanical_2026-03-06.jpg': [
      botanicalBytes,
      { level: 0, mtime: new Date('2026-03-06T15:05:00Z') },
    ],
    'botanical-monograph/atelier-studies/studio-workspace_2026-03-06.jpg': [
      atelierBytes,
      { level: 0, mtime: new Date('2026-03-06T17:40:00Z') },
    ],
    'botanical-monograph/notes/curatorial-notes.txt': [
      strToU8(notesText),
      { mtime: new Date('2026-03-06T18:00:00Z') },
    ],
    'botanical-monograph/notes/manifest.json': [
      strToU8(manifestJson),
      { mtime: new Date('2026-03-06T18:05:00Z') },
    ],
    'botanical-monograph/audio/warm-ambient-chord.wav': [
      createWarmAmbientWavBytes(4),
      { mtime: new Date('2026-03-06T18:10:00Z') },
    ],
    'botanical-monograph/press-kit/botanical-catalogue.pdf': [
      createMinimalCataloguePdfBytes(),
      { mtime: new Date('2026-03-06T18:15:00Z') },
    ],
  };

  const zipBytes = zipSync(entries);
  const copied = new Uint8Array(zipBytes.byteLength);
  copied.set(zipBytes);
  return new File([copied.buffer], 'botanical-monograph.zip', {
    type: 'application/zip',
  });
}
