import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'rmb-uppercase',
  category: 'math',
  order: 230,
  icon: 'banknote',
  badge: 'CNY · RMB',
  load: () => import('./Tool.svelte'),
};
