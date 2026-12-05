'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { acceptInviteAction } from '@/app/actions/gates';
import { Alert, primaryButtonClass, Spinner } from '@/app/_components/ui';

export function AcceptInviteButton({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const accept = () => {
    setError(null);
    startTransition(async () => {
      const res = await acceptInviteAction(token);
      if (!res.ok) return setError(res.error);
      router.replace(`/?gate=${res.gateId}`);
    });
  };

  return (
    <div className="space-y-3">
      {error && <Alert kind="error">{error}</Alert>}
      <button type="button" onClick={accept} disabled={pending} className={primaryButtonClass}>
        {pending ? <Spinner className="border-black/20 border-t-black" /> : 'Join gate'}
      </button>
    </div>
  );
}
