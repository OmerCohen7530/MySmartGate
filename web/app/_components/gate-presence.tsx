'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createClient } from '@/lib/supabase/client';
import { DEVICE_PRESENCE_KEY, presenceTopic } from '@/lib/utils';

export type DeviceState = 'checking' | 'online' | 'offline';

const PresenceContext = createContext<DeviceState>('checking');

/**
 * One Realtime Presence subscription on `gate-presence:<gateId>` shared by everything under it (the
 * badge, the OPEN button, the setup banners). Online/offline comes only from Presence — the ESP32
 * tracks itself under key "device" — never from last_seen_at. Listens only; never calls track().
 */
export function GatePresenceProvider({ gateId, children }: { gateId: string; children: ReactNode }) {
  const [state, setState] = useState<DeviceState>('checking');

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase.channel(presenceTopic(gateId));

    const recompute = () => {
      const present = channel.presenceState()[DEVICE_PRESENCE_KEY];
      setState(present && present.length > 0 ? 'online' : 'offline');
    };

    channel
      .on('presence', { event: 'sync' }, recompute)
      .on('presence', { event: 'join' }, recompute)
      .on('presence', { event: 'leave' }, recompute)
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setState('offline');
      });

    // If no presence sync ever arrives (e.g. empty channel), settle on offline.
    const settle = setTimeout(() => setState((s) => (s === 'checking' ? 'offline' : s)), 4000);

    return () => {
      clearTimeout(settle);
      supabase.removeChannel(channel);
    };
  }, [gateId]);

  return <PresenceContext.Provider value={state}>{children}</PresenceContext.Provider>;
}

export const useGatePresence = () => useContext(PresenceContext);
