import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** The three.js side of Kip. Loaded on demand by Kip3D so pages do not pay for it up front. */

/** A mood is a short routine: the owl keeps cycling through its beats. */
export type KipMood =
  | 'idle' | 'wave' | 'celebrate' | 'sad' | 'think' | 'sleep' | 'cover'
  | 'lost' | 'search' | 'loading' | 'work' | 'serve' | 'welcome' | 'offline';
export type KipHat = 'bellhop' | 'chef' | 'crown';
export type KipFx = 'question' | 'exclaim' | 'zzz' | 'hearts' | 'tears' | 'confetti' | 'sweat' | 'notes' | 'dizzy';

type Face = 'open' | 'happy' | 'closed' | 'wide' | 'dizzy';

interface Beat {
  clip: string;
  secs: number;
  face?: Face;
  fx?: KipFx;
  prop?: 'magnifier' | 'wrench' | 'cloche' | 'key';
  mouth?: boolean;
  brows?: boolean;
}

const beat = (clip: string, secs: number, extra: Omit<Beat, 'clip' | 'secs'> = {}): Beat => ({ clip, secs, ...extra });

const ROUTINES: Record<KipMood, Beat[]> = {
  idle: [
    beat('idle', 3.2), beat('look', 3.2), beat('idle', 3.2), beat('hop', 0.9, { face: 'happy' }),
    beat('wave', 1.8, { mouth: true }), beat('idle', 3.2), beat('dance', 4, { face: 'happy', fx: 'notes' }),
  ],
  wave: [beat('wave', 3.6, { mouth: true }), beat('bow', 2, { face: 'happy' }), beat('idle', 2)],
  welcome: [
    beat('wave', 1.8, { mouth: true }), beat('bow', 2, { face: 'happy' }), beat('present', 4.8, { prop: 'key' }),
    beat('hop', 0.9, { face: 'happy', fx: 'hearts' }), beat('idle', 3.2),
  ],
  celebrate: [
    beat('celebrate', 2.8, { face: 'happy', mouth: true, fx: 'confetti' }),
    beat('dance', 4, { face: 'happy', fx: 'notes' }),
    beat('giggle', 2.2, { face: 'happy', mouth: true, fx: 'hearts' }),
  ],
  sad: [
    beat('startle', 1, { face: 'wide', mouth: true, fx: 'exclaim' }),
    beat('sad', 3, { brows: true }),
    beat('cry', 3.2, { face: 'closed', brows: true, mouth: true, fx: 'tears' }),
    beat('shrug', 1.8, { brows: true, fx: 'sweat' }),
  ],
  lost: [
    beat('walk', 4.8),
    beat('startle', 1, { face: 'wide', mouth: true, fx: 'exclaim' }),
    beat('look', 3.2, { fx: 'question' }),
    beat('shrug', 1.8, { brows: true, fx: 'question' }),
    beat('peer', 6, { prop: 'magnifier' }),
    beat('sad', 3, { brows: true, fx: 'sweat' }),
  ],
  search: [
    beat('peer', 6, { prop: 'magnifier' }), beat('look', 3.2),
    beat('shrug', 1.8, { fx: 'question' }), beat('walk', 4.8),
  ],
  think: [beat('think', 3.6, { fx: 'question' }), beat('look', 3.2), beat('hop', 0.9, { face: 'happy', fx: 'exclaim' })],
  loading: [beat('walk', 4.8, { fx: 'sweat' }), beat('think', 3.6), beat('dance', 4, { face: 'happy', fx: 'notes' })],
  work: [
    beat('work', 4.8, { prop: 'wrench', fx: 'sweat' }), beat('think', 3.6, { fx: 'question' }),
    beat('hop', 0.9, { face: 'happy', fx: 'exclaim' }),
  ],
  serve: [
    beat('present', 4.8, { prop: 'cloche', mouth: true }), beat('dance', 4, { face: 'happy', fx: 'notes' }),
    beat('bow', 2, { face: 'happy' }),
  ],
  offline: [
    beat('shrug', 1.8, { fx: 'question' }), beat('look', 3.2), beat('yawn', 2.6, { face: 'closed', mouth: true }),
    beat('sleep', 8, { face: 'closed', fx: 'zzz' }), beat('startle', 1, { face: 'wide', fx: 'exclaim' }),
  ],
  sleep: [beat('sleep', 8, { face: 'closed', fx: 'zzz' })],
  cover: [beat('cover', 3600, { face: 'closed' })],
};

