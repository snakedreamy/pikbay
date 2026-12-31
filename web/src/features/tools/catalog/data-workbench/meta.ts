import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'data-workbench',
  category: 'text',
  order: 158,
  icon: 'blocks',
  badge: 'Flash Fill',
  load: () => import('./Tool.svelte'),
};
