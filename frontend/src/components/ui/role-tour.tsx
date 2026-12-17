'use client';

import { useEffect, useId, useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { type AvatarRole } from '@/components/ui/role-avatar';
import { Kip3D } from '@/components/mascot/Kip3D';
import { hatForRole } from '@/components/mascot/kipHat';

interface TourCopy {
  name: string;
  steps: { title: string; body: string }[];
}

const TOURS: Record<Exclude<AvatarRole, 'guest'>, TourCopy> = {
  kitchen: {
    name: 'Kitchen Owl',
    steps: [
      { title: "Hi, I'm Kitchen Owl!", body: "I'll show you around the kitchen side of KIPD. It takes about 20 seconds." },
      { title: 'Your KDS board', body: 'New orders land on the Kitchen Display. Tap an order to move it from new to preparing to ready.' },
      { title: 'Listen for me', body: 'A chime plays when a new ticket arrives, so keep the sound on and the screen awake.' },
    ],
  },
  waiter: {
    name: 'Waiter Owl',
    steps: [
      { title: "Hi, I'm Waiter Owl!", body: "Let me walk you through taking orders on the floor." },
      { title: 'Take an order', body: 'Open Orders, pick a table and add items. The ticket goes straight to the kitchen.' },
      { title: 'Serve on time', body: "You'll be notified when the kitchen marks an order ready." },
    ],
  },
  cashier: {
    name: 'Cashier Owl',
    steps: [
      { title: "Hi, I'm Cashier Owl!", body: "I'll show you where billing lives." },
      { title: 'Settle bills', body: 'Open a table or room bill, review items and taxes, then record the payment method.' },
      { title: 'Invoices', body: 'Every settled bill gets a GST invoice you can print or send to the guest.' },
    ],
  },
  front_desk: {
    name: 'Front Desk Owl',
    steps: [
      { title: "Hi, I'm Front Desk Owl!", body: "Here's a quick tour of arrivals and rooms." },
      { title: 'Bookings & check-in', body: 'Today’s arrivals and departures sit on the Bookings page. Check guests in and out from there.' },
      { title: 'Room status', body: 'Rooms shows what is clean, occupied or under maintenance at a glance.' },
    ],
  },
  manager: {
    name: 'Manager Owl',
    steps: [
      { title: "Hi, I'm Manager Owl!", body: "Let me point out the places you'll use most." },
      { title: 'Run the day', body: 'The overview shows live orders, bookings and revenue for your property.' },
      { title: 'Your team', body: 'Staff lets you invite teammates and set which areas each person can open.' },
    ],
  },
  owner: {
    name: 'Owner Owl',
    steps: [
      { title: "Hi, I'm Owner Owl!", body: "Welcome to KIPD. Here's the short version." },
      { title: 'Everything in one place', body: 'Hotel and restaurant operations, billing and reports are all in the sidebar.' },
      { title: 'Set up your team', body: 'Invite staff from the Staff page and tune your property in Settings.' },
    ],
  },
  platform_admin: {
    name: 'Admin Owl',
    steps: [
      { title: "Hi, I'm Admin Owl!", body: 'Welcome to the platform console.' },
      { title: 'Onboarding queue', body: 'New hotels and restaurants wait for your approval in the onboarding queue.' },
      { title: 'Tenants', body: 'Browse and support any tenant from the Tenants page. Actions are audit-logged.' },
    ],
  },
};

const REPLAY_EVENT = 'kipd:replay-tour';

/** Sidebar button that reopens the tour for the current role. */
export function ReplayTourButton({ className = '' }: { className?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new Event(REPLAY_EVENT))}
      title="Replay tour"
      aria-label="Replay tour"
      className={`p-2 text-ink-muted hover:text-ink hover:bg-stone-100 rounded-lg transition-colors flex-shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber ${className}`}
    >
      <HelpCircle className="w-[18px] h-[18px]" aria-hidden="true" />
    </button>
  );
}

const storageKey = (role: string) => `kipd-tour-seen:${role}`;

/**
 * First-run tour narrated by the role's owl. Shows once per role per browser, and can be skipped.
 * Mount inside a layout once the user's role is known.
 */
export function RoleTour({ role }: { role: string | null | undefined }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const titleId = useId();
  const tour = role && role in TOURS ? TOURS[role as keyof typeof TOURS] : null;

  useEffect(() => {
    if (!role || !tour) return;
    try {
      if (!localStorage.getItem(storageKey(role))) {
        setStep(0);
        setOpen(true);
      }
    } catch {
      /* storage blocked: skip the tour rather than nag every visit */
    }
  }, [role, tour]);

  useEffect(() => {
    const replay = () => {
      setStep(0);
      setOpen(true);
    };
    window.addEventListener(REPLAY_EVENT, replay);
    return () => window.removeEventListener(REPLAY_EVENT, replay);
  }, []);

  if (!role || !tour) return null;

  const finish = () => {
    try {
      localStorage.setItem(storageKey(role), '1');
    } catch {
      /* ignore */
    }
    setOpen(false);
  };

  const last = step === tour.steps.length - 1;
  const current = tour.steps[step];

  return (
    <Dialog open={open} onClose={finish} labelledBy={titleId} className="max-w-sm">
      <div className="p-6 text-center space-y-4">
        <div className="flex justify-center">
          <Kip3D size={140} hat={hatForRole(role)} mood={last ? 'celebrate' : step === 0 ? 'wave' : 'idle'} />
        </div>
        <h2 id={titleId} className="text-lg font-bold text-ink">
          {current.title}
        </h2>
        <p className="text-sm text-ink-muted">{current.body}</p>
        <div className="flex justify-center gap-1.5" aria-hidden="true">
          {tour.steps.map((_, i) => (
            <span key={i} className={`h-1.5 w-5 rounded-full ${i === step ? 'bg-amber' : 'bg-stone-200'}`} />
          ))}
        </div>
        <div className="flex items-center justify-between pt-2">
          <button type="button" onClick={finish} className="text-sm text-ink-muted hover:text-ink">
            Skip
          </button>
          <div className="flex gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep(step - 1)}
                className="px-4 py-2 rounded-lg border border-stone-300 text-sm font-medium text-ink hover:bg-stone-100"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onClick={() => (last ? finish() : setStep(step + 1))}
              className="px-4 py-2 rounded-lg bg-amber text-white text-sm font-medium hover:opacity-90"
            >
              {last ? 'Got it' : 'Next'}
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
