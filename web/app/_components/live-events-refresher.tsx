'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

/**
 * Keeps the audit log current when *another* member opens the gate: any change to this gate's
 * events re-renders the server component (debounced). Renders nothing.
 */
export function LiveEventsRefresher({ gateId }: { gateId: string }) {
  const router = useRouter();

  useEffect(() => {
    const supabase = createClient();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase
      .channel(`gate-events:${gateId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'gate_events', filter: `gate_id=eq.${gateId}` }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => router.refresh(), 400);
      })
      .subscribe();

    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [gateId, router]);

  return null;
}
