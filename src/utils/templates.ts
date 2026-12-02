import type {
  SlideItem,
  SlideshowTemplate,
  SlideshowTemplateId,
} from '../types/workspace';

export const SLIDESHOW_TEMPLATES: SlideshowTemplate[] = [
  {
    id: 'cinematic-memories',
    name: 'Cinematic Memories',
    description: 'Widescreen framing with slow zoom motion and gentle fade pacing.',
    aspectRatio: '16:9',
    defaultDuration: 5,
    transitions: ['zoom', 'fade', 'dissolve'],
    frameStyle: 'cinematic',
    showCaptions: false,
  },
  {
    id: 'minimal-gallery',
    name: 'Minimal Gallery',
    description: 'Archival mat framing with poised dissolve and fade transitions.',
    aspectRatio: '1:1',
    defaultDuration: 4.5,
    transitions: ['fade', 'dissolve'],
    frameStyle: 'matte',
    showCaptions: true,
  },
  {
    id: 'travel-diary',
    name: 'Travel Diary',
    description: 'Energetic landscape story combining slide motion and zoom cuts.',
    aspectRatio: '16:9',
    defaultDuration: 3.5,
    transitions: ['slide', 'zoom', 'dissolve'],
    frameStyle: 'clean',
    showCaptions: true,
  },
  {
    id: 'photo-story',
    name: 'Photo Story',
    description: 'Balanced square editorial narrative with crisp captions.',
    aspectRatio: '1:1',
    defaultDuration: 4,
    transitions: ['dissolve', 'fade'],
    frameStyle: 'matte',
    showCaptions: true,
  },
  {
    id: 'instagram-reel',
    name: 'Instagram Reel',
    description: 'Vertical 9:16 social cut with brisk 2.4s rhythm and slide motion.',
    aspectRatio: '9:16',
    defaultDuration: 2.4,
    transitions: ['slide', 'zoom'],
    frameStyle: 'clean',
    showCaptions: false,
  },
  {
    id: 'elegant-wedding',
    name: 'Elegant Wedding',
    description: 'Soft antique gold hairline framing with lingering 5.5s fades.',
    aspectRatio: '16:9',
    defaultDuration: 5.5,
    transitions: ['fade', 'dissolve'],
    frameStyle: 'gold-hairline',
    showCaptions: false,
  },
];

export function getSlideshowTemplate(id: SlideshowTemplateId): SlideshowTemplate {
  return SLIDESHOW_TEMPLATES.find((t) => t.id === id) ?? SLIDESHOW_TEMPLATES[0];
}

export function applySlideshowTemplate(
  slides: SlideItem[],
  templateId: SlideshowTemplateId
): { slides: SlideItem[]; template: SlideshowTemplate } {
  const template = getSlideshowTemplate(templateId);
  const updated = slides.map((slide, index) => ({
    ...slide,
    duration: template.defaultDuration,
    transition: template.transitions[index % template.transitions.length],
    caption:
      slide.caption ??
      slide.name.replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' '),
  }));

  return { slides: updated, template };
}
