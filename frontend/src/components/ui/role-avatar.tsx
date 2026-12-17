/* eslint-disable @next/next/no-img-element */
export type AvatarRole =
  | 'platform_admin' | 'owner' | 'manager' | 'front_desk'
  | 'cashier' | 'waiter' | 'kitchen' | 'guest';

const KNOWN = new Set<string>([
  'platform_admin', 'owner', 'manager', 'front_desk', 'cashier', 'waiter', 'kitchen', 'guest',
]);

/**
 * Owl mascot avatar for a staff role (falls back to the guest owl for unknown roles).
 * `animated` adds a pop-in, breathing, idle tilt/hop and hover wiggle (see globals.css), and
 * `sparkles` adds twinkles around it. Both are switched off for reduced-motion users globally.
 */
export function RoleAvatar({
  role,
  size = 32,
  className = '',
  animated = false,
  sparkles = false,
  wiggleOnHover = false,
}: {
  role?: string | null;
  size?: number;
  className?: string;
  animated?: boolean;
  sparkles?: boolean;
  /** Still until hovered; for toolbars and sidebars. */
  wiggleOnHover?: boolean;
}) {
  const key = role && KNOWN.has(role) ? role : 'guest';
  const img = (
    <img
      src={`/avatars/${key}.png`}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={`${wiggleOnHover ? 'owl-hover ' : ''}rounded-full object-cover bg-teal-700 ring-2 ring-white shadow-sm flex-shrink-0 ${className}`}
    />
  );
  if (!animated) return img;
  return (
    <span className="relative inline-block" style={{ width: size, height: size }}>
      <span className="owl-anim">{img}</span>
      {sparkles && (
        <>
          <i className="owl-spark" style={{ top: -4, right: -6 }} />
          <i className="owl-spark" style={{ bottom: 6, left: -8, width: 7, height: 7, animationDelay: '.8s' }} />
          <i className="owl-spark" style={{ top: '40%', right: -10, width: 6, height: 6, animationDelay: '1.5s' }} />
        </>
      )}
    </span>
  );
}
