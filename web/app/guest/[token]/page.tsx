import { Suspense } from 'react';
import type { Metadata } from 'next';
import { Clock, TicketX } from 'lucide-react';
import { getGuestPassByToken } from '@/lib/gates';
import { formatDateTime, isValidGuestToken } from '@/lib/utils';
import { BrandMark, Card, PageLoading } from '@/app/_components/ui';
import { OpenGateButton } from '@/app/_components/open-gate-button';
import { Countdown } from '@/app/_components/countdown';

// The token is a bearer credential: keep it out of search engines and Referer headers.
export const metadata: Metadata = {
  title: 'Guest pass · MySmartGate',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/** Public page: no account needed (proxy.ts does not guard /guest). */
export default function GuestPassPage({ params }: PageProps<'/guest/[token]'>) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-5 pb-10 pt-5">
      <div className="mb-6">
        <BrandMark />
      </div>
      <Suspense fallback={<PageLoading label="Checking your pass…" />}>
        <GuestPass params={params} />
      </Suspense>
    </main>
  );
}

async function GuestPass({ params }: { params: PageProps<'/guest/[token]'>['params'] }) {
  const { token } = await params;
  const pass = isValidGuestToken(token) ? await getGuestPassByToken(token) : ({ ok: false, reason: 'invalid' } as const);

  if (!pass.ok) {
    const text =
      pass.reason === 'expired'
        ? 'This guest pass has expired.'
        : pass.reason === 'revoked'
          ? 'This guest pass was cancelled by the gate owner.'
          : 'This guest pass link is not valid.';
    return (
      <Card className="mt-10 space-y-3 text-center">
        <TicketX className="mx-auto h-12 w-12 text-white/30" aria-hidden />
        <h1 className="text-xl font-bold">Pass not available</h1>
        <p className="text-white/50">{text} Ask the person who sent it for a new link.</p>
      </Card>
    );
  }

  return (
    <>
      <div className="text-center">
        <p className="text-sm text-white/50">
          Guest pass · <span dir="auto">{pass.label}</span>
        </p>
        <h1 className="mt-1 text-2xl font-bold" dir="auto">
          {pass.gateName}
        </h1>
        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-white/60">
          <Clock className="h-3.5 w-3.5" aria-hidden />
          Valid until {formatDateTime(pass.expiresAt)} · <Countdown until={pass.expiresAt} expiredText="expired" /> left
        </p>
      </div>
      <div className="flex flex-1 items-center justify-center py-10">
        <OpenGateButton gateId={pass.gateId} gateName={pass.gateName} guestToken={token} />
      </div>
    </>
  );
}
