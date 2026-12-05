import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DoorOpen } from 'lucide-react';
import { getSessionUser } from '@/lib/auth';
import { getInvite, getMembershipRole, roleRank } from '@/lib/gates';
import { isValidInviteToken } from '@/lib/utils';
import { Alert, BrandMark, Card, PageLoading, primaryButtonClass, RoleBadge } from '@/app/_components/ui';
import { AcceptInviteButton } from './accept-invite-button';

export const metadata: Metadata = { title: 'Gate invite · MySmartGate' };

export default function InvitePage({ params }: PageProps<'/invite/[token]'>) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-5 py-10">
      <div className="mb-8">
        <BrandMark />
      </div>
      <Suspense fallback={<PageLoading label="Checking invite…" />}>
        <Invite params={params} />
      </Suspense>
    </main>
  );
}

async function Invite({ params }: { params: PageProps<'/invite/[token]'>['params'] }) {
  const { token } = await params;
  if (!isValidInviteToken(token)) return <InvalidInvite reason="This invite link is not valid." />;

  const user = await getSessionUser();
  // Signed-out: sign in (or register) first; the auth action redeems the invite right after.
  if (!user) redirect(`/login?invite=${token}`);

  const invite = await getInvite(token);
  if (!invite) return <InvalidInvite reason="This invite link is not valid." />;
  if (invite.expired) return <InvalidInvite reason="This invite link has expired. Ask the gate owner for a new one." />;

  const current = await getMembershipRole(invite.gateId, user.id);
  const alreadyCovered = current !== null && roleRank(current) >= roleRank(invite.role);

  return (
    <Card className="space-y-5 text-center">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-400/10">
        <DoorOpen className="h-8 w-8 text-emerald-400" aria-hidden />
      </div>
      <div className="space-y-2">
        <p className="text-white/50">You&apos;re invited to</p>
        <h1 className="text-2xl font-bold" dir="auto">
          {invite.gateName}
        </h1>
        <RoleBadge role={invite.role} />
      </div>
      {alreadyCovered ? (
        <>
          <Alert kind="success">You already have access to this gate.</Alert>
          <Link href={`/?gate=${invite.gateId}`} className={primaryButtonClass}>
            Go to the gate
          </Link>
        </>
      ) : (
        <AcceptInviteButton token={token} />
      )}
    </Card>
  );
}

function InvalidInvite({ reason }: { reason: string }) {
  return (
    <div className="space-y-4">
      <Alert kind="error">{reason}</Alert>
      <Link href="/" className={primaryButtonClass}>
        Go to MySmartGate
      </Link>
    </div>
  );
}