/** What a tap does, in turn. Four quick taps make the owl dizzy instead. */
const TAPS: Beat[] = [
  beat('giggle', 1.6, { face: 'happy', mouth: true, fx: 'hearts' }),
  beat('celebrate', 1.4, { face: 'happy', mouth: true, fx: 'confetti' }),
  beat('dance', 2, { face: 'happy', fx: 'notes' }),
  beat('bow', 2, { face: 'happy' }),
];
const DIZZY = beat('dizzy', 3.2, { face: 'dizzy', mouth: true, fx: 'dizzy' });
const POKED = beat('startle', 1, { face: 'wide', mouth: true, fx: 'exclaim' });
const CHEER = beat('hop', 0.9, { face: 'happy', mouth: true, fx: 'exclaim' });
const DOZE = [beat('yawn', 2.6, { face: 'closed', mouth: true }), beat('sleep', 3600, { face: 'closed', fx: 'zzz' })];
const DOZE_AFTER = 40; // seconds without the pointer moving

let model: Promise<GLTF> | null = null;

export function loadModel() {
  model ??= new GLTFLoader().loadAsync('/mascot/kip.glb').catch((error) => {
    model = null; // let the next mount try again
    throw error;
  });
  return model;
}

export interface KipHandle {
  setMood(mood: KipMood): void;
  tap(): void;
  poke(): void;
  dispose(): void;
}

