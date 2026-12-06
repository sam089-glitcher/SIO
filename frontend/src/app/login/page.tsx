'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/AuthProvider';
import { useToast } from '@/components/ToastProvider';
import { Button, Card, Input } from '@/components/ui/primitives';
import { apiFetch, setStoredToken } from '@/lib/api';

export default function LoginPage() {
  const router = useRouter();
  const { refreshSession } = useAuth();
  const { toast } = useToast();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setStoredToken(data.token);
      await refreshSession();
      toast('Signed in successfully.', 'success');
      router.push('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md p-8">
        <div className="mb-6 flex items-center gap-3.5">
          <div className="grid h-11 w-11 place-items-center rounded-2xl bg-accent font-display text-lg font-extrabold text-white shadow-lg shadow-[#ec5f63]/30">
            SI
          </div>
          <div>
            <h1 className="font-display text-xl font-bold text-white">
              signal<span className="text-cream">OS</span>
            </h1>
            <p className="text-[11px] text-muted">Social Intelligence Workspace</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs text-[#f2d7da]">Work Email</label>
            <Input
              type="email"
              required
              placeholder="admin@organisation.org"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-[#f2d7da]">Password</label>
            <Input
              type="password"
              required
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error && (
            <div className="rounded-2xl border border-[#8b2c39] bg-[#4a161e] px-3.5 py-2.5 text-xs text-[#ffd2d8]">
              {error}
            </div>
          )}
          <Button type="submit" variant="white" className="w-full" loading={loading}>
            Sign In
          </Button>
        </form>

        <p className="mt-5 text-center text-xs text-muted">
          New organisation?{' '}
          <Link href="/register" className="font-medium text-cream hover:underline">
            Create a workspace
          </Link>
        </p>
      </Card>
    </div>
  );
}
