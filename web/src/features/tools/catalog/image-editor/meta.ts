import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'image-editor',
  category: 'media',
  order: 239,
  icon: 'image',
  badge: 'Canvas · Layers',
  load: () => import('./Tool.svelte'),
};
