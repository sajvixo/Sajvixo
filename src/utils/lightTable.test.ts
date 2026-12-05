import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  buildCurvedPathSvg,
  computeCameraPoseAtProgress,
  computeLightTableLayout,
  type LightTableCard,
} from './lightTable';

test('computeLightTableLayout generates deterministic bounded cards across scatter, proof, and pile presets', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const scatter1 = computeLightTableLayout(ids, 'scatter', { a: 'Opening bloom' });
  const scatter2 = computeLightTableLayout(ids, 'scatter', { a: 'Opening bloom' });
  assert.deepEqual(scatter1, scatter2);
  assert.equal(scatter1[0].note, 'Opening bloom');

  for (const card of scatter1) {
    assert.ok(card.x > 0 && card.x < BOARD_WIDTH);
    assert.ok(card.y > 0 && card.y < BOARD_HEIGHT);
  }

  const proof = computeLightTableLayout(ids, 'proof');
  assert.ok(proof.every((c) => c.rotation === 0));

  const pile = computeLightTableLayout(ids, 'pile');
  const maxDistFromCenter = Math.max(
    ...pile.map((c) => Math.hypot(c.x - BOARD_WIDTH / 2, c.y - BOARD_HEIGHT / 2))
  );
  assert.ok(maxDistFromCenter < 120, `Pile should stay tightly clustered, got ${maxDistFromCenter}`);
});

test('computeCameraPoseAtProgress holds on stops and smoothly lifts between distant prints', () => {
  const c1: LightTableCard = { fileId: 'p1', x: 250, y: 260, rotation: -4, scale: 1, zIndex: 1, note: '' };
  const c2: LightTableCard = { fileId: 'p2', x: 1320, y: 760, rotation: 5, scale: 1, zIndex: 2, note: '' };
  const map = new Map([
    ['p1', c1],
    ['p2', c2],
  ]);

  const start = computeCameraPoseAtProgress(['p1', 'p2'], map, 0);
  assert.equal(start.centerX, 250);
  assert.equal(start.centerY, 260);
  assert.equal(start.activeStopIndex, 0);
  assert.equal(start.isHolding, true);

  const mid = computeCameraPoseAtProgress(['p1', 'p2'], map, 0.5);
  assert.ok(mid.centerX > 400 && mid.centerX < 1150, `Expected mid X between stops, got ${mid.centerX}`);
  assert.ok(mid.zoom < start.zoom, `Expected gentle aerial zoom-out mid-glide (${mid.zoom} < ${start.zoom})`);
  assert.equal(mid.isHolding, false);

  const end = computeCameraPoseAtProgress(['p1', 'p2'], map, 1);
  assert.equal(end.centerX, 1320);
  assert.equal(end.centerY, 760);
  assert.equal(end.activeStopIndex, 1);
});

test('buildCurvedPathSvg emits quadratic Bezier segments linking ordered prints', () => {
  const map = new Map<string, LightTableCard>([
    ['p1', { fileId: 'p1', x: 100, y: 100, rotation: 0, scale: 1, zIndex: 1, note: '' }],
    ['p2', { fileId: 'p2', x: 500, y: 200, rotation: 0, scale: 1, zIndex: 2, note: '' }],
    ['p3', { fileId: 'p3', x: 900, y: 600, rotation: 0, scale: 1, zIndex: 3, note: '' }],
  ]);
  const svg = buildCurvedPathSvg(['p1', 'p2', 'p3'], map);
  assert.ok(svg.startsWith('M 100 100'));
  assert.equal((svg.match(/ Q /g) || []).length, 2);
});