export async function createKip(
  host: HTMLElement,
  { size, hat, mood, greet, onFx }: {
    size: number; hat: KipHat; mood: KipMood; greet: boolean; onFx?: (fx: KipFx | null) => void;
  },
): Promise<KipHandle> {
  const gltf = await loadModel();
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(size, size);

  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xf0b070, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-2, 4, 5);
  scene.add(sun);

  // Frames the owl from the floor up to the top of the celebrate jump.
  const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 50);
  camera.position.set(0, 1.9, 10.3);
  camera.lookAt(0, 1.7, 0);

  const kip = gltf.scene.clone(true); // geometry and materials stay shared between owls
  scene.add(kip);

  const node = (name: string) => kip.getObjectByName(name)!;
  for (const name of ['hat_bellhop', 'hat_chef', 'hat_crown']) node(name).visible = name === `hat_${hat}`;
  const eyes = node('eyes_open');
  const pupils = [node('pupil_L'), node('pupil_R')].map((p) => ({ p, home: p.position.clone() }));
  const lids = [node('eye_L'), node('eye_R')];

  // The head turns toward the pointer on its own pivot, on top of whatever the clip is doing.
  const head = node('head');
  const neck = new THREE.Group();
  const offset = new THREE.Group();
  neck.position.copy(head.position);
  offset.position.copy(head.position).negate();
  head.parent!.add(neck);
  neck.add(offset);
  offset.add(head);

  const mixer = new THREE.AnimationMixer(kip);
  const actions = new Map(gltf.animations.map((c) => [c.name, mixer.clipAction(c)]));

  let base = mood;
  let current: THREE.AnimationAction | undefined;
  let face: Face = 'open';
  let queue: Beat[] = []; // one-off beats (greeting, taps) played before the routine resumes
  let step = 0;
  let left = 0;
  let busy = false;
  let quiet = 0;
  let dozing = false;

  function show(next: Beat) {
    const action = actions.get(next.clip);
    if (!action) return;
    left = next.secs;
    if (action !== current) {
      action.reset().play();
      if (current) current.crossFadeTo(action, still ? 0 : 0.25, false);
      current = action;
    }

    face = next.face ?? 'open';
    eyes.visible = face === 'open' || face === 'wide';
    for (const name of ['happy', 'closed', 'dizzy']) node(`eyes_${name}`).visible = face === name;
    node('brows_sad').visible = !!next.brows;
    node('mouth_open').visible = !!next.mouth;
    for (const name of ['magnifier', 'wrench', 'cloche', 'key']) node(`prop_${name}`).visible = next.prop === name;
    for (const { p } of pupils) p.scale.setScalar(face === 'wide' ? 0.75 : 1);
    onFx?.(next.fx ?? null);

    if (still) {
      // Reduced motion: hold one representative frame of the pose.
      mixer.stopAllAction();
      action.reset().play();
      mixer.update(action.getClip().duration * 0.45);
      renderer.render(scene, camera);
    }
  }

  function advance() {
    const next = queue.shift();
    busy = !!next;
    if (next) return show(next);
    const routine = ROUTINES[base];
    show(routine[step++ % routine.length]);
  }

  /** Drop whatever is playing and do these beats first. */
  function interrupt(...beats: Beat[]) {
    if (still || base === 'cover') return;
    queue = beats;
    dozing = false;
    advance();
  }

  const target = new THREE.Vector2();
  const gaze = new THREE.Vector2();
  const onPointer = (e: PointerEvent) => {
    quiet = 0;
    if (dozing) interrupt(POKED);
    const box = renderer.domElement.getBoundingClientRect();
    const dx = e.clientX - (box.left + box.width / 2);
    const dy = e.clientY - (box.top + box.height * 0.45);
    const reach = Math.max(1, Math.hypot(dx, dy) / 260);
    target.set(dx / 260 / reach, -dy / 260 / reach);
  };

  // Hovering any button or link on the page gets a little cheer.
  let lastCheer = 0;
  const onHover = (e: PointerEvent) => {
    const control = (e.target as Element | null)?.closest?.('a, button');
    if (!control || control.contains(host) || busy || performance.now() - lastCheer < 6000) return;
    lastCheer = performance.now();
    interrupt(CHEER);
  };
  const taps: number[] = [];
  let tapCount = 0;

  const clock = new THREE.Clock();
  let nextBlink = 2;
  let frame = 0;
  let onScreen = true;

  function tick() {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.1);
    mixer.update(dt);
    left -= dt;
    if (left <= 0) advance();
    quiet += dt;
    if (quiet > DOZE_AFTER && !dozing && base === 'idle') {
      interrupt(...DOZE);
      dozing = true;
    }

    gaze.lerp(target, Math.min(1, dt * 9));
    const watching = eyes.visible ? 1 : 0; // closed eyes do not follow anything
    for (const { p, home } of pupils) p.position.set(home.x + gaze.x * 0.07, home.y + gaze.y * 0.09, home.z);
    neck.rotation.set(-gaze.y * 0.3 * watching, gaze.x * 0.35 * watching, 0);

    nextBlink -= dt;
    const open = nextBlink < 0.14 ? Math.max(0.08, Math.abs(nextBlink - 0.07) / 0.07) : 1;
    const wide = face === 'wide' ? 1.16 : 1;
    for (const lid of lids) lid.scale.set(wide, open * wide, 1);
    if (nextBlink < 0) nextBlink = 2 + Math.random() * 3;

    renderer.render(scene, camera);
  }

  function setRunning(run: boolean) {
    cancelAnimationFrame(frame);
    if (run && !still) {
      clock.getDelta(); // drop the time spent paused
      tick();
    }
  }

  const observer = new IntersectionObserver(([entry]) => {
    onScreen = entry.isIntersecting;
    setRunning(onScreen);
  });

  host.appendChild(renderer.domElement);
  if (greet && base === 'idle') queue = [ROUTINES.wave[0]];
  advance();
  if (!still) {
    window.addEventListener('pointermove', onPointer, { passive: true });
    document.addEventListener('pointerover', onHover, { passive: true });
  }
  observer.observe(host);
  renderer.render(scene, camera);

  return {
    setMood(next) {
      if (next === base) return;
      base = next;
      step = 0;
      queue = [];
      dozing = false;
      advance();
    },
    tap() {
      const now = performance.now();
      taps.push(now);
      while (now - taps[0] > 2000) taps.shift();
      interrupt(taps.length >= 4 ? DIZZY : TAPS[tapCount++ % TAPS.length]);
    },
    poke() {
      if (!busy) interrupt(POKED);
    },
    dispose() {
      setRunning(false);
      observer.disconnect();
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('pointerover', onHover);
      mixer.stopAllAction();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
