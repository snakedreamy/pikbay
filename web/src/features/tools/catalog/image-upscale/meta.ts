import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'image-upscale',
  category: 'media',
  order: 245,
  icon: 'sparkles',
  badge: 'CNN · WebGL2',
  load: () => import('./Tool.svelte'),
};
