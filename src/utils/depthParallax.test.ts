import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDepthHeatmapRgba, computeFocusDepthMap } from './depthParallax';

test('computeFocusDepthMap assigns higher depth to sharp vibrant center over soft dark bokeh border', () => {
  const width = 48;
  const height = 48;
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const dx = x - width / 2;
      const dy = y - height / 2;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 11) {
        // High-frequency crisp crimson/gold flower-like petals
        const checker = ((x + y) % 2 === 0 ? 1 : 0);
        rgba[i] = checker ? 235 : 150;
        rgba[i + 1] = checker ? 70 : 25;
        rgba[i + 2] = checker ? 55 : 30;
      } else {
        // Smooth dark garden bokeh background
        rgba[i] = 28;
        rgba[i + 1] = 36;
        rgba[i + 2] = 26;
      }
      rgba[i + 3] = 255;
    }
  }

  const res = computeFocusDepthMap(rgba, width, height);
  assert.equal(res.data.length, width * height);
  assert.ok(
    res.centerDepth > res.borderDepth + 0.35,
    `Expected centerDepth (${res.centerDepth}) >> borderDepth (${res.borderDepth})`
  );
  assert.ok(res.separation > 0.4, `Expected meaningful separation score, got ${res.separation}`);
});

test('computeFocusDepthMap handles uniform flat frame safely without NaN', () => {
  const width = 16;
  const height = 16;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(120);
  const res = computeFocusDepthMap(rgba, width, height);
  assert.equal(res.data.length, width * height);
  assert.equal(res.data[0], 128);
  assert.equal(res.separation, 0);
});

test('buildDepthHeatmapRgba produces luminous near colors and dark far colors', () => {
  const depth = new Uint8ClampedArray([0, 128, 255]);
  const heatmap = buildDepthHeatmapRgba(depth);
  assert.equal(heatmap.length, 12);
  // Near (255) should be much brighter than far (0)
  assert.ok(heatmap[8] > heatmap[0] + 150);
  assert.equal(heatmap[3], 255);
  assert.equal(heatmap[11], 255);
});
