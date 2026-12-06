import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { isDevModeUnlocked } from '@/lib/dev-mode';
import { iconButtonClass, PageLoading } from '@/app/_components/ui';
import { NewGateForm } from './new-gate-form';
import { DevModeCard } from './dev-mode-card';

export const metadata: Metadata = { title: 'New gate · MySmartGate' };

export default function NewGatePage() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-10 pt-4">
      <header className="mb-6 flex items-center gap-3">
        <Link href="/" className={iconButtonClass} aria-label="Back">
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden />
        </Link>
        <h1 className="text-xl font-bold">New gate</h1>
      </header>
      <Suspense fallback={<PageLoading />}>
        <NewGate />
      </Suspense>
    </main>
  );
}

// Reads the session + Developer Mode cookie, so it renders at request time inside Suspense.
async function NewGate() {
  const user = await requireUser();
  const devMode = await isDevModeUnlocked(user.id);
  return (
    <div className="space-y-8">
      <NewGateForm devMode={devMode} />
      <DevModeCard unlocked={devMode} />
    </div>
  );
}
