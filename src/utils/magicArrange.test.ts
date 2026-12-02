import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTotalSlideshowDuration,
  formatDurationClock,
  magicArrangeSlides,
} from './magicArrange';
import type { SlideItem } from '../types/workspace';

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

test('slideshow duration helpers compute totals and clock strings', () => {
  const slides: SlideItem[] = [
    { id: '1', fileId: '1', name: 'a', url: 'u', duration: 4.5, transition: 'fade' },
    { id: '2', fileId: '2', name: 'b', url: 'u', duration: 3.5, transition: 'zoom' },
  ];
  assert.equal(computeTotalSlideshowDuration(slides), 8);
  assert.equal(formatDurationClock(65), '1:05');
  assert.equal(formatDurationClock(0), '0:00');
});
