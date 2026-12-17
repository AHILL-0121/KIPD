import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Search, UtensilsCrossed, WifiOff, Wrench, HelpCircle, Luggage } from 'lucide-react';
import { Kip3D, type KipMood } from './Kip3D';
import { hatForRole } from './kipHat';

export type KipdScene =
  | '404'
  | 'loading'
  | 'success'
  | 'error'
  | 'empty'
  | 'no-connection'
  | 'booking-confirmed'
  | 'checkout'
  | 'order-ready'
  | 'maintenance'
  | 'default';

interface KipdIllustrationProps {
  scene?: KipdScene;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  message?: string;
  className?: string;
}

const PX = { sm: 96, md: 144, lg: 192, xl: 240 };

const LABELS: Record<KipdScene, string> = {
  '404': 'The owl looks around, lost',
  loading: 'The owl is working on it',
  success: 'The owl celebrates',
  error: 'The owl is worried something went wrong',
  empty: 'The owl searches but finds nothing yet',
  'no-connection': 'The owl has lost the connection',
  'booking-confirmed': 'The owl confirms your booking',
  checkout: 'The owl waves goodbye',
  'order-ready': 'The owl says your order is ready',
  maintenance: 'The owl is fixing things',
  default: 'The KIPD owl',
};

/** What the owl does and wears in each scene, plus a small badge that tells the story. */
const SCENES: Record<KipdScene, { role: string; mood: KipMood; badge?: ReactNode; badgeClass?: string; sparkles?: boolean }> = {
  '404': { role: 'guest', mood: 'lost', badge: <HelpCircle className="w-full h-full" />, badgeClass: 'bg-stone-500' },
  loading: { role: 'waiter', mood: 'loading' },
  success: { role: 'owner', mood: 'celebrate', badge: <CheckCircle2 className="w-full h-full" />, badgeClass: 'bg-emerald-500', sparkles: true },
  error: { role: 'guest', badge: <AlertTriangle className="w-full h-full" />, badgeClass: 'bg-terra', mood: 'sad' },
  empty: { role: 'guest', mood: 'search', badge: <Search className="w-full h-full" />, badgeClass: 'bg-stone-500' },
  'no-connection': { role: 'guest', badge: <WifiOff className="w-full h-full" />, badgeClass: 'bg-stone-600', mood: 'offline' },
  'booking-confirmed': { role: 'front_desk', mood: 'welcome', badge: <KeyRound className="w-full h-full" />, badgeClass: 'bg-amber', sparkles: true },
  checkout: { role: 'front_desk', mood: 'wave', badge: <Luggage className="w-full h-full" />, badgeClass: 'bg-amber' },
  'order-ready': { role: 'kitchen', mood: 'serve', badge: <UtensilsCrossed className="w-full h-full" />, badgeClass: 'bg-amber', sparkles: true },
  maintenance: { role: 'manager', mood: 'work', badge: <Wrench className="w-full h-full" />, badgeClass: 'bg-stone-600' },
  default: { role: 'guest', mood: 'idle' },
};

export function KipdIllustration({ scene = 'default', size = 'md', message, className }: KipdIllustrationProps) {
  const px = PX[size];
  const s = SCENES[scene];
  return (
    <div className={`flex flex-col items-center gap-4 ${className || ''}`}>
      <div role="img" aria-label={LABELS[scene]} className="relative select-none" style={{ width: px, height: px }}>
        <Kip3D size={px} mood={s.mood} hat={hatForRole(s.role)} greet={scene === 'default'} />
        {s.sparkles && (
          <>
            <i className="owl-spark" style={{ top: 4, right: 0 }} />
            <i className="owl-spark" style={{ bottom: 24, left: 0, animationDelay: '.8s' }} />
          </>
        )}
        {s.badge && (
          <span
            className={`absolute -bottom-1 -right-1 flex items-center justify-center rounded-full text-white ring-2 ring-white shadow ${s.badgeClass}`}
            style={{ width: px * 0.28, height: px * 0.28, padding: px * 0.06 }}
          >
            {s.badge}
          </span>
        )}
      </div>
      {scene === 'loading' && (
        <div className="flex gap-1.5" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <span key={i} className="w-2 h-2 rounded-full bg-amber animate-bounce" style={{ animationDelay: `${i * 0.15}s` }} />
          ))}
        </div>
      )}
      {message && <p className="text-center text-ink-muted text-sm font-serif italic max-w-xs">{message}</p>}
    </div>
  );
}
