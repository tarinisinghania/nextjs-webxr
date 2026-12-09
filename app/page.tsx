// Runs on the client: 3D graphics, WebXR and Web Audio are browser-only.
'use client';

import { useEffect, useRef, useState } from 'react';
import { Canvas } from '@react-three/fiber';
import { XR, createXRStore } from '@react-three/xr';

import { Scene, type LayerInfo } from './components/Scene';
import { SeismicAudio } from './components/seismic-audio';

// Manages the WebXR session state, and renders its own "Enter XR" button.
const store = createXRStore();

export default function Home() {
  // Which phase you're standing in — Scene reports this as you move
  const [at, setAt] = useState<LayerInfo>(null);
  const [onRing, setOnRing] = useState(false);   // standing on a door, F to drop
  const [audible, setAudible] = useState(false);
  const [vr, setVr] = useState<'idle' | 'in' | 'unsupported'>('idle');
  const audio = useRef<SeismicAudio | null>(null);

  // Ask up front whether this device can do VR at all, so the button tells the
  // truth before it is pressed rather than after.
  useEffect(() => {
    const xr = (navigator as Navigator & { xr?: { isSessionSupported(m: string): Promise<boolean> } }).xr;
    if (!xr) { setVr('unsupported'); return; }
    xr.isSessionSupported('immersive-vr')
      .then((ok) => { if (!ok) setVr('unsupported'); })
      .catch(() => setVr('unsupported'));
  }, []);

  // createXRStore() does NOT render a button of its own — you call enterVR()
  // yourself. On a machine with no headset it REJECTS ("the specified session
  // configuration is not supported"), it does not resolve with undefined, so
  // without the catch the click does nothing at all and looks broken.
  const enterVR = async () => {
    try {
      const session = await store.enterVR();
      setVr(session ? 'in' : 'unsupported');
    } catch {
      setVr('unsupported');
    }
  };

  if (!audio.current && typeof window !== 'undefined') audio.current = new SeismicAudio();

  // Browsers refuse to make a sound until the page has been interacted with,
  // so the audio context is created on the first click or key, not on mount.
  useEffect(() => {
    const wake = () => {
      audio.current?.start();
      setAudible(true);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
      audio.current?.stop();
    };
  }, []);

  // the layer you're in IS the sound: same object, same numbers
  useEffect(() => { audio.current?.goTo(at); }, [at]);

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', background: '#000' }}>
      {/*
        flat: no tone mapping, so the strata keep their true colours
        far:  the stack is ~280 units deep at full zoom-out
        No OrbitControls — Scene drives the camera itself, and a default
        control would overwrite it every frame.
      */}
      <Canvas flat camera={{ position: [140, 40, 140], fov: 60, near: 0.1, far: 2000 }}>
        <XR store={store}>
          <Scene onLayer={setAt} onReady={setOnRing} />
        </XR>
      </Canvas>

      <button onClick={enterVR} disabled={vr === 'unsupported'} style={ui.vr}>
        {vr === 'unsupported' ? 'No headset here' : vr === 'in' ? 'In VR' : 'Enter VR'}
      </button>

      <div style={ui.panel}>
        {at ? (
          <>
            <div style={ui.phase}>{at.phase}</div>
            <div style={ui.route}>{at.route}</div>
            <div style={ui.meta}>
              <span style={ui.strong}>{at.depth}</span>
              <span style={ui.rule} />
              <span>{at.index} / {at.count}</span>
            </div>
            <div style={ui.note}>{at.note}</div>

            {/* the same numbers the audio is synthesised from */}
            <div style={ui.readout}>
              <Row label="Vp" value={`${at.vp.toFixed(2)} km/s`} />
              <Row label="Vs" value={at.vs > 0 ? `${at.vs.toFixed(2)} km/s` : '0 — no shear'} dim={at.vs === 0} />
              <Row label="Qμ" value={String(at.q)} />
            </div>
          </>
        ) : (
          <>
            <div style={ui.phase}>Outside</div>
            <div style={ui.route}>Six routes, six destinations</div>
            <div style={ui.note}>Press E to go in</div>
          </>
        )}
      </div>

      {/* only shown when you're actually standing on a ring */}
      {onRing && <div style={ui.prompt}>Press F to descend</div>}

      <div style={ui.hint}>
        E — step inside · WASD — walk · F — descend · drag — look · scroll — zoom · esc — back out
        {!audible && ' · click anywhere for sound'}
      </div>
    </div>
  );
}

function Row({ label, value, dim }: { label: string; value: string; dim?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 10 }}>
      <span style={{ width: 28, color: '#5E574F' }}>{label}</span>
      <span style={{ color: dim ? '#E0699A' : '#9A9185' }}>{value}</span>
    </div>
  );
}

const mono = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  letterSpacing: '1.6px',
  textTransform: 'uppercase' as const,
};

const ui = {
  panel: {
    position: 'absolute' as const, left: 24, top: 22,
    pointerEvents: 'none' as const, maxWidth: 320,
  },
  phase: {
    ...mono, fontSize: 30, letterSpacing: '2px', lineHeight: 1,
    color: '#F2EDE4', fontWeight: 700,
  },
  route: { ...mono, fontSize: 11, lineHeight: 1.5, marginTop: 10, color: '#E0699A' },
  meta: {
    ...mono, fontSize: 10, lineHeight: 1.5, marginTop: 14,
    color: '#8A8178', display: 'flex', alignItems: 'center', gap: 10,
  },
  strong: { color: '#C9C0B2' },
  rule: { flex: '0 0 24px', height: 1, background: '#3A352F' },
  note: {
    fontFamily: 'Georgia, "Times New Roman", serif', fontSize: 15,
    fontStyle: 'italic' as const, lineHeight: 1.4, marginTop: 16, color: '#A79C8E',
  },
  readout: {
    ...mono, fontSize: 10, lineHeight: 1.9, marginTop: 20,
    paddingTop: 14, borderTop: '1px solid #2B2724',
  },
  hint: {
    ...mono, position: 'absolute' as const, left: 24, bottom: 20,
    fontSize: 10, color: '#6A635B', pointerEvents: 'none' as const,
  },
  vr: {
    ...mono, position: 'absolute' as const, right: 24, top: 22, zIndex: 10,
    fontSize: 11, fontWeight: 700, color: '#1A1512', background: '#E0699A',
    border: 0, padding: '11px 18px', borderRadius: 2, cursor: 'pointer',
  },
  prompt: {
    ...mono, position: 'absolute' as const, left: '50%', bottom: 76,
    transform: 'translateX(-50%)', fontSize: 11, color: '#1A1512',
    background: '#E0699A', padding: '9px 16px', borderRadius: 2,
    pointerEvents: 'none' as const, whiteSpace: 'nowrap' as const,
  },
};