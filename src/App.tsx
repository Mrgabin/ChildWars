import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GameEngine } from './game/engine';
import { DEFAULT_AIM_POSE, DEFAULT_HELD_POSE } from './game/item';
import type { GamePhase, HeldPose, HudState } from './game/types';

function wrapDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180 && deg > 0) d = 180;
  return Math.round(d);
}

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
    hasWaterGun: false,
    canPickupWaterGun: false,
    calibratingGun: false,
    aimingGun: false,
    x: 0,
    y: 0,
    z: 0,
  });

  const [heldPose, setHeldPose] = useState<HeldPose>(() => ({ ...DEFAULT_HELD_POSE }));
  const [aimPose, setAimPose] = useState<HeldPose>(() => ({ ...DEFAULT_AIM_POSE }));
  const [copied, setCopied] = useState(false);

  const phaseRef = useRef<GamePhase>(phase);
  phaseRef.current = phase;

  const isAimMode = hudState.aimingGun;
  const activePose = isAimMode ? aimPose : heldPose;

  const updatePoseField = useCallback(
    <K extends keyof HeldPose>(key: K, value: HeldPose[K]) => {
      if (isAimMode) {
        setAimPose((prev) => {
          const next = { ...prev, [key]: value };
          engineRef.current?.setAimPose(next);
          return next;
        });
      } else {
        setHeldPose((prev) => {
          const next = { ...prev, [key]: value };
          engineRef.current?.setHeldPose(next);
          return next;
        });
      }
    },
    [isAimMode],
  );

  const rotateAxisBy90 = useCallback(
    (axis: 'rotX' | 'rotY' | 'rotZ') => {
      if (isAimMode) {
        setAimPose((prev) => {
          const next = { ...prev, [axis]: wrapDeg(prev[axis] + 90) };
          engineRef.current?.setAimPose(next);
          return next;
        });
      } else {
        setHeldPose((prev) => {
          const next = { ...prev, [axis]: wrapDeg(prev[axis] + 90) };
          engineRef.current?.setHeldPose(next);
          return next;
        });
      }
    },
    [isAimMode],
  );

  const resetActivePose = useCallback(() => {
    if (isAimMode) {
      const next = { ...DEFAULT_AIM_POSE };
      setAimPose(next);
      engineRef.current?.setAimPose(next);
    } else {
      const next = { ...DEFAULT_HELD_POSE };
      setHeldPose(next);
      engineRef.current?.setHeldPose(next);
    }
  }, [isAimMode]);

  const poseCode = useMemo(
    () =>
      JSON.stringify({
        mode: isAimMode ? 'aim' : 'hip',
        pos: [
          Number(activePose.posX.toFixed(2)),
          Number(activePose.posY.toFixed(2)),
          Number(activePose.posZ.toFixed(2)),
        ],
        rotDeg: [activePose.rotX, activePose.rotY, activePose.rotZ],
        scale: Number(activePose.scale.toFixed(2)),
      }),
    [activePose, isAimMode],
  );

  const copyPoseCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(poseCode);
      setCopied(true);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = poseCode;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
    }
    window.setTimeout(() => setCopied(false), 2000);
  }, [poseCode]);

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
    <div
      className="relative w-screen h-screen overflow-hidden bg-[#0e1318] text-slate-100"
      onContextMenu={(e) => e.preventDefault()}
    >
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

          {/* Left-side live watergun calibration drawer */}
          {hudState.hasWaterGun && hudState.calibratingGun && (
            <div
              className="absolute top-12 left-3 w-72 max-h-[calc(100vh-5rem)] overflow-y-auto rounded-lg border border-slate-700/80 p-3 space-y-2.5 text-xs pointer-events-auto"
              style={{ background: 'rgba(10, 14, 22, 0.92)' }}
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="font-semibold text-amber-300">Réglage du pistolet</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setCalibratingGun(false);
                  }}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer"
                >
                  Fermer [G]
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setAimingGun(false);
                  }}
                  className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                    !isAimMode
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Position normale
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    engineRef.current?.setAimingGun(true);
                  }}
                  className={`py-1 rounded border text-[11px] font-semibold cursor-pointer transition-colors ${
                    isAimMode
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                  }`}
                >
                  Visée (Clic droit)
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Position dans la main
                </div>
                {(
                  [
                    ['posX', 'Gauche / Droite (X)', -0.6, 0.6, 0.01],
                    ['posY', 'Bas / Haut (Y)', -0.6, 0.6, 0.01],
                    ['posZ', 'Avant / Arrière (Z)', -1.0, -0.1, 0.01],
                  ] as const
                ).map(([key, label, min, max, step]) => (
                  <label key={key} className="block space-y-0.5">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <span className="font-mono tabular-nums text-amber-200">
                        {activePose[key].toFixed(2)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={activePose[key]}
                      onChange={(e) => updatePoseField(key, Number(e.target.value))}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </label>
                ))}
              </div>

              <div className="space-y-1.5 pt-1 border-t border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Rotation (degrés)
                </div>
                {(
                  [
                    ['rotX', 'Inclinaison (X)'],
                    ['rotY', 'Orientation (Y)'],
                    ['rotZ', 'Roulis (Z)'],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-300">{label}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono tabular-nums text-amber-200">
                          {activePose[key]}°
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            rotateAxisBy90(key);
                          }}
                          className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-200 cursor-pointer"
                        >
                          +90°
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={-180}
                      max={180}
                      step={1}
                      value={activePose[key]}
                      onChange={(e) => updatePoseField(key, Number(e.target.value))}
                      className="w-full accent-amber-400 cursor-pointer"
                    />
                  </div>
                ))}
              </div>

              <div className="pt-1 border-t border-slate-800">
                <label className="block space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">Taille (Échelle)</span>
                    <span className="font-mono tabular-nums text-amber-200">
                      {activePose.scale.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={1.8}
                    step={0.02}
                    value={activePose.scale}
                    onChange={(e) => updatePoseField('scale', Number(e.target.value))}
                    className="w-full accent-amber-400 cursor-pointer"
                  />
                </label>
              </div>

              <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  {isAimMode ? 'Code visée à me renvoyer' : 'Code normal à me renvoyer'}
                </div>
                <pre className="select-all font-mono text-[10px] leading-snug bg-slate-950 border border-slate-800 rounded p-2 text-amber-200 break-all whitespace-pre-wrap">
                  {poseCode}
                </pre>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      copyPoseCode();
                    }}
                    className="flex-1 py-1.5 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] cursor-pointer transition-colors"
                  >
                    {copied ? 'Code copié !' : 'Copier le code'}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      resetActivePose();
                    }}
                    className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 font-medium text-[11px] cursor-pointer transition-colors"
                  >
                    Réinitialiser
                  </button>
                </div>
              </div>
            </div>
          )}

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

          {/* Contextual pickup prompt */}
          {hudState.canPickupWaterGun && (
            <div className="absolute left-1/2 top-[56%] -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/85 border border-amber-400/70 text-xs font-semibold text-amber-200 whitespace-nowrap">
              [E] Ramasser le pistolet à eau
            </div>
          )}

          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded bg-slate-950/75 border border-slate-700/60 text-[11px] text-slate-200 whitespace-nowrap">
            {hudState.calibratingGun
              ? 'Réglage actif · Clic droit Visée/Normal · [G] Fermer et reprendre la vue'
              : hudState.hasWaterGun
                ? `${hudState.aimingGun ? 'Visée active' : 'Pistolet en main'} · [Clic droit] Viser · [G] Ajuster · [F] Lâcher · ZQSD`
                : hudState.pointerLocked
                  ? 'ZQSD · Maj Courir · Ctrl Accroupir · Espace Saut · [E] Ramasser · Échap Pause'
                  : 'Cliquez (ou glissez) pour orienter · ZQSD · [E] Ramasser · Échap Pause'}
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
                <span className="text-slate-400">Ramasser / Lâcher l'objet</span>
                <span className="font-mono text-amber-300">E / F</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Viser (pistolet en main)</span>
                <span className="font-mono text-amber-300">Clic droit</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Ajuster l'objet en main</span>
                <span className="font-mono text-amber-300">G</span>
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
