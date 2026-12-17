import type { KipHat } from './kipScene';

/** Which hat a staff role wears. Kept out of the 'use client' file so server components can call it. */
export const hatForRole = (role?: string | null): KipHat =>
  role === 'kitchen' ? 'chef' : role === 'owner' || role === 'platform_admin' ? 'crown' : 'bellhop';
