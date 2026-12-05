import { useCallback, useEffect, useRef, useState } from 'react';
import { GameEngine } from './game/engine';
import type { GamePhase, HudState } from './game/types';

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<GameEngine | null>(null);

  const [phase, setPhase] = useState<GamePhase>('playing');
  const [hudState, setHudState] = useState<HudState>({
    pointerLocked: false,
    loaded: false,
    loadError: null,
    noclip: false,
    crouching: false,
    sprinting: false,
    x: 0,
    y: 0,
    z: 0,
  });

  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;

  const resumeGame = useCallback(() => {
    setPhase('playing');
    engineRef.current?.setPhase('playing');
  }, []);

  const resetPosition = useCallback(() => {
    engineRef.current?.resetPlayer();
    setPhase('playing');
    engineRef.current?.setPhase('playing');
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const engine = new GameEngine(container, {
      onStateChange: (next) => setHudState(next),
      onRequestPause: () => {
        if (phaseRef.current === 'playing') {
          setPhase('paused');
          engine.setPhase('paused');
        }
      },
    });

    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (phaseRef.current === 'paused' && e.code === 'Escape') {
        resumeGame();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [resumeGame]);

  const postureLabel = hudState.crouching
    ? 'Accroupi [Ctrl]'
    : hudState.sprinting
      ? 'Course [Maj]'
      : 'Debout';

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100">
      <div ref={mountRef} className="absolute inset-0 cursor-crosshair" />

      {!hudState.loaded && (
        <div
          className="absolute inset-0 flex items-center justify-center p-6 pointer-events-auto"
          style={{ background: 'rgba(10, 14, 20, 0.72)' }}
        >
          {hudState.loadError ? (
            <p className="px-4 py-2 rounded bg-red-950/90 border border-red-600/60 text-sm text-red-200">
              {hudState.loadError}
            </p>
          ) : (
            <p className="px-4 py-2 rounded bg-slate-950/85 border border-slate-700/70 text-sm text-slate-200">
              Chargement de DiningRoom...
            </p>
          )}
        </div>
      )}

      {hudState.loaded && phase === 'playing' && (
        <div className="absolute inset-0 pointer-events-none">
          {/* Top-left minimal posture, coords & passe-murs status */}
          <div className="absolute top-3 left-3 px-3 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] font-mono tabular-nums text-slate-200 flex items-center gap-3">
            <span>
              X {hudState.x.toFixed(1)} · Y {hudState.y.toFixed(1)} · Z {hudState.z.toFixed(1)}
            </span>
            <span className={hudState.crouching || hudState.sprinting ? 'text-amber-300 font-semibold' : 'text-slate-300'}>
              {postureLabel}
            </span>
            <span className={hudState.noclip ? 'text-amber-300 font-semibold' : 'text-slate-400'}>
              [N] {hudState.noclip ? 'Passe-murs ACTIF' : 'Collisions'}
            </span>
          </div>

          {/* Crosshair */}
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 opacity-80">
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="9" cy="9" r="1.5" fill="#f8fafc" />
              <line x1="9" y1="2" x2="9" y2="5.5" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="9" y1="12.5" x2="9" y2="16" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="2" y1="9" x2="5.5" y2="9" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
              <line x1="12.5" y1="9" x2="16" y2="9" stroke="#f8fafc" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </div>

          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] text-slate-200 whitespace-nowrap">
            {hudState.pointerLocked
              ? 'ZQSD · Maj Courir · Ctrl Accroupir · Espace Saut · O/U/I/K/J/L ±0,5m · N Passe-murs · Échap Pause'
              : 'Cliquez (ou glissez) pour orienter · ZQSD · Maj Courir · Ctrl Accroupir · Espace Saut · Échap Pause'}
          </div>
        </div>
      )}

      {hudState.loaded && phase === 'paused' && (
        <div
          className="absolute inset-0 flex items-center justify-center p-4 pointer-events-auto"
          style={{ background: 'rgba(10, 14, 20, 0.65)' }}
        >
          <div className="w-full max-w-sm rounded-lg bg-slate-900/95 border border-slate-700/80 p-5 space-y-4">
            <h2 className="text-lg font-bold text-slate-100 text-center">Pause — DiningRoom</h2>
            <div className="rounded bg-slate-950/80 border border-slate-800 p-3 text-xs text-slate-300 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-400">Déplacement</span>
                <span className="font-mono text-slate-100">Z Q S D · Espace Saut</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Courir (avec son)</span>
                <span className="font-mono text-amber-300">Maj (Shift)</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Accroupir (avec son)</span>
                <span className="font-mono text-amber-300">Ctrl</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Monter / Descendre (±0,5 m)</span>
                <span className="font-mono text-slate-100">O / U</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Traverser Avant/Arr/G/D (±0,5 m)</span>
                <span className="font-mono text-slate-100">I / K / J / L</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Passe-murs (vol Espace / Ctrl)</span>
                <span className="font-mono text-slate-100">N</span>
              </div>
            </div>
            <div className="flex flex-col gap-2.5">
              <button
                type="button"
                onClick={resumeGame}
                className="w-full py-2.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm cursor-pointer transition-colors"
              >
                Reprendre
              </button>
              <button
                type="button"
                onClick={resetPosition}
                className="w-full py-2.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 font-medium text-sm cursor-pointer transition-colors"
              >
                Réinitialiser la position
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
