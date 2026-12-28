import type { ToolMeta } from '../../types';

export const toolMeta: ToolMeta = {
  id: 'cert-inspector',
  category: 'crypto',
  order: 115,
  icon: 'file-badge',
  badge: 'X.509 · ASN.1',
  load: () => import('./Tool.svelte'),
};
