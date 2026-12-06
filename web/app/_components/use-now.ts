'use client';

import { useSyncExternalStore } from 'react';

/*
 * One shared 1-second clock for countdowns. Reading Date.now() during render is impure (and the
 * React compiler lint rejects it), so components subscribe to this store instead. The server
 * snapshot is 0: callers render a placeholder until the client clock is available.
 */
let now = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      listeners.forEach((l) => l());
    }, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => 0);
}
