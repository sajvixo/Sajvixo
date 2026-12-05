import assert from 'node:assert/strict';
import test from 'node:test';
import type { SlideItem } from '../types/workspace';
import {
  analyzeAndArrangeSlides,
  assignBalancedTransitions,
  computeTotalSlideshowDuration,
  formatDurationClock,
  magicArrangeSlides,
  naturalCompareFilenames,
} from './magicArrange';

test('magicArrangeSlides preserves all slides and assigns balanced editorial sequence', () => {
  const input: SlideItem[] = [
    {
      id: 's1',
      fileId: 'f1',
      name: 'portrait.jpg',
      url: 'blob:1',
      duration: 3,
      transition: 'fade',
      width: 900,
      height: 1200,
      luminance: 0.2,
    },
    {
      id: 's2',
      fileId: 'f2',
      name: 'wide-courtyard.jpg',
      url: 'blob:2',
      duration: 3,
      transition: 'fade',
      width: 1920,
      height: 1080,
      luminance: 0.85,
    },
    {
      id: 's3',
      fileId: 'f3',
      name: 'square-botanical.jpg',
      url: 'blob:3',
      duration: 3,
      transition: 'fade',
      width: 1080,
      height: 1080,
      luminance: 0.5,
    },
  ];

  const arranged = magicArrangeSlides(input, '16:9');
  assert.equal(arranged.length, 3);
  // Best 16:9 match (wide-courtyard.jpg) should open the sequence with zoom
  assert.equal(arranged[0].id, 's2');
  assert.equal(arranged[0].transition, 'zoom');
  assert.equal(arranged[0].duration, 4.5);
  // Final slide closes with calm fade
  assert.equal(arranged[arranged.length - 1].transition, 'fade');
  assert.equal(arranged[arranged.length - 1].duration, 5.0);

  // Original array remains unmutated
  assert.equal(input[0].id, 's1');
});

test('analyzeAndArrangeSlides sorts by EXIF/filename metadata date and natural filenames', () => {
  const dated: SlideItem[] = [
    {
      id: 'd3',
      fileId: 'f3',
      name: 'sunset.jpg',
      url: 'blob:3',
      duration: 4,
      transition: 'fade',
      capturedAt: Date.UTC(2025, 4, 15, 18, 0, 0),
    },
    {
      id: 'd1',
      fileId: 'f1',
      name: 'morning.jpg',
      url: 'blob:1',
      duration: 4,
      transition: 'fade',
      capturedAt: Date.UTC(2025, 4, 12, 8, 0, 0),
    },
    {
      id: 'd2',
      fileId: 'f2',
      name: 'noon.jpg',
      url: 'blob:2',
      duration: 4,
      transition: 'fade',
      capturedAt: Date.UTC(2025, 4, 13, 12, 0, 0),
    },
  ];

  const smartRes = analyzeAndArrangeSlides(dated, '16:9', { mode: 'smart' });
  assert.deepEqual(
    smartRes.slides.map((s) => s.id),
    ['d1', 'd2', 'd3']
  );
  assert.equal(smartRes.report.detectedBasis, 'exif-date');
  assert.ok(smartRes.report.dateSpanLabel, 'Expected formatted date span');

  const numbered: SlideItem[] = [
    { id: 'n10', fileId: 'f10', name: 'IMG_10.jpg', url: 'blob:10', duration: 3, transition: 'fade' },
    { id: 'n2', fileId: 'f2', name: 'IMG_2.jpg', url: 'blob:2', duration: 3, transition: 'fade' },
    { id: 'n1', fileId: 'f1', name: 'IMG_1.jpg', url: 'blob:1', duration: 3, transition: 'fade' },
  ];
  const byName = analyzeAndArrangeSlides(numbered, '16:9', { mode: 'name' });
  assert.deepEqual(
    byName.slides.map((s) => s.name),
    ['IMG_1.jpg', 'IMG_2.jpg', 'IMG_10.jpg']
  );
  assert.ok(naturalCompareFilenames('shot_2.png', 'shot_11.png') < 0);

  const reversed = analyzeAndArrangeSlides(numbered, '16:9', { mode: 'name', reverse: true });
  assert.deepEqual(
    reversed.slides.map((s) => s.name),
    ['IMG_10.jpg', 'IMG_2.jpg', 'IMG_1.jpg']
  );
});

test('analyzeAndArrangeSlides rearranges only selected subset in-place when selectedIds provided', () => {
  const slides: SlideItem[] = [
    { id: 'pin-start', fileId: '1', name: 'zebra.jpg', url: 'u', duration: 4, transition: 'fade' },
    { id: 'sel-b', fileId: '2', name: 'frame-2.jpg', url: 'u', duration: 4, transition: 'fade' },
    { id: 'pin-mid', fileId: '3', name: 'anchor.jpg', url: 'u', duration: 4, transition: 'fade' },
    { id: 'sel-a', fileId: '4', name: 'frame-1.jpg', url: 'u', duration: 4, transition: 'fade' },
  ];

  const { slides: out, report } = analyzeAndArrangeSlides(slides, '16:9', {
    mode: 'name',
    selectedIds: ['sel-b', 'sel-a'],
  });
  assert.equal(out[0].id, 'pin-start');
  assert.equal(out[1].id, 'sel-a');
  assert.equal(out[2].id, 'pin-mid');
  assert.equal(out[3].id, 'sel-b');
  assert.equal(report.arrangedCount, 2);
});

test('assignBalancedTransitions avoids consecutive duplicates and uses all 4 transitions on longer decks', () => {
  const seq = assignBalancedTransitions(8, 'smart');
  assert.equal(seq.length, 8);
  assert.equal(seq[0], 'zoom');
  assert.equal(seq[seq.length - 1], 'fade');
  for (let i = 1; i < seq.length; i++) {
    assert.notEqual(seq[i], seq[i - 1], `Repeated transition at index ${i}: ${seq[i]}`);
  }
  const unique = new Set(seq);
  assert.equal(unique.size, 4, `Expected all 4 transitions used, got ${Array.from(unique).join(',')}`);
});

test('slideshow duration helpers compute totals and clock strings', () => {
  const slides: SlideItem[] = [
    { id: '1', fileId: '1', name: 'a', url: 'u', duration: 4.5, transition: 'fade' },
    { id: '2', fileId: '2', name: 'b', url: 'u', duration: 3.5, transition: 'zoom' },
  ];
  assert.equal(computeTotalSlideshowDuration(slides), 8);
  assert.equal(formatDurationClock(65), '1:05');
  assert.equal(formatDurationClock(0), '0:00');
});
