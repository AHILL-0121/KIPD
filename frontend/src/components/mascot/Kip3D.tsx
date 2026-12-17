/* eslint-disable @next/next/no-img-element */
'use client';

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { KipFx, KipHandle, KipHat, KipMood } from './kipScene';

export type { KipHat, KipMood };

// Fetch three.js and the model as soon as the page is quiet, so later owls (loading, error and empty
// states) appear at once, and are already cached if the connection drops.
if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
  window.requestIdleCallback(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    import('./kipScene').then(({ loadModel }) => loadModel()).catch(() => {});
  });
}

/** Characters drawn by each effect; the rest are shapes made in globals.css. */
const GLYPH: Record<KipFx, string> = {
  question: '?', exclaim: '!', zzz: 'z', hearts: '\u2665', tears: '', confetti: '', sweat: '', notes: '\u266a', dizzy: '\u2605',
};

/**
 * The animated 3D owl. Its eyes follow the pointer and tapping it triggers a reaction.
 * A still of the same owl shows until the model is ready, and stays if WebGL or the download fails.
 * Meant for large spots only: each instance owns a WebGL context. Use RoleAvatar for small ones.
 */
export function Kip3D({
  size = 160,
  mood = 'idle',
  hat = 'bellhop',
  greet = false,
  hidesFromPasswords = false,
  className = '',
}: {
  size?: number;
  mood?: KipMood;
  hat?: KipHat;
  /** Wave once on arrival. */
  greet?: boolean;
  /** Cover the eyes while a password field has focus. */
  hidesFromPasswords?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const handle = useRef<KipHandle | null>(null);
  const [fx, setFx] = useState<KipFx | null>(null);
  const [ready, setReady] = useState(false);
  const [typingPassword, setTypingPassword] = useState(false);

  const shownMood: KipMood = typingPassword ? 'cover' : mood;
  const latestMood = useRef(shownMood);
  latestMood.current = shownMood;

  useEffect(() => {
    let cancelled = false;
    import('./kipScene')
      .then(({ createKip }) => createKip(host.current!, { size, hat, greet, mood: latestMood.current, onFx: setFx }))
      .then((kip) => {
        if (cancelled) return kip.dispose();
        handle.current = kip;
        kip.setMood(latestMood.current);
        setReady(true);
      })
      .catch(() => {
        /* keep the still */
      });
    return () => {
      cancelled = true;
      handle.current?.dispose();
      handle.current = null;
      setReady(false);
    };
  }, [size, hat, greet]);

  useEffect(() => {
    handle.current?.setMood(shownMood);
  }, [shownMood]);

  useEffect(() => {
    if (!hidesFromPasswords) return;
    const isPassword = (el: EventTarget | null) => el instanceof HTMLInputElement && el.type === 'password';
    const onFocus = (e: FocusEvent) => setTypingPassword(isPassword(e.target));
    const onBlur = (e: FocusEvent) => {
      if (isPassword(e.target)) setTypingPassword(false);
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
    };
  }, [hidesFromPasswords]);

  return (
    <span
      className={`relative inline-block flex-shrink-0 cursor-pointer select-none ${className}`}
      style={{ width: size, height: size }}
      onClick={() => handle.current?.tap()}
      onPointerEnter={() => handle.current?.poke()}
      aria-hidden="true"
    >
      {!ready && <img src={`/mascot/poster-${hat}.png`} alt="" width={size} height={size} className="absolute inset-0" />}
      <span ref={host} className="block" />
      {fx && (
        <span key={fx} className={`kip-fx kip-fx-${fx}`} style={{ fontSize: size * 0.13 }}>
          {Array.from({ length: fx === 'confetti' ? 14 : 3 }, (_, i) => (
            <i key={i} style={{ '--i': i } as CSSProperties}>{GLYPH[fx]}</i>
          ))}
        </span>
      )}
    </span>
  );
}
