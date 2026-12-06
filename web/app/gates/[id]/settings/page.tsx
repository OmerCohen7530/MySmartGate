import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft, Cpu, RadioTower, ShieldCheck, Ticket } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { getGateDeviceStatus, getGateMembers, getGateNames, getMembershipRole, listActiveGuestPasses } from '@/lib/gates';
import { canManage, formatDateTime, formatPhoneForDisplay, isUuid } from '@/lib/utils';
import { Card, iconButtonClass, PageLoading, RoleBadge } from '@/app/_components/ui';
import { GuestPassCreator } from '@/app/_components/guest-pass-creator';
import { RfLearnButton } from '@/app/_components/rf-learn';
import {
  AddMemberForm,
  DeleteGateCard,
  InviteLinkGenerator,
  NicknameForm,
  PairDeviceCard,
  RemoveMemberButton,
  RenameGateForm,
  RevokeGuestPassButton,
  UnpairControllerButton,
} from './settings-client';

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

  const names = await getGateNames(gateId, user.id);
  if (!names) notFound();
  const gateName = names.displayName;
  const nickname = <NicknameForm gateId={gateId} globalName={names.globalName} current={names.customName} />;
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
        <div className="space-y-5">
          {nickname}
          <Card className="text-center">
            <ShieldCheck className="mx-auto mb-3 h-10 w-10 text-white/30" aria-hidden />
            <p className="text-white/60">Members, the controller and guest passes are managed by the gate owner or an admin.</p>
          </Card>
        </div>
      </>
    );
  }

  const [members, device, passes] = await Promise.all([
    getGateMembers(gateId),
    getGateDeviceStatus(gateId),
    listActiveGuestPasses(gateId),
  ]);

  return (
    <div className="space-y-5">
      {back}

      {nickname}
      <RenameGateForm gateId={gateId} globalName={names.globalName} />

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

      <section id="guest-passes">
        <Card className="space-y-4">
          <h2 className="flex items-center gap-2 font-semibold">
            <Ticket className="h-5 w-5 text-emerald-400" aria-hidden /> Guest passes
          </h2>
          <p className="text-sm text-white/50">A link that opens the gate for a limited time. No app or sign-up needed.</p>
          <GuestPassCreator gateId={gateId} gateName={gateName} />
          {passes.length > 0 && (
            <ul className="divide-y divide-white/5 border-t border-white/10 pt-1">
              {passes.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium" dir="auto">
                      {p.label}
                    </p>
                    <p className="text-xs text-white/40 tabular-nums">Until {formatDateTime(p.expires_at)}</p>
                  </div>
                  <RevokeGuestPassButton gateId={gateId} passId={p.id} label={p.label} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <PairDeviceCard
        gateId={gateId}
        paired={device.paired}
        statusLabel={device.label}
        pendingExpiresAt={device.pairingExpiresAt}
      />

      <Card className="space-y-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <RadioTower className="h-5 w-5 text-emerald-400" aria-hidden /> Remote control
        </h2>
        {device.rf ? (
          <p className="text-sm text-white/50">
            <span className="font-medium text-white/80">Learned {formatDateTime(device.rf.learnedAt)}</span>
            {device.rf.bits ? ` · ${device.rf.bits}-bit, protocol ${device.rf.protocol ?? '?'}` : ''}. Learn again if you
            replaced the remote or the gate receiver.
          </p>
        ) : (
          <p className="text-sm text-white/50">
            <span className="font-medium text-amber-300">No remote learned yet.</span> The controller copies the signal
            of your existing gate remote with its 433 MHz receiver.
          </p>
        )}
        {device.paired && device.lastSeenAt ? (
          <RfLearnButton gateId={gateId} gateName={gateName} label={device.rf ? 'Replace remote control' : 'Start remote scan'} />
        ) : (
          <p className="text-xs text-white/40">Pair the ESP32 controller first (above).</p>
        )}
      </Card>

      {device.paired && (
        <Card className="space-y-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <Cpu className="h-5 w-5 text-red-300" aria-hidden /> Controller
          </h2>
          <p className="text-sm text-white/50">
            Disconnect the ESP32 from this gate, e.g. before giving it away or replacing it. Its learned remote is cleared;
            members, guest passes and activity stay.
          </p>
          <UnpairControllerButton gateId={gateId} />
        </Card>
      )}

      {role === 'owner' && <DeleteGateCard gateId={gateId} globalName={names.globalName} />}
    </div>
  );
}
