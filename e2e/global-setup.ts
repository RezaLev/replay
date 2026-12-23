import { request, type FullConfig } from '@playwright/test';
import { ADMIN } from './fixtures.ts';

// Database baru saja di-reset oleh scripts/e2e-server.sh. Pengguna pertama yang mendaftar
// otomatis menjadi admin aktif (registerUser di workers/lib/auth.ts), jadi seed lewat API aplikasi sendiri.
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0].use.baseURL!;
  const ctx = await request.newContext({ baseURL });
  const res = await ctx.post('/api/auth/register', { data: { email: ADMIN.email, password: ADMIN.password } });
  const body = await res.json();
  if (!res.ok() || body.user?.role !== 'admin') {
    throw new Error(`Seed admin gagal (${res.status()}): ${JSON.stringify(body)}`);
  }
  await ctx.dispose();
}
