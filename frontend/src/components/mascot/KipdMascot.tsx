/* eslint-disable @next/next/no-img-element */
import { Kip3D } from './Kip3D';

const PX = { sm: 80, md: 160, lg: 240, xl: 320 };

/** The KIPD owl for guest-facing pages. `animated={false}` skips the entrance wave. */
export function KipdMascot({ className = '', size = 'md', animated = true }: {
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  animated?: boolean;
}) {
  const px = PX[size];
  return (
    <div className={`inline-block ${className}`} role="img" aria-label="The KIPD owl">
      {px < 96 ? (
        <img src="/mascot/poster-bellhop.png" alt="" width={px} height={px} />
      ) : (
        <Kip3D size={px} greet={animated} />
      )}
    </div>
  );
}
