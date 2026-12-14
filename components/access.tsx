'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { Role } from '@/lib/auth';

const AccessRole = createContext<Role | null>(null);

export function AccessProvider({ role, children }: { role: Role | null; children: ReactNode }) {
  return <AccessRole.Provider value={role}>{children}</AccessRole.Provider>;
}
export const useAccessRole = () => useContext(AccessRole);
export const useReadOnly = () => {
  const role = useAccessRole();
  return role !== 'admin' && role !== 'member';
};
