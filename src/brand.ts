import { useEffect, useState } from 'react';
import type { RegistrationMode } from './types';

/** Public instance settings from /api/auth/status: branding comes from the server's APP_NAME / APP_ORG. */
export interface AuthConfig {
  setup: boolean;
  registrationMode: RegistrationMode;
  allowlistActive: boolean;
  google: boolean;
  email: boolean;
  brand: { name: string; org: string | null };
}

export const DEFAULT_CONFIG: AuthConfig = {
  setup: false,
  registrationMode: 'private',
  allowlistActive: false,
  google: false,
  email: false,
  brand: { name: 'Replay', org: null },
};

let cached: Promise<AuthConfig> | null = null;

export function loadAuthConfig(): Promise<AuthConfig> {
  if (!cached) {
    cached = fetch('/api/auth/status')
      .then((r) => (r.ok ? r.json() : {}))
      .then((d: Partial<AuthConfig>): AuthConfig => ({
        ...DEFAULT_CONFIG,
        ...d,
        registrationMode: d.registrationMode === 'public' ? 'public' : 'private',
        brand: { name: d.brand?.name || DEFAULT_CONFIG.brand.name, org: d.brand?.org ?? null },
      }))
      .catch(() => DEFAULT_CONFIG);
  }
  return cached;
}

export function useAuthConfig(): AuthConfig {
  const [config, setConfig] = useState<AuthConfig>(DEFAULT_CONFIG);
  useEffect(() => {
    let alive = true;
    loadAuthConfig().then((c) => alive && setConfig(c));
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

export function useBrandName(): string {
  return useAuthConfig().brand.name;
}
