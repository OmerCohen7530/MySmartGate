'use client';

import { formatCountdown } from '@/lib/utils';
import { useNow } from './use-now';

/** Live "9:41" until `until`; renders `expiredText` once it passes. */
export function Countdown({ until, expiredText = 'expired' }: { until: string; expiredText?: string }) {
  const now = useNow();
  if (now === 0) return <span className="tabular-nums">–:––</span>;
  const ms = new Date(until).getTime() - now;
  return <span className="tabular-nums">{ms > 0 ? formatCountdown(ms) : expiredText}</span>;
}
