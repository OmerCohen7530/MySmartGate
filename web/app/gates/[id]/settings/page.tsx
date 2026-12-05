import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { getGateMembers, getGateName, getMembershipRole } from '@/lib/gates';
import { canManage, formatPhoneForDisplay, isUuid } from '@/lib/utils';
import { Card, iconButtonClass, PageLoading, RoleBadge } from '@/app/_components/ui';
import { AddMemberForm, InviteLinkGenerator, RemoveMemberButton } from './settings-client';

export const metadata: Metadata = { title: 'Gate settings · MySmartGate' };

export default function GateSettingsPage({ params }: PageProps<'/gates/[id]/settings'>) {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 pb-10 pt-4">
      <Suspense fallback={<PageLoading label="Loading settings…" />}>
        <Settings params={params} />
      </Suspense>
    </main>
  );
}

async function Settings({ params }: { params: PageProps<'/gates/[id]/settings'>['params'] }) {
  const [{ id: gateId }, user] = await Promise.all([params, requireUser()]);
  if (!isUuid(gateId)) notFound();

  const role = await getMembershipRole(gateId, user.id);
  if (!role) notFound();

  const gateName = (await getGateName(gateId)) ?? 'Gate';
  const back = (
    <header className="mb-6 flex items-center gap-3">
      <Link href={`/?gate=${gateId}`} className={iconButtonClass} aria-label="Back to gate">
        <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden />
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold" dir="auto">
          {gateName}
        </h1>
        <p className="text-sm text-white/50">Settings</p>
      </div>
    </header>
  );

  if (!canManage(role)) {
    return (
      <>
        {back}
        <Card className="text-center">
          <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-white/30" aria-hidden />
          <p className="text-white/60">Only the gate owner or an admin can manage members.</p>
        </Card>
      </>
    );
  }

  const members = await getGateMembers(gateId);

  return (
    <div className="space-y-5">
      {back}

      <Card className="p-0">
        <h2 className="border-b border-white/10 px-5 py-3 text-sm font-semibold text-white/70">
          Members ({members.length})
        </h2>
        <ul className="divide-y divide-white/5">
          {members.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium" dir="auto">
                  {m.full_name}
                  {m.user_id === user.id && <span className="text-white/40"> (you)</span>}
                </p>
                <p className="truncate text-xs text-white/40" dir="ltr">
                  {m.phone ? formatPhoneForDisplay(m.phone) : m.email}
                </p>
              </div>
              <RoleBadge role={m.role} />
              {m.role !== 'owner' && m.user_id !== user.id && (
                <RemoveMemberButton gateId={gateId} userId={m.user_id} name={m.full_name} />
              )}
            </li>
          ))}
        </ul>
      </Card>

      <InviteLinkGenerator gateId={gateId} gateName={gateName} />
      <AddMemberForm gateId={gateId} />

      <Card>
        <h2 className="mb-2 text-sm font-semibold text-white/70">Device</h2>
        <p className="text-xs text-white/40">GATE_ID</p>
        <code className="block break-all font-mono text-sm text-white/80" dir="ltr">
          {gateId}
        </code>
        <p className="mt-2 text-xs text-white/40">
          The device secret was shown once when the gate was created and cannot be displayed again.
        </p>
      </Card>
    </div>
  );
}
