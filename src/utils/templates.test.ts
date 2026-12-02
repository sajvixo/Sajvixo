import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SLIDESHOW_TEMPLATES,
  applySlideshowTemplate,
  getSlideshowTemplate,
} from './templates';
import type { SlideItem } from '../types/workspace';

test('all 6 built-in creative templates exist and apply cleanly', () => {
  assert.equal(SLIDESHOW_TEMPLATES.length, 6);

  const sampleSlides: SlideItem[] = [
    {
      id: '1',
      fileId: 'f1',
      name: 'courtyard-golden-hour.jpg',
      url: 'blob:1',
      duration: 3,
      transition: 'fade',
    },
    {
      id: '2',
      fileId: 'f2',
      name: 'ceramic_vessel.jpg',
      url: 'blob:2',
      duration: 3,
      transition: 'fade',
    },
  ];

  const reel = applySlideshowTemplate(sampleSlides, 'instagram-reel');
  assert.equal(reel.template.aspectRatio, '9:16');
  assert.equal(reel.slides[0].duration, 2.4);
  assert.equal(reel.slides[0].transition, 'slide');
  assert.equal(reel.slides[1].transition, 'zoom');

  const wedding = getSlideshowTemplate('elegant-wedding');
  assert.equal(wedding.frameStyle, 'gold-hairline');
  assert.equal(wedding.defaultDuration, 5.5);
});
