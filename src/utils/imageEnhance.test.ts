import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canEnhanceWorkspaceImage,
  computeHistogramBounds,
  enhanceRgbaPixels,
} from './imageEnhance.ts';

test('computeHistogramBounds detects washed-out dark dynamic range', () => {
  // 100 pixels mostly between 30 and 90
  const lums = new Uint8Array(100);
  for (let i = 0; i < 100; i++) {
    lums[i] = 30 + (i % 60);
  }
  const bounds = computeHistogramBounds(lums);
  assert.ok(bounds.minLum >= 30 && bounds.minLum <= 35);
  assert.ok(bounds.maxLum >= 85 && bounds.maxLum <= 90);
  assert.ok(bounds.meanLum < 70);
});

test('enhanceRgbaPixels stretches low-contrast dark image without clipping', () => {
  // 4x4 dark, low-contrast grey-blue pixels
  const width = 4;
  const height = 4;
  const src = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    const base = 40 + (i % 4) * 15; // 40..85 range
    src[offset] = base;
    src[offset + 1] = base + 5;
    src[offset + 2] = base + 12;
    src[offset + 3] = 255;
  }

  const out = enhanceRgbaPixels(src, width, height, 'natural');
  assert.equal(out.length, src.length);

  // Min and max spread should expand compared to input 40..85
  let minOut = 255;
  let maxOut = 0;
  for (let i = 0; i < width * height; i++) {
    const r = out[i * 4];
    if (r < minOut) minOut = r;
    if (r > maxOut) maxOut = r;
    assert.equal(out[i * 4 + 3], 255);
  }

  assert.ok(maxOut - minOut > 85 - 40, `Expected wider contrast range, got ${minOut}..${maxOut}`);
});

test('enhanceRgbaPixels applies warmer red/blue balance on warm preset', () => {
  const src = new Uint8ClampedArray([
    100, 100, 100, 255,
    140, 140, 140, 255,
    80, 80, 80, 255,
    120, 120, 120, 255,
  ]);
  const warm = enhanceRgbaPixels(src, 2, 2, 'warm');
  // Red channel should exceed blue channel for neutral grey input under warm preset
  assert.ok(warm[0] > warm[2]);
});

test('canEnhanceWorkspaceImage excludes animated GIFs and vector SVGs', () => {
  assert.equal(canEnhanceWorkspaceImage({ category: 'image', extension: 'jpg' }), true);
  assert.equal(canEnhanceWorkspaceImage({ category: 'image', extension: 'png' }), true);
  assert.equal(canEnhanceWorkspaceImage({ category: 'image', extension: 'webp' }), true);
  assert.equal(canEnhanceWorkspaceImage({ category: 'image', extension: 'gif' }), false);
  assert.equal(canEnhanceWorkspaceImage({ category: 'image', extension: 'svg' }), false);
  assert.equal(canEnhanceWorkspaceImage({ category: 'video', extension: 'mp4' }), false);
});
