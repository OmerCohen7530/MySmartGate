import { Suspense } from 'react';
import Link from 'next/link';
import { Cpu, History, Plus, RadioTower, Settings, Ticket } from 'lucide-react';
import { requireUser } from '@/lib/auth';
import { getGateDeviceStatus, getRecentEvents, listUserGates, type GateDeviceStatus, type GateEventRow } from '@/lib/gates';
import { canManage, cn, formatDateTime, type EventStatus } from '@/lib/utils';
import { BrandMark, Card, iconButtonClass, PageLoading, primaryButtonClass, RoleBadge, SimBadge } from './_components/ui';
import { OpenGateButton } from './_components/open-gate-button';
import { PresenceBadge } from './_components/presence-badge';
import { LiveEventsRefresher } from './_components/live-events-refresher';
import { SignOutButton } from './_components/sign-out-button';
import { GuestPassCreator } from './_components/guest-pass-creator';
import { RfLearnButton } from './_components/rf-learn';

export default function HomePage({ searchParams }: PageProps<'/'>) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-4 pb-10 pt-4">
      <Suspense fallback={<PageLoading label="Loading your gates…" />}>
        <Dashboard searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Dashboard({ searchParams }: { searchParams: PageProps<'/'>['searchParams'] }) {
  const user = await requireUser();
  const [gates, params] = await Promise.all([listUserGates(user.id), searchParams]);

  if (gates.length === 0) {
    return (
      <>
        <Header />
        <EmptyState />
      </>
    );
  }

  const wanted = typeof params.gate === 'string' ? params.gate : undefined;
  const gate = gates.find((g) => g.id === wanted) ?? gates[0];
  const [events, device] = await Promise.all([getRecentEvents(gate.id, 10), getGateDeviceStatus(gate.id)]);
  const manager = canManage(gate.role);

  return (
    <>
      <Header settingsHref={manager ? `/gates/${gate.id}/settings` : undefined} />

      {gates.length > 1 && (
        <nav aria-label="Choose gate" className="-mx-4 mb-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
          {gates.map((g) => (
            <Link
              key={g.id}
              href={`/?gate=${g.id}`}
              replace
              aria-current={g.id === gate.id ? 'page' : undefined}
              className={cn(
                'inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium transition',
                g.id === gate.id
                  ? 'border-emerald-400 bg-emerald-400 text-black'
                  : 'border-white/10 bg-white/5 text-white/70 hover:bg-white/10',
              )}
            >
              <span dir="auto">{g.name}</span>
              {g.simulated && <SimBadge className="ms-1.5" />}
            </Link>
          ))}
          <Link
            href="/gates/new"
            aria-label="Add gate"
            className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-dashed border-white/20 px-3 text-white/60"
          >
            <Plus className="h-4 w-4" aria-hidden />
          </Link>
        </nav>
      )}

      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <span className="truncate" dir="auto">
              {gate.name}
            </span>
            {gate.simulated && <SimBadge />}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <RoleBadge role={gate.role} />
            <DeviceActivity device={device} pairHref={manager ? `/gates/${gate.id}/setup` : undefined} />
          </div>
        </div>
        <PresenceBadge gateId={gate.id} />
      </div>

      {device.paired && !device.rf && (
        <div className="mt-3 rounded-2xl border border-amber-400/30 bg-amber-400/5 p-4">
          <p className="flex items-center gap-2 font-semibold text-amber-200">
            <RadioTower className="h-5 w-5" aria-hidden /> Teach the controller your remote
          </p>
          <p className="mt-1 text-sm text-white/50">
            {manager
              ? 'The controller is paired but does not know your gate remote yet. It takes 30 seconds.'
              : 'The controller does not know the gate remote yet. Ask the gate owner or an admin to set it up.'}
          </p>
          {manager && (
            <div className="mt-3">
              <RfLearnButton gateId={gate.id} gateName={gate.name} label="Learn remote control" />
            </div>
          )}
        </div>
      )}

      <div className="flex flex-1 items-center justify-center py-8">
        <OpenGateButton key={gate.id} gateId={gate.id} gateName={gate.name} />
      </div>

      {manager && (
        <details className="group mb-4 rounded-2xl border border-white/10 bg-white/[0.03]">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-5 text-sm font-semibold text-white/70 [&::-webkit-details-marker]:hidden">
            <Ticket className="h-4 w-4 text-emerald-400" aria-hidden /> Share a guest pass
            <span className="ms-auto text-white/30 transition group-open:rotate-45" aria-hidden>
              +
            </span>
          </summary>
          <div className="px-5 pb-5">
            <GuestPassCreator gateId={gate.id} gateName={gate.name} />
          </div>
        </details>
      )}

      <LiveEventsRefresher gateId={gate.id} />
      <AuditLog events={events} />

      {gates.length === 1 && (
        <Link href="/gates/new" className="mt-6 text-center text-sm text-white/40 hover:text-white/70">
          + Add another gate
        </Link>
      )}
    </>
  );
}

