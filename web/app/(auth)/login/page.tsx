import { Suspense } from 'react';
import type { Metadata } from 'next';
import { LoginForm } from '../auth-forms';
import { PageLoading } from '@/app/_components/ui';

export const metadata: Metadata = { title: 'Sign in · MySmartGate' };

export default function LoginPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-bold">Welcome back</h1>
      <p className="mb-6 text-white/50">Sign in to open your gates.</p>
      <Suspense fallback={<PageLoading />}>
        <LoginForm />
      </Suspense>
    </>
  );
}
