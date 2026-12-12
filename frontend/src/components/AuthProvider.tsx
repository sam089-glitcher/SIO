'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { apiFetch, getStoredToken, setStoredToken } from '@/lib/api';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
  permissions: string[];
}

export interface AuthOrganisation {
  id: string;
  name: string;
  slug: string;
  defaultNiche?: string;
  aiProvider?: string;
  aiModel?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  organisation: AuthOrganisation | null;
  loading: boolean;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  organisation: null,
  loading: true,
  refreshSession: async () => {},
  logout: async () => {},
});

const PUBLIC_PATHS = ['/', '/login', '/register'];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [organisation, setOrganisation] = useState<AuthOrganisation | null>(null);
  const [loading, setLoading] = useState(true);
  const pathname = usePathname();
  const router = useRouter();

  const isPublicRoute =
    PUBLIC_PATHS.includes(pathname) || pathname.startsWith('/c/');

  const refreshSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setOrganisation(null);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ user: AuthUser; organisation: AuthOrganisation }>(
        '/api/auth/me'
      );
      setUser(data.user);
      setOrganisation(data.organisation);
    } catch {
      setStoredToken(null);
      setUser(null);
      setOrganisation(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (!loading && !user && !isPublicRoute) {
      router.replace('/login');
    }
  }, [loading, user, isPublicRoute, router]);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore network failure on logout
    }
    setStoredToken(null);
    setUser(null);
    setOrganisation(null);
    router.push('/login');
  }, [router]);

  return (
    <AuthContext.Provider value={{ user, organisation, loading, refreshSession, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
