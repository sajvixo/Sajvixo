import { zipSync, strToU8 } from 'fflate';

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
    '4 0 obj << /Length 228 >> stream',
    'BT /F1 20 Tf 72 700 Td (SAJVIXO Atelier Monograph 2026) Tj ET',
    'BT /F1 12 Tf 72 664 Td (Curated architectural studies, ceramic vessels, and botanical light.) Tj ET',
    'BT /F1 11 Tf 72 636 Td (Unpack, inspect, organize, and compose editorial sequences locally.) Tj ET',
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'xref',
    '0 6',
    '0000000000 65535 f ',
    '0000000009 00000 n ',
    '0000000058 00000 n ',
    '0000000115 00000 n ',
    '0000000241 00000 n ',
    '0000000521 00000 n ',
    'trailer << /Size 6 /Root 1 0 R >>',
    'startxref',
    '590',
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
 * Generates a real multi-folder .zip File in memory containing real images,
 * structured JSON, editorial text, a valid PDF catalogue sheet, and a PCM WAV audio track,
 * so users can test the real ZIP extraction worker in one click.
 */
export async function createSampleCreativeZip(): Promise<File> {
  const [atelierBytes, courtyardBytes, ceramicBytes, botanicalBytes] = await Promise.all([
    fetchAssetBytes('/src/assets/images/hero_atelier_workspace_1796193348142.jpg'),
    fetchAssetBytes('/src/assets/images/sample_arch_courtyard_1796193347038.jpg'),
    fetchAssetBytes('/src/assets/images/sample_ceramic_stilllife_1796193349184.jpg'),
    fetchAssetBytes('/src/assets/images/sample_botanical_glass_1796193348526.jpg'),
  ]);

  const notesText = `SAJVIXO ATELIER ARCHIVE — AUTUMN MONOGRAPH

Curated Set Summary
-------------------
01. Courtyard Study (Golden Hour Limestone)
02. Ceramic Plinth Vessel (Diffused North Light)
03. Smoked Amber Botanical Still Life
04. Studio Workspace Overview

Workflow Tip:
Select the four photographs in the "photography" folders and click "Send to Slideshow" to compose an editorial reel with Magic Arrange.
`;

  const manifestJson = JSON.stringify(
    {
      collection: 'Atelier Monograph 2026',
      location: 'Mediterranean Limestone Studio',
      aspectRatiosIncluded: ['16:9', '4:3', '3:4', '1:1'],
      recommendedSequence: [
        'studio-workspace.jpg',
        'courtyard-golden-hour.jpg',
        'travertine-ceramic.jpg',
        'amber-botanical.jpg',
      ],
      audioTrack: 'warm-ambient-chord.wav',
    },
    null,
    2
  );

  const zipBytes = zipSync({
    'atelier-monograph/photography/architecture/courtyard-golden-hour.jpg': courtyardBytes,
    'atelier-monograph/photography/still-life/travertine-ceramic.jpg': ceramicBytes,
    'atelier-monograph/photography/botanical/amber-botanical.jpg': botanicalBytes,
    'atelier-monograph/photography/studio/studio-workspace.jpg': atelierBytes,
    'atelier-monograph/notes/curatorial-notes.txt': strToU8(notesText),
    'atelier-monograph/notes/manifest.json': strToU8(manifestJson),
    'atelier-monograph/audio/warm-ambient-chord.wav': createWarmAmbientWavBytes(4),
    'atelier-monograph/press-kit/atelier-catalogue.pdf': createMinimalCataloguePdfBytes(),
  });

  const copied = new Uint8Array(zipBytes.byteLength);
  copied.set(zipBytes);
  return new File([copied.buffer], 'sajvixo-atelier-sample.zip', {
    type: 'application/zip',
  });
}
