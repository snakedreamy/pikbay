import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'screen-ruler',
  category: 'math',
  order: 238,
  icon: 'maximize-2',
  badge: 'mm · cm · in',
  load: () => import('./Tool.svelte'),
};
