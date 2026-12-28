import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'unit-convert',
  category: 'math',
  order: 235,
  icon: 'scale',
  badge: 'GiB · Mbps',
  load: () => import('./Tool.svelte'),
};
