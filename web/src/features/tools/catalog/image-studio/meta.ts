import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'image-studio',
  category: 'media',
  order: 240,
  icon: 'image',
  badge: 'EXIF · WebP',
  load: () => import('./Tool.svelte'),
};
