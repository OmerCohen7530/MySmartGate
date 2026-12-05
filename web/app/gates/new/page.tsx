import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { iconButtonClass } from '@/app/_components/ui';
import { NewGateForm } from './new-gate-form';

export const metadata: Metadata = { title: 'New gate · MySmartGate' };

// Static shell: the proxy keeps signed-out visitors out, and createGateAction re-checks the session.
export default function NewGatePage() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-10 pt-4">
      <header className="mb-6 flex items-center gap-3">
        <Link href="/" className={iconButtonClass} aria-label="Back">
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden />
        </Link>
        <h1 className="text-xl font-bold">New gate</h1>
      </header>
      <NewGateForm />
    </main>
  );
}
