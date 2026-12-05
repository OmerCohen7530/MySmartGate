import { Suspense } from 'react';
import type { Metadata } from 'next';
import { RegisterForm } from '../auth-forms';
import { PageLoading } from '@/app/_components/ui';

export const metadata: Metadata = { title: 'Create account · MySmartGate' };

export default function RegisterPage() {
  return (
    <>
      <h1 className="mb-1 text-2xl font-bold">Create your account</h1>
      <p className="mb-6 text-white/50">One account for every gate you share.</p>
      <Suspense fallback={<PageLoading />}>
        <RegisterForm />
      </Suspense>
    </>
  );
}
