import { Kip3D } from './Kip3D';

/** The owl for the sign-in and sign-up side panels. */
export function KipAuthMascot() {
  return (
    <div className="kipd-kip" role="img" aria-label="The KIPD owl">
      <Kip3D size={220} greet hidesFromPasswords />
    </div>
  );
}