/** Zero-overhead activity: last boot check-in or last executed open, no heartbeat rows. */
function DeviceActivity({ device, pairHref }: { device: GateDeviceStatus; pairHref?: string }) {
  if (!device.paired && pairHref) {
    return (
      <Link href={pairHref} className="inline-flex items-center gap-1 text-xs font-medium text-amber-300 hover:text-amber-200">
        <Cpu className="h-3.5 w-3.5" aria-hidden /> Not paired yet · Pair device
      </Link>
    );
  }
  return (
    <span className={cn('text-xs', device.paired ? 'text-white/40' : 'text-amber-300/80')} title={device.lastSeenAt ?? undefined}>
      {device.label}
    </span>
  );
}

function Header({ settingsHref }: { settingsHref?: string }) {
  return (
    <header className="mb-5 flex items-center justify-between">
      <BrandMark />
      <div className="flex items-center gap-2">
        {settingsHref && (
          <Link href={settingsHref} className={iconButtonClass} aria-label="Gate settings" title="Gate settings">
            <Settings className="h-5 w-5" aria-hidden />
          </Link>
        )}
        <SignOutButton />
      </div>
    </header>
  );
}

function EmptyState() {
  return (
    <Card className="mt-10 text-center">
      <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-emerald-400/10">
        <Plus className="h-8 w-8 text-emerald-400" aria-hidden />
      </div>
      <h1 className="mb-2 text-xl font-bold">No gates yet</h1>
      <p className="mb-6 text-white/50">
        Add your gate controller to start opening it from your phone — or ask a gate owner to send you an invite link.
      </p>
      <Link href="/gates/new" className={primaryButtonClass}>
        Create a gate
      </Link>
    </Card>
  );
}

const STATUS_STYLE: Record<EventStatus, string> = {
  executed: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
  pending: 'border-sky-400/30 bg-sky-400/10 text-sky-300',
  expired: 'border-red-400/30 bg-red-400/10 text-red-300',
};
const STATUS_LABEL: Record<EventStatus, string> = { executed: 'Opened', pending: 'Pending', expired: 'Missed' };

function AuditLog({ events }: { events: GateEventRow[] }) {
  return (
    <Card className="p-0">
      <h2 className="flex items-center gap-2 border-b border-white/10 px-5 py-3 text-sm font-semibold text-white/70">
        <History className="h-4 w-4" aria-hidden /> Recent activity
      </h2>
      {events.length === 0 ? (
        <p className="px-5 py-6 text-center text-sm text-white/40">No openings yet.</p>
      ) : (
        <ul className="divide-y divide-white/5">
          {events.map((e) => {
            const status = e.display_status;
            return (
            <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate font-medium" dir="auto">
                  {e.triggered_by_name}
                  {e.is_guest && <span className="ms-1.5 rounded border border-white/15 px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-white/50">Guest</span>}
                </p>
                <p className="text-xs text-white/40 tabular-nums">{formatDateTime(e.created_at)}</p>
              </div>
              <span className={cn('shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium', STATUS_STYLE[status])}>
                {STATUS_LABEL[status]}
              </span>
            </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
