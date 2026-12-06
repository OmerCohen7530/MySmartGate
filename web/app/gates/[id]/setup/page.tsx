import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { X } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { getGateDeviceStatus, getGateName, getMembershipRole } from '@/lib/gates';
import { canManage, isUuid } from '@/lib/utils';
import { iconButtonClass, PageLoading, SimBadge } from '@/app/_components/ui';
import { PresenceBadge } from '@/app/_components/presence-badge';
import { SetupStepper } from './setup-client';

export const metadata: Metadata = { title: 'Set up gate · MySmartGate' };

/** Onboarding right after "Create gate": pair the controller → learn the remote → done. */
export default function GateSetupPage({ params }: PageProps<'/gates/[id]/setup'>) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-10 pt-4">
      <Suspense fallback={<PageLoading label="Loading…" />}>
        <Setup params={params} />
      </Suspense>
    </main>
  );
}

async function Setup({ params }: { params: PageProps<'/gates/[id]/setup'>['params'] }) {
  const [{ id: gateId }, user] = await Promise.all([params, requireUser()]);
  if (!isUuid(gateId)) notFound();
  const role = await getMembershipRole(gateId, user.id);
  if (!role) notFound();
  if (!canManage(role)) redirect(`/?gate=${gateId}`);

  const [gateName, device] = await Promise.all([getGateName(gateId), getGateDeviceStatus(gateId)]);

  return (
    <>
      <header className="mb-6 flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-white/50">Set up your gate</p>
          <h1 className="flex items-center gap-2 truncate text-xl font-bold">
            <span className="truncate" dir="auto">
              {gateName ?? 'Gate'}
            </span>
            {device.simulated && <SimBadge />}
          </h1>
        </div>
        <PresenceBadge gateId={gateId} />
        <Link href={`/?gate=${gateId}`} className={iconButtonClass} aria-label="Close setup">
          <X className="h-5 w-5" aria-hidden />
        </Link>
      </header>
      <SetupStepper
        gateId={gateId}
        gateName={gateName ?? 'Gate'}
        simulated={device.simulated}
        initial={{ paired: device.paired, lastSeenAt: device.lastSeenAt, rfLearned: !!device.rf }}
      />
    </>
  );
}
