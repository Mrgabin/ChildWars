import { useState } from 'react';
import {
  ArrowRight,
  Check,
  Clock,
  Copy,
  Gamepad2,
  Heart,
  Keyboard,
  MapPin,
  Play,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  Swords,
  UserRound,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import {
  BOMB_VARIANT_IDS,
  BOMB_VARIANTS,
  normalizeBombPool,
  type BombVariantId,
} from '../game/bombVariants';
import { AVAILABLE_SKINS, getSkinOption } from '../game/playerModel';
import {
  ALL_ROOM_ITEMS,
  getMaxPlayersForMode,
  getMaxPlayersForQueue,
  ROOM_ITEM_LABELS,
  type AudioVolumes,
  type GameSettings,
  type KamikazeTeamSize,
  type KeyAction,
  type KeyBindings,
  type MapId,
  type MatchMode,
  type MultiplayerRoomState,
  type QueueMode,
  type RoomConfig,
  type RoomItemId,
  type TeamId,
} from '../game/types';

export interface KeyActionItem {
  action: KeyAction;
  label: string;
  group: 'move' | 'actions';
}

interface HomeScreenProps {
  playerName: string;
  playerSkin: string;
  audioVolumes: AudioVolumes;
  gameSettings: GameSettings;
  keyBindings: KeyBindings;
  keyActionItems: KeyActionItem[];
  rebindingAction: KeyAction | null;
  roomCodeInput: string;
  mpState: MultiplayerRoomState;
  onRoomCodeInputChange: (value: string) => void;
  onPlayerNameChange: (value: string) => void;
  onPlayerSkinChange: (skinId: string) => void;
  onUpdateAudioVolume: (key: keyof AudioVolumes, value: number) => void;
  onResetAudioVolumes: () => void;
  onUpdateGameSetting: <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => void;
  onResetGameSettings: () => void;
  onStartRebind: (action: KeyAction | null) => void;
  onResetKeyBindings: () => void;
  onStartSolo: () => void;
  onStartSoloKamikaze: () => void;
  onStartMatchmaking: (mode: QueueMode) => void;
  onCancelMatchmaking: () => void;
  onCreateWaitingRoom: () => void;
  onJoinRoom: (roomCode: string) => void;
  onUpdateRoomConfig: (config: Partial<RoomConfig>) => void;
  onSwitchTeam: (team: TeamId) => void;
  onStartLobbyMatch: () => void;
  onLeaveLobby: () => void;
}

type ActiveModal = null | 'arena' | 'multiplayer' | 'settings';
type SettingsTab = 'audio' | 'keys' | 'profile';

const MODE_LABELS: Record<MatchMode, string> = {
  '1v1': '1v1 Duel',
  '2v2': '2v2 Équipes',
  '3v3': '3v3 Équipes',
  '1v1_knife': '1v1 Couteau',
  kamikaze: 'Kamikaze',
  ffa: 'Chacun pour soi',
};

const QUEUE_LABELS: Record<QueueMode, string> = {
  '1v1': '1v1 Duel',
  '2v2': '2v2 Équipes',
  '3v3': '3v3 Équipes',
  '1v1_knife': '1v1 Couteau',
  kamikaze_1v1: 'Kamikaze 1v1',
  kamikaze_2v2: 'Kamikaze 2v2',
  kamikaze_3v3: 'Kamikaze 3v3',
  kamikaze_4v4: 'Kamikaze 4v4',
  kamikaze_5v5: 'Kamikaze 5v5',
};

const DURATION_OPTIONS = [
  { sec: 60, label: '1 min' },
  { sec: 120, label: '2 min' },
  { sec: 180, label: '3 min' },
  { sec: 300, label: '5 min' },
  { sec: 420, label: '7 min' },
  { sec: 600, label: '10 min' },
] as const;

const PAIN_OPTIONS = [100, 150, 200, 300, 500] as const;

const MAP_OPTIONS: { id: MapId; label: string; subtitle: string }[] = [
  { id: 'diningroom', label: 'Salle à manger', subtitle: 'Tables, chaises et cachettes' },
  { id: 'basketball', label: 'Terrain Basketball', subtitle: 'Grand terrain ouvert & paniers' },
  { id: 'squidgamemap', label: 'Squid Game', subtitle: 'Arène Kamikaze · 20 bombes' },
];

export function HomeScreen({
  playerName,
  playerSkin,
  audioVolumes,
  gameSettings,
  keyBindings,
  keyActionItems,
  rebindingAction,
  roomCodeInput,
  mpState,
  onRoomCodeInputChange,
  onPlayerNameChange,
  onPlayerSkinChange,
  onUpdateAudioVolume,
  onResetAudioVolumes,
  onUpdateGameSetting,
  onResetGameSettings,
  onStartRebind,
  onResetKeyBindings,
  onStartSolo,
  onStartSoloKamikaze,
  onStartMatchmaking,
  onCancelMatchmaking,
  onCreateWaitingRoom,
  onJoinRoom,
  onUpdateRoomConfig,
  onSwitchTeam,
  onStartLobbyMatch,
  onLeaveLobby,
}: HomeScreenProps) {
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [arenaExpandedMode, setArenaExpandedMode] = useState<'classic' | 'kamikaze' | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('audio');
  const [copiedLobby, setCopiedLobby] = useState<'code' | 'link' | null>(null);

  const selectedSkin = getSkinOption(playerSkin);
  const inWaitingLobby = Boolean(mpState.roomCode && mpState.lobbyStatus === 'waiting');
  const isMatchmakingModalOpen = Boolean(mpState.matchmaking.searching || mpState.matchmaking.error);
  const isLobbyHost = Boolean(mpState.selfId && mpState.hostId === mpState.selfId);
  const isKamikazeMode = mpState.config.mode === 'kamikaze';
  const isTeamMatchMode =
    mpState.config.mode === '2v2' || mpState.config.mode === '3v3' || isKamikazeMode;
  const isKnifeOnlyMode = mpState.config.mode === '1v1_knife';

  const copyLobbyValue = async (value: string, kind: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedLobby(kind);
    window.setTimeout(() => setCopiedLobby(null), 1800);
  };

  const syncLabel = 'Mode invité · Sauvegarde locale';

  const closeModal = () => {
    onStartRebind(null);
    setArenaExpandedMode(null);
    setActiveModal(null);
  };

  return (
    <div className="relative z-10 w-full h-full flex flex-col justify-between p-4 sm:p-7 lg:p-9 pointer-events-none">
      {/* Top Bar: Brand metadata + Account Bar */}
      <header className="flex flex-wrap items-start justify-between gap-4 pointer-events-auto">
        <div className="space-y-1">
          <div className="text-xs font-bold uppercase tracking-[0.18em] text-[#ffd166] drop-shadow-[0_2px_0_rgba(8,14,28,0.9)]">
            Arène 3D Multijoueur · Terrain & Salle à Manger
          </div>
          <div className="text-xs font-semibold text-slate-100 drop-shadow-[0_1px_2px_rgba(8,14,28,0.95)]">
            {syncLabel}
          </div>
        </div>

        {/* Account Quick Card */}
        <div className="flex items-center gap-2.5 bg-[#121f3d] border-[3px] border-[#0a1326] rounded-2xl px-3.5 py-2 shadow-[0_6px_0_#070d1b]">
          <div
            className="w-9 h-9 rounded-xl border-2 border-[#0a1326] flex items-center justify-center font-display font-bold text-slate-950 text-base shrink-0 shadow-[inset_0_2px_0_rgba(255,255,255,0.45)]"
            style={{ backgroundColor: selectedSkin.accentHex }}
          >
            {(playerName || 'J').slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 pr-1">
            <div className="text-sm font-extrabold text-white truncate max-w-[140px]">
              {playerName || 'Joueur'}
            </div>
            <div className="text-[11px] font-semibold text-sky-200 truncate max-w-[170px]">
              Mode Invité · {selectedSkin.label}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsTab('profile');
              setActiveModal('settings');
            }}
            className="px-3.5 py-2 rounded-xl bg-[#ffd166] hover:bg-[#ffe08a] text-[#0b1326] font-display font-bold text-xs sm:text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#b77d0b] active:translate-y-0.5 active:shadow-[0_1px_0_#b77d0b] cursor-pointer transition-all duration-150 flex items-center gap-1.5"
          >
            <UserRound className="w-4 h-4" />
            <span>Profil invité</span>
          </button>
        </div>
      </header>

      {/* Center / Left Playful Arcade Stack */}
      <main className="my-auto max-w-xl space-y-6 pointer-events-auto">
        {/* Title Lockup */}
        <div className="space-y-2">
          <div className="inline-block -rotate-2 bg-[#ff4d6d] border-[3px] border-[#0a1326] rounded-xl px-3.5 py-1 shadow-[0_4px_0_#8f1130] text-xs font-display font-bold uppercase tracking-wider text-white">
            Édition Jouets & Chaos
          </div>
          <h1
            className="font-display font-bold text-5xl sm:text-6xl lg:text-7xl tracking-tight text-white leading-[0.95]"
            style={{
              textShadow:
                '0 4px 0 #0a1326, 0 8px 0 #1b3260, 0 14px 24px rgba(4, 9, 22, 0.72)',
              WebkitTextStroke: '2px #0a1326',
            }}
          >
            CHILD<span className="text-[#ffd166]">WARS</span>
          </h1>
          <p className="text-sm sm:text-base font-semibold text-slate-100 max-w-md leading-snug drop-shadow-[0_2px_4px_rgba(6,11,24,0.95)]">
            Affrontez vos amis en miniature avec pistolets à peinture, Nerf, grenades et mini-voitures téléguidées.
          </p>
        </div>

        {/* Direct Invite Banner if URL has ?room=CODE */}
        {roomCodeInput.trim().length > 0 && !inWaitingLobby && (
          <div className="bg-[#122446] border-[3px] border-[#0a1326] rounded-2xl p-3.5 shadow-[0_7px_0_#070d1b] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#5eead4]">
                Invitation détectée
              </div>
              <div className="text-sm font-bold text-white">
                Salon <span className="font-mono text-[#ffd166] tracking-widest">{roomCodeInput}</span> prêt à rejoindre
              </div>
            </div>
            <button
              type="button"
              disabled={mpState.connecting}
              onClick={() => onJoinRoom(roomCodeInput)}
              className="px-4 py-2 rounded-xl bg-[#2dd4bf] hover:bg-[#5eead4] disabled:opacity-60 text-[#07131e] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#0f766e] active:translate-y-0.5 cursor-pointer transition-all flex items-center gap-1.5"
            >
              <span>{mpState.connecting ? 'Connexion...' : 'Rejoindre maintenant'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Original Chunky Toy-Slab Action Buttons */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {/* Primary Enter Arena (Matchmaking 1v1 / 2v2 / 3v3 + Solo) */}
          <button
            type="button"
            onClick={() => {
              setArenaExpandedMode(null);
              setActiveModal('arena');
            }}
            className="sm:col-span-2 group relative text-left px-5 py-4 rounded-2xl bg-gradient-to-b from-[#ffca3a] to-[#ff8c1a] hover:from-[#ffd65c] hover:to-[#ff9c33] text-[#111827] border-[3px] border-[#0a1326] shadow-[0_8px_0_#9b4400,inset_0_3px_0_rgba(255,255,255,0.55)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_3px_0_#9b4400] cursor-pointer transition-all duration-150 flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-xl bg-[#fff7d6] border-2 border-[#0a1326] flex items-center justify-center shadow-[0_3px_0_rgba(10,19,38,0.3)] group-hover:scale-105 transition-transform">
                <Play className="w-6 h-6 fill-[#e65100] text-[#e65100] ml-0.5" />
              </div>
              <div>
                <div className="font-display font-bold text-xl sm:text-2xl leading-none tracking-tight">
                  ENTRER DANS L’ARÈNE
                </div>
                <div className="text-xs sm:text-sm font-bold text-[#4a2100] mt-1">
                  Classique (2/4/6 joueurs) · 1v1 Couteau · Kamikaze ou Solo · {playerName || 'Joueur'}
                </div>
              </div>
            </div>
            <ArrowRight className="w-6 h-6 shrink-0 group-hover:translate-x-1 transition-transform" />
          </button>

          {/* Multiplayer */}
          <button
            type="button"
            onClick={() => setActiveModal('multiplayer')}
            className="sm:col-span-2 group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#38bdf8] to-[#0284c7] hover:from-[#5cd0ff] hover:to-[#0ea5e9] text-white border-[3px] border-[#0a1326] shadow-[0_7px_0_#074f78,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#074f78] cursor-pointer transition-all duration-150 flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-[#e0f2fe] border-2 border-[#0a1326] flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-[#0369a1]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-lg leading-tight drop-shadow-[0_1px_0_rgba(7,35,61,0.6)]">
                MULTIJOUEUR
              </div>
              <div className="text-xs font-semibold text-sky-100 truncate">
                Salon privé & règles sur mesure
              </div>
            </div>
          </button>

          {/* Settings */}
          <button
            type="button"
            onClick={() => {
              setSettingsTab('audio');
              setActiveModal('settings');
            }}
            className="group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#a78bfa] to-[#7c3aed] hover:from-[#bba5fc] hover:to-[#8b5cf6] text-white border-[3px] border-[#0a1326] shadow-[0_7px_0_#4c1d95,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#4c1d95] cursor-pointer transition-all duration-150 flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-[#ede9fe] border-2 border-[#0a1326] flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-5 h-5 text-[#5b21b6]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-lg leading-tight drop-shadow-[0_1px_0_rgba(39,14,89,0.6)]">
                PARAMÈTRES
              </div>
              <div className="text-xs font-semibold text-violet-100 truncate">
                Audio, touches et affichage
              </div>
            </div>
          </button>

          {/* Guest Profile Space */}
          <button
            type="button"
            onClick={() => {
              setSettingsTab('profile');
              setActiveModal('settings');
            }}
            className="group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#fb7185] to-[#e11d48] hover:from-[#fd8ea0] hover:to-[#f43f5e] text-white border-[3px] border-[#0a1326] shadow-[0_7px_0_#881337,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#881337] cursor-pointer transition-all duration-150 flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-[#ffe4e6] border-2 border-[#0a1326] flex items-center justify-center shrink-0">
              <Gamepad2 className="w-5 h-5 text-[#be123c]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-lg leading-tight drop-shadow-[0_1px_0_rgba(87,8,34,0.6)]">
                PROFIL INVITÉ
              </div>
              <div className="text-xs font-semibold text-rose-100 truncate">
                Pseudo, skin & sauvegarde locale
              </div>
            </div>
          </button>
        </div>
      </main>

      {/* Bottom Footer Hint */}
      <footer className="flex flex-wrap items-center justify-between gap-3 text-xs font-semibold text-slate-200 pointer-events-auto drop-shadow-[0_1px_2px_rgba(6,11,24,0.95)]">
        <div>
          Déplacements {keyBindings.forward.label}/{keyBindings.backward.label}/{keyBindings.left.label}/{keyBindings.right.label} · Saut {keyBindings.jump.label} · Ramasser {keyBindings.pickup.label}
        </div>
        <div className="text-[#ffd166]">
          Terrain 3D Basketball en arrière-plan
        </div>
      </footer>

      {/* MODAL: PRE-GAME WAITING LOBBY */}
      {inWaitingLobby && mpState.roomCode && (
        <div className="fixed inset-0 z-50 bg-[#070e1d]/85 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-5 sm:p-6 space-y-5 text-white">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-[#233a66] pb-3.5">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-[#34d399]">
                  Salon d’attente · Avant-partie
                </div>
                <h2 className="font-display font-bold text-2xl sm:text-3xl text-white flex flex-wrap items-center gap-2.5 mt-0.5">
                  <span>Code</span>
                  <span className="px-3 py-0.5 rounded-xl bg-[#0e1930] border-2 border-[#ffd166] font-mono tracking-widest text-[#ffd166]">
                    {mpState.roomCode}
                  </span>
                  <span className="text-sm font-sans font-bold px-2.5 py-1 rounded-xl bg-[#1d325c] border border-[#2f4d87] text-sky-200">
                    {mpState.players.length}/{mpState.maxPlayers} joueurs
                  </span>
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyLobbyValue(mpState.roomCode!, 'code')}
                  className="px-3 py-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] text-xs font-bold cursor-pointer flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5 text-[#ffd166]" />
                  <span>{copiedLobby === 'code' ? 'Code copié !' : 'Copier code'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const url = new URL(window.location.href);
                    url.searchParams.set('room', mpState.roomCode!);
                    void copyLobbyValue(url.toString(), 'link');
                  }}
                  className="px-3 py-2 rounded-xl bg-[#38bdf8] hover:bg-[#5cd0ff] text-[#07162b] border-2 border-[#0a1326] shadow-[0_3px_0_#0369a1] text-xs font-display font-bold cursor-pointer flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedLobby === 'link' ? 'Lien copié !' : 'Copier le lien d’invitation'}</span>
                </button>
              </div>
            </div>

            {mpState.error && (
              <div className="rounded-xl bg-[#4c1324] border-2 border-[#fb7185] px-3.5 py-2.5 text-xs font-semibold text-rose-100">
                {mpState.error}
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left Column: Connected Players & Team Switch */}
              <div className="lg:col-span-5 bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#38bdf8]">
                    Joueurs connectés ({mpState.players.length}/{mpState.maxPlayers})
                  </span>
                  <span className="text-[11px] font-bold text-slate-300">
                    {MODE_LABELS[mpState.config.mode]}
                  </span>
                </div>

                {isTeamMatchMode && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onSwitchTeam('blue')}
                      className="py-1.5 px-2.5 rounded-xl bg-[#163464] hover:bg-[#1d4685] border-2 border-[#38bdf8] text-xs font-bold text-sky-100 cursor-pointer"
                    >
                      Rejoindre Équipe Bleue
                    </button>
                    <button
                      type="button"
                      onClick={() => onSwitchTeam('red')}
                      className="py-1.5 px-2.5 rounded-xl bg-[#52182b] hover:bg-[#70223b] border-2 border-[#fb7185] text-xs font-bold text-rose-100 cursor-pointer"
                    >
                      Rejoindre Équipe Rouge
                    </button>
                  </div>
                )}

                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {mpState.players.map((p) => {
                    const isSelf = p.id === mpState.selfId;
                    const isHost = p.id === mpState.hostId;
                    const skinOpt = getSkinOption(p.skin);
                    return (
                      <div
                        key={p.id}
                        className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border-2 text-xs ${
                          isSelf
                            ? 'bg-[#13383a] border-[#34d399]'
                            : 'bg-[#162544] border-[#263c68]'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3.5 h-3.5 rounded-sm shrink-0 border border-white/40"
                            style={{ backgroundColor: skinOpt.accentHex }}
                          />
                          <div className="min-w-0">
                            <div className="font-bold text-white truncate flex items-center gap-1.5">
                              <span>{p.name}</span>
                              {isSelf && (
                                <span className="text-[10px] text-[#34d399] font-extrabold">(Vous)</span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-300 truncate">{skinOpt.label}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isTeamMatchMode && p.team && (
                            <span
                              className={`px-2 py-0.5 rounded-lg border text-[10px] font-extrabold ${
                                p.team === 'blue'
                                  ? 'bg-[#163464] border-[#38bdf8] text-sky-200'
                                  : 'bg-[#52182b] border-[#fb7185] text-rose-200'
                              }`}
                            >
                              {p.team === 'blue' ? 'Bleu' : 'Rouge'}
                            </span>
                          )}
                          {isHost && (
                            <span className="px-2 py-0.5 rounded-lg bg-[#ffd166] text-[#0a1326] text-[10px] font-extrabold">
                              Hôte
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pt-2 border-t border-[#223763] text-[11px] text-slate-300 leading-relaxed">
                  {isLobbyHost
                    ? 'Vous êtes le chef de partie : invitez vos amis avec le code ci-dessus ou lancez directement en solo.'
                    : 'Seul le chef de partie peut modifier les règles et lancer le match.'}
                </div>
              </div>

              {/* Right Column: Custom Rules (Editable by Host, Read-Only for Guests) */}
              <div className="lg:col-span-7 bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#ffd166]">
                    Règles de la partie
                  </span>
                  {!isLobbyHost && (
                    <span className="text-[11px] font-semibold text-slate-400">
                      Lecture seule (configuré par l’hôte)
                    </span>
                  )}
                </div>

                {/* Format / Mode */}
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-[#38bdf8]" />
                    <span>Format & équipes</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5">
                    {(['1v1', '2v2', '3v3', '1v1_knife', 'kamikaze', 'ffa'] as MatchMode[]).map((mode) => {
                      const active = mpState.config.mode === mode;
                      const maxP =
                        mode === 'kamikaze'
                          ? (mpState.config.kamikazeTeamSize ?? 5) * 2
                          : getMaxPlayersForMode(mode);
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={!isLobbyHost}
                          onClick={() => {
                            if (mode === '1v1_knife') {
                              onUpdateRoomConfig({
                                mode: '1v1_knife',
                                maxPlayers: 2,
                                mapId: 'basketball',
                                randomItemsMode: false,
                                allowedItems: ['knife'],
                              });
                            } else if (mode === 'kamikaze') {
                              const teamSize = mpState.config.kamikazeTeamSize ?? 5;
                              onUpdateRoomConfig({
                                mode: 'kamikaze',
                                kamikazeTeamSize: teamSize,
                                maxPlayers: teamSize * 2,
                                mapId: 'squidgamemap',
                                roundDurationSec: 300,
                                randomItemsMode: false,
                                allowedItems: ['bomb'],
                                kamikazeBombs: normalizeBombPool(mpState.config.kamikazeBombs),
                              });
                            } else {
                              const restoreItems =
                                isKnifeOnlyMode ||
                                isKamikazeMode ||
                                (mpState.config.allowedItems.length === 1 &&
                                  (mpState.config.allowedItems[0] === 'knife' ||
                                    mpState.config.allowedItems[0] === 'bomb'));
                              onUpdateRoomConfig({
                                mode,
                                maxPlayers: getMaxPlayersForMode(mode),
                                ...(restoreItems ? { allowedItems: [...ALL_ROOM_ITEMS] } : {}),
                              });
                            }
                          }}
                          className={`px-2 py-2 rounded-xl border-2 text-xs font-bold transition-colors ${
                            active
                              ? mode === 'kamikaze'
                                ? 'bg-[#fb7185] text-[#280712] border-[#0a1326]'
                                : 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                          } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                        >
                          <div className="truncate">{MODE_LABELS[mode]}</div>
                          <div className="text-[10px] opacity-80">Max {maxP}</div>
                        </button>
                      );
                    })}
                  </div>

                  {isKamikazeMode && (
                    <div className="pt-1.5 space-y-1">
                      <div className="text-[11px] font-bold text-rose-200">
                        Format d’équipe Kamikaze (1v1 à 5v5)
                      </div>
                      <div className="grid grid-cols-5 gap-1.5">
                        {([1, 2, 3, 4, 5] as KamikazeTeamSize[]).map((size) => {
                          const active = (mpState.config.kamikazeTeamSize ?? 5) === size;
                          return (
                            <button
                              key={size}
                              type="button"
                              disabled={!isLobbyHost}
                              onClick={() =>
                                onUpdateRoomConfig({
                                  kamikazeTeamSize: size,
                                  maxPlayers: size * 2,
                                })
                              }
                              className={`py-1.5 rounded-xl border-2 text-xs font-bold transition-colors ${
                                active
                                  ? 'bg-[#fb7185] text-[#280712] border-[#0a1326]'
                                  : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                              } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                            >
                              {size}v{size}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Map + Duration + Max Pain */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#34d399]" />
                      <span>Carte{isKnifeOnlyMode ? ' (verrouillée)' : ''}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {MAP_OPTIONS.map((m) => {
                        const active = mpState.config.mapId === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={!isLobbyHost || isKnifeOnlyMode}
                            onClick={() => onUpdateRoomConfig({ mapId: m.id })}
                            className={`px-2 py-2 rounded-xl border-2 text-left text-xs font-bold transition-colors ${
                              active
                                ? 'bg-[#34d399] text-[#05241a] border-[#0a1326]'
                                : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                            } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                          >
                            <div className="truncate">{m.label}</div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Heart className="w-3.5 h-3.5 text-[#fb7185]" />
                      <span>Points de vie max (Douleur)</span>
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {PAIN_OPTIONS.map((hp) => {
                        const active = mpState.config.maxPain === hp;
                        return (
                          <button
                            key={hp}
                            type="button"
                            disabled={!isLobbyHost}
                            onClick={() => onUpdateRoomConfig({ maxPain: hp })}
                            className={`py-2 rounded-xl border-2 font-mono text-xs font-bold transition-colors ${
                              active
                                ? 'bg-[#fb7185] text-[#280712] border-[#0a1326]'
                                : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                            } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                          >
                            {hp}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Duration */}
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#ffd166]" />
                    <span>Durée par manche</span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                    {DURATION_OPTIONS.map((d) => {
                      const active = mpState.config.roundDurationSec === d.sec;
                      return (
                        <button
                          key={d.sec}
                          type="button"
                          disabled={!isLobbyHost}
                          onClick={() => onUpdateRoomConfig({ roundDurationSec: d.sec })}
                          className={`py-1.5 rounded-xl border-2 text-xs font-bold transition-colors ${
                            active
                              ? 'bg-[#ffd166] text-[#0a1326] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                          } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                        >
                          {d.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Allowed Weapons & Items */}
                <div className="space-y-2 pt-1 border-t border-[#223763]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Swords className="w-3.5 h-3.5 text-[#a78bfa]" />
                      <span>{isKamikazeMode ? 'Bombes actives en Kamikaze' : 'Objets & armes autorisés'}</span>
                    </div>
                    {isLobbyHost && isKamikazeMode && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              kamikazeBombs: [...BOMB_VARIANT_IDS],
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#17284b] hover:bg-[#1e3562] border border-[#2b4578] text-[11px] font-bold text-slate-200 cursor-pointer"
                        >
                          Toutes (20)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              kamikazeBombs: [
                                'classic',
                                'mega',
                                'cluster',
                                'fire',
                                'seismic',
                                'repulse',
                                'sticky',
                              ],
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#17284b] hover:bg-[#1e3562] border border-[#2b4578] text-[11px] font-bold text-rose-200 cursor-pointer"
                        >
                          Explosives
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              kamikazeBombs: ['classic'],
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#17284b] hover:bg-[#1e3562] border border-[#2b4578] text-[11px] font-bold text-amber-200 cursor-pointer"
                        >
                          Classique seule
                        </button>
                      </div>
                    )}
                    {isLobbyHost && !isKnifeOnlyMode && !isKamikazeMode && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              randomItemsMode: !mpState.config.randomItemsMode,
                            })
                          }
                          className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold cursor-pointer flex items-center gap-1 ${
                            mpState.config.randomItemsMode
                              ? 'bg-[#a78bfa] text-[#140a33] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#2b4578] hover:bg-[#1e3562]'
                          }`}
                        >
                          <Shuffle className="w-3 h-3" />
                          <span>Tout aléatoire</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              randomItemsMode: false,
                              allowedItems: [...ALL_ROOM_ITEMS],
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#17284b] hover:bg-[#1e3562] border border-[#2b4578] text-[11px] font-bold text-slate-200 cursor-pointer"
                        >
                          Tout activer
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateRoomConfig({
                              randomItemsMode: false,
                              allowedItems: ['bomb'],
                            })
                          }
                          className="px-2.5 py-1 rounded-lg bg-[#17284b] hover:bg-[#1e3562] border border-[#2b4578] text-[11px] font-bold text-amber-200 cursor-pointer"
                        >
                          Grenades seules
                        </button>
                      </div>
                    )}
                  </div>

                  {isKnifeOnlyMode ? (
                    <div className="px-3 py-2.5 rounded-xl bg-[#271645] border border-[#a78bfa] text-xs font-semibold text-violet-100">
                      Mode 1v1 Couteau : carte Terrain Basketball et couteau uniquement pour les deux joueurs.
                    </div>
                  ) : isKamikazeMode ? (
                    (() => {
                      const selectedBombs = normalizeBombPool(mpState.config.kamikazeBombs);
                      return (
                        <div className="space-y-2">
                          <div className="px-3 py-2 rounded-xl bg-[#3d1426] border border-[#fb7185] text-[11px] font-semibold text-rose-100 leading-relaxed flex flex-wrap items-center justify-between gap-2">
                            <span>
                              Pistolet Nerf [1] + 3 bombes au départ et largage toutes les 7s parmi ta sélection.
                            </span>
                            <span className="font-mono font-bold text-[#ffd166] shrink-0">
                              {selectedBombs.length}/{BOMB_VARIANT_IDS.length} bombes actives
                            </span>
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 max-h-48 overflow-y-auto pr-1">
                            {BOMB_VARIANT_IDS.map((bombId: BombVariantId) => {
                              const def = BOMB_VARIANTS[bombId];
                              const enabled = selectedBombs.includes(bombId);
                              const isLastActive = enabled && selectedBombs.length <= 1;
                              return (
                                <button
                                  key={bombId}
                                  type="button"
                                  title={def.shortEffect}
                                  disabled={!isLobbyHost || isLastActive}
                                  onClick={() => {
                                    const next = enabled
                                      ? selectedBombs.filter((id) => id !== bombId)
                                      : [...selectedBombs, bombId];
                                    if (next.length === 0) return;
                                    onUpdateRoomConfig({
                                      kamikazeBombs: next,
                                    });
                                  }}
                                  className={`px-2 py-1.5 rounded-xl border-2 text-left text-[11px] font-bold transition-colors flex items-center justify-between gap-1.5 ${
                                    enabled
                                      ? 'bg-[#2a1329] border-[#fb7185] text-rose-50'
                                      : 'bg-[#161f38] border-[#263759] text-slate-400 line-through'
                                  } disabled:opacity-75 disabled:cursor-not-allowed cursor-pointer`}
                                >
                                  <span className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className="w-2.5 h-2.5 rounded-full shrink-0 border border-black/40"
                                      style={{ backgroundColor: def.colorHex }}
                                    />
                                    <span className="truncate">{def.name}</span>
                                  </span>
                                  <span className="text-[10px] shrink-0">{enabled ? 'ON' : 'BAN'}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()
                  ) : mpState.config.randomItemsMode ? (
                    <div className="px-3 py-2.5 rounded-xl bg-[#1b163d] border border-[#7c3aed] text-xs font-semibold text-violet-100">
                      Mode aléatoire actif : une sélection surprise d’armes et d’objets sera tirée au sort au lancement de la partie.
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                      {ALL_ROOM_ITEMS.map((itemId: RoomItemId) => {
                        const enabled = mpState.config.allowedItems.includes(itemId);
                        return (
                          <button
                            key={itemId}
                            type="button"
                            disabled={!isLobbyHost}
                            onClick={() => {
                              const next = enabled
                                ? mpState.config.allowedItems.filter((x) => x !== itemId)
                                : [...mpState.config.allowedItems, itemId];
                              onUpdateRoomConfig({
                                randomItemsMode: false,
                                allowedItems: next,
                              });
                            }}
                            className={`px-2.5 py-1.5 rounded-xl border-2 text-left text-[11px] font-bold transition-colors flex items-center justify-between gap-1.5 ${
                              enabled
                                ? 'bg-[#123d3a] border-[#34d399] text-emerald-100'
                                : 'bg-[#161f38] border-[#263759] text-slate-400 line-through'
                            } disabled:opacity-75 disabled:cursor-not-allowed cursor-pointer`}
                          >
                            <span className="truncate">{ROOM_ITEM_LABELS[itemId]}</span>
                            <span className="text-[10px] shrink-0">{enabled ? 'ON' : 'BAN'}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t-2 border-[#233a66]">
              <button
                type="button"
                onClick={onLeaveLobby}
                className="px-4 py-2.5 rounded-xl bg-[#4c1324] hover:bg-[#691c33] text-rose-100 font-display font-bold text-sm border-2 border-[#0a1326] cursor-pointer"
              >
                Quitter le salon
              </button>

              {isLobbyHost ? (
                <button
                  type="button"
                  onClick={onStartLobbyMatch}
                  className="px-6 py-3 rounded-2xl bg-gradient-to-b from-[#34d399] to-[#059669] hover:from-[#5ee7b5] hover:to-[#10b981] text-[#05241a] font-display font-bold text-base sm:text-lg border-[3px] border-[#0a1326] shadow-[0_6px_0_#065f46] active:translate-y-0.5 cursor-pointer transition-all flex items-center gap-2"
                >
                  <Play className="w-5 h-5 fill-[#05241a]" />
                  <span>
                    {mpState.players.length <= 1
                      ? 'LANCER LA PARTIE (SOLO)'
                      : `LANCER LA PARTIE (${mpState.players.length}/${mpState.maxPlayers})`}
                  </span>
                </button>
              ) : (
                <div className="px-4 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] text-xs font-bold text-amber-200">
                  En attente que le chef de partie lance le match...
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL: MATCHMAKING SEARCH */}
      {!inWaitingLobby && isMatchmakingModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#070e1d]/85 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-md bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-6 space-y-5 text-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-[#ffd166]">
                  Matchmaking en ligne
                </div>
                <h2 className="font-display font-bold text-2xl text-white mt-0.5">
                  {mpState.matchmaking.mode
                    ? `File ${QUEUE_LABELS[mpState.matchmaking.mode]}`
                    : 'Recherche de joueurs'}
                </h2>
              </div>
              <button
                type="button"
                onClick={onCancelMatchmaking}
                className="p-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] cursor-pointer"
                aria-label="Annuler"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {mpState.matchmaking.error ? (
              <div className="rounded-xl bg-[#4c1324] border-2 border-[#fb7185] px-4 py-3 text-xs font-semibold text-rose-100 leading-relaxed">
                {mpState.matchmaking.error}
              </div>
            ) : (
              <div className="bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-slate-200">Recherche d’adversaires...</span>
                  <span className="font-mono text-[#ffd166] text-sm">
                    {mpState.matchmaking.foundCount} /{' '}
                    {mpState.matchmaking.requiredCount ||
                      (mpState.matchmaking.mode ? getMaxPlayersForQueue(mpState.matchmaking.mode) : 2)}{' '}
                    joueurs
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {Array.from({ length: Math.max(2, mpState.matchmaking.requiredCount) }).map(
                    (_, idx) => {
                      const filled = idx < mpState.matchmaking.foundCount;
                      return (
                        <div
                          key={idx}
                          className={`flex-1 h-3 rounded-md border ${
                            filled
                              ? 'bg-[#34d399] border-[#0a1326]'
                              : 'bg-[#17284b] border-[#294170]'
                          }`}
                        />
                      );
                    },
                  )}
                </div>
                <div className="text-[11px] text-slate-300">
                  La partie démarrera automatiquement dès que tous les joueurs seront trouvés.
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={onCancelMatchmaking}
              className="w-full py-3 rounded-2xl bg-[#24375f] hover:bg-[#314a7d] text-white font-display font-bold text-sm border-[3px] border-[#0a1326] cursor-pointer transition-colors"
            >
              Annuler la recherche
            </button>
          </div>
        </div>
      )}

      {/* MODAL: ARENA MODE SELECTOR */}
      {!inWaitingLobby && !isMatchmakingModalOpen && activeModal === 'arena' && (
        <div className="fixed inset-0 z-40 bg-[#070e1d]/80 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-5 sm:p-6 space-y-4 text-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display font-bold text-2xl text-[#ffd166]">
                  Entrer dans l’arène
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Choisissez un format de matchmaking rapide, le mode Kamikaze (20 bombes) ou l’entraînement solo.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="p-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              {/* 1. Mode Classique (1 seul bouton, choix 2 / 4 / 6 joueurs au clic) */}
              <div className="rounded-2xl bg-[#0e1930] border-[3px] border-[#0a1326] overflow-hidden shadow-[0_6px_0_#070d1b]">
                <button
                  type="button"
                  onClick={() =>
                    setArenaExpandedMode((prev) => (prev === 'classic' ? null : 'classic'))
                  }
                  className="w-full px-4 py-3.5 bg-gradient-to-b from-[#ffca3a] to-[#ff8c1a] hover:from-[#ffd65c] hover:to-[#ff9c33] text-[#111827] cursor-pointer transition-all text-left flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-display font-bold text-lg leading-tight">
                      Mode Classique
                    </div>
                    <div className="text-xs font-bold opacity-85 mt-0.5">
                      Toutes armes &amp; objets · Cliquez pour choisir 2, 4 ou 6 joueurs
                    </div>
                  </div>
                  <ArrowRight
                    className={`w-5 h-5 shrink-0 transition-transform duration-150 ${
                      arenaExpandedMode === 'classic' ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {arenaExpandedMode === 'classic' && (
                  <div className="p-3 bg-[#0e1930] border-t-2 border-[#0a1326] space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#ffd166]">
                      Nombre de joueurs (Matchmaking Classique)
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { queue: '1v1' as const, players: '2 joueurs', format: '1v1 Duel' },
                          { queue: '2v2' as const, players: '4 joueurs', format: '2v2 Équipes' },
                          { queue: '3v3' as const, players: '6 joueurs', format: '3v3 Équipes' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.queue}
                          type="button"
                          onClick={() => {
                            closeModal();
                            onStartMatchmaking(opt.queue);
                          }}
                          className="px-3 py-2.5 rounded-xl bg-[#182c54] hover:bg-[#ffca3a] hover:text-[#111827] text-white border-2 border-[#2c4a82] hover:border-[#0a1326] cursor-pointer transition-colors text-center"
                        >
                          <div className="font-display font-bold text-sm">{opt.players}</div>
                          <div className="text-[11px] font-semibold opacity-80">{opt.format}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* 2. Mode 1v1 Couteau */}
              <button
                type="button"
                onClick={() => {
                  closeModal();
                  onStartMatchmaking('1v1_knife');
                }}
                className="w-full px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#a78bfa] to-[#7c3aed] hover:from-[#b8a1fc] hover:to-[#8b5cf6] text-white shadow-[0_6px_0_#4c1d95] border-[3px] border-[#0a1326] hover:-translate-y-0.5 active:translate-y-0.5 cursor-pointer transition-all text-left flex items-center justify-between gap-3"
              >
                <div>
                  <div className="font-display font-bold text-lg leading-tight">
                    Mode 1v1 Couteau
                  </div>
                  <div className="text-xs font-bold opacity-90 mt-0.5">
                    2 joueurs · Terrain Basketball · Couteau uniquement
                  </div>
                </div>
                <ArrowRight className="w-5 h-5 shrink-0" />
              </button>

              {/* 3. Mode Kamikaze (1 seul bouton, choix 2 à 10 joueurs au clic) */}
              <div className="rounded-2xl bg-[#0e1930] border-[3px] border-[#0a1326] overflow-hidden shadow-[0_6px_0_#070d1b]">
                <button
                  type="button"
                  onClick={() =>
                    setArenaExpandedMode((prev) => (prev === 'kamikaze' ? null : 'kamikaze'))
                  }
                  className="w-full px-4 py-3.5 bg-gradient-to-b from-[#fb7185] to-[#e11d48] hover:from-[#fda4af] hover:to-[#f43f5e] text-white cursor-pointer transition-all text-left flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="font-display font-bold text-lg leading-tight">
                      Mode Kamikaze · 20 Bombes Spéciales
                    </div>
                    <div className="text-xs font-bold opacity-90 mt-0.5">
                      Squid Game · 3 bombes au départ + largage 7s · Cliquez pour choisir (1v1 à 5v5)
                    </div>
                  </div>
                  <ArrowRight
                    className={`w-5 h-5 shrink-0 transition-transform duration-150 ${
                      arenaExpandedMode === 'kamikaze' ? 'rotate-90' : ''
                    }`}
                  />
                </button>

                {arenaExpandedMode === 'kamikaze' && (
                  <div className="p-3 bg-[#0e1930] border-t-2 border-[#0a1326] space-y-2">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#fb7185]">
                      Nombre de joueurs (Matchmaking Kamikaze)
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {(
                        [
                          ['kamikaze_1v1', '2 j.', '1v1'],
                          ['kamikaze_2v2', '4 j.', '2v2'],
                          ['kamikaze_3v3', '6 j.', '3v3'],
                          ['kamikaze_4v4', '8 j.', '4v4'],
                          ['kamikaze_5v5', '10 j.', '5v5'],
                        ] as const
                      ).map(([queueMode, playersLabel, formatLabel]) => (
                        <button
                          key={queueMode}
                          type="button"
                          onClick={() => {
                            closeModal();
                            onStartMatchmaking(queueMode);
                          }}
                          className="py-2 rounded-xl bg-[#182c54] hover:bg-[#fb7185] hover:text-white text-slate-100 border-2 border-[#2c4a82] hover:border-[#0a1326] cursor-pointer transition-colors text-center"
                        >
                          <div className="font-display font-bold text-xs sm:text-sm">
                            {playersLabel}
                          </div>
                          <div className="text-[10px] font-semibold opacity-80">
                            {formatLabel}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="pt-2 border-t-2 border-[#233a66] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  closeModal();
                  onStartSolo();
                }}
                className="w-full py-3 rounded-2xl bg-[#34d399] hover:bg-[#5ee7b5] text-[#05241a] font-display font-bold text-sm border-[3px] border-[#0a1326] shadow-[0_5px_0_#065f46] cursor-pointer transition-all"
              >
                Entraînement Solo (libre)
              </button>
              <button
                type="button"
                onClick={() => {
                  closeModal();
                  onStartSoloKamikaze();
                }}
                className="w-full py-3 rounded-2xl bg-[#ff4d6d] hover:bg-[#ff708a] text-white font-display font-bold text-sm border-[3px] border-[#0a1326] shadow-[0_5px_0_#8f1130] cursor-pointer transition-all"
              >
                Kamikaze Solo (Test 20 bombes)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: MULTIPLAYER */}
      {!inWaitingLobby && !isMatchmakingModalOpen && activeModal === 'multiplayer' && (
        <div className="fixed inset-0 z-40 bg-[#070e1d]/80 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-lg bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-6 space-y-5 text-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display font-bold text-2xl text-[#38bdf8]">
                  Salon Multijoueur
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Créez un salon personnalisable (1v1, 2v2, 3v3, 1v1 Couteau, Kamikaze 1v1-5v5 ou chacun pour soi) ou rejoignez des amis.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="p-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] cursor-pointer"
                aria-label="Fermer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {mpState.error && (
              <div className="rounded-xl bg-[#4c1324] border-2 border-[#fb7185] px-3.5 py-2.5 text-xs font-semibold text-rose-100">
                {mpState.error}
              </div>
            )}

            <div className="space-y-3 bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4">
              <label className="block space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#ffd166]">
                  Pseudo en partie
                </span>
                <input
                  type="text"
                  maxLength={16}
                  value={playerName}
                  onChange={(e) => onPlayerNameChange(e.target.value)}
                  placeholder="Joueur"
                  className="w-full px-3.5 py-2 rounded-xl bg-[#17284b] border-2 border-[#2a4375] text-sm font-bold text-white focus:outline-none focus:border-[#38bdf8]"
                />
              </label>

              <div className="space-y-1.5">
                <span className="text-xs font-bold uppercase tracking-wider text-[#ffd166] block">
                  Personnage sélectionné
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {AVAILABLE_SKINS.map((skinOpt) => {
                    const active = playerSkin === skinOpt.id;
                    return (
                      <button
                        key={skinOpt.id}
                        type="button"
                        onClick={() => onPlayerSkinChange(skinOpt.id)}
                        className={`px-2.5 py-2 rounded-xl border-2 text-left cursor-pointer transition-all ${
                          active
                            ? 'bg-[#1c3d5e] border-[#38bdf8] text-white'
                            : 'bg-[#162544] border-[#263c68] text-slate-300 hover:bg-[#1c2f56]'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className="w-3 h-3 rounded-sm shrink-0 border border-white/40"
                            style={{ backgroundColor: skinOpt.accentHex }}
                          />
                          <span className="text-xs font-bold truncate">{skinOpt.label}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={mpState.connecting}
              onClick={onCreateWaitingRoom}
              className="w-full py-3.5 rounded-2xl bg-gradient-to-b from-[#34d399] to-[#059669] hover:from-[#5ee7b5] hover:to-[#10b981] disabled:opacity-60 text-[#05241a] font-display font-bold text-lg border-[3px] border-[#0a1326] shadow-[0_6px_0_#065f46] active:translate-y-0.5 cursor-pointer transition-all"
            >
              {mpState.connecting ? 'Création du salon...' : 'Créer un salon d’attente'}
            </button>

            <div className="pt-2 border-t-2 border-[#223763] space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Ou rejoindre avec un code
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={8}
                  value={roomCodeInput}
                  onChange={(e) =>
                    onRoomCodeInputChange(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''),
                    )
                  }
                  placeholder="EX: K7P9W2"
                  className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] font-mono font-bold uppercase tracking-widest text-sm text-white focus:outline-none focus:border-[#38bdf8]"
                />
                <button
                  type="button"
                  disabled={!roomCodeInput.trim() || mpState.connecting}
                  onClick={() => {
                    const code = roomCodeInput.trim();
                    if (!code) return;
                    onJoinRoom(code);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-[#38bdf8] hover:bg-[#5cd0ff] disabled:opacity-50 text-[#07162b] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#0369a1] cursor-pointer transition-all"
                >
                  {mpState.connecting ? '...' : 'Rejoindre'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SETTINGS */}
      {activeModal === 'settings' && (
        <div className="fixed inset-0 z-40 bg-[#070e1d]/80 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-5 sm:p-6 space-y-4 text-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#233a66] pb-3">
              <div>
                <h2 className="font-display font-bold text-2xl text-[#c4b5fd]">
                  Paramètres du joueur
                </h2>
                <p className="text-xs text-slate-300">
                  Sauvegarde locale active sur cet appareil (mode invité).
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onStartRebind(null);
                      setSettingsTab('audio');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border-2 border-[#0a1326] cursor-pointer flex items-center gap-1.5 ${
                      settingsTab === 'audio'
                        ? 'bg-[#ffd166] text-[#0b1326]'
                        : 'bg-[#1c3159] text-slate-200 hover:bg-[#243e6f]'
                    }`}
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Audio & Jeu</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onStartRebind(null);
                      setSettingsTab('keys');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border-2 border-[#0a1326] cursor-pointer flex items-center gap-1.5 ${
                      settingsTab === 'keys'
                        ? 'bg-[#38bdf8] text-[#0b1326]'
                        : 'bg-[#1c3159] text-slate-200 hover:bg-[#243e6f]'
                    }`}
                  >
                    <Keyboard className="w-3.5 h-3.5" />
                    <span>Touches</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onStartRebind(null);
                      setSettingsTab('profile');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border-2 border-[#0a1326] cursor-pointer flex items-center gap-1.5 ${
                      settingsTab === 'profile'
                        ? 'bg-[#34d399] text-[#0b1326]'
                        : 'bg-[#1c3159] text-slate-200 hover:bg-[#243e6f]'
                    }`}
                  >
                    <UserRound className="w-3.5 h-3.5" />
                    <span>Pseudo & Skin</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={closeModal}
                  className="p-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] cursor-pointer"
                  aria-label="Fermer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {settingsTab === 'audio' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#ffd166]">
                      Volumes audio
                    </span>
                    <button
                      type="button"
                      onClick={onResetAudioVolumes}
                      className="px-2.5 py-1 rounded-lg bg-[#1d325c] hover:bg-[#264176] border border-[#2f4d87] text-[11px] font-bold text-slate-200 cursor-pointer flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Réinitialiser</span>
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {(
                      [
                        ['ambiance', 'Son ambiance'],
                        ['musique', 'Son musique'],
                        ['armes', 'Son armes'],
                        ['objets', 'Son objets'],
                        ['mouvements', 'Son déplacements & sauts'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="block space-y-1">
                        <div className="flex justify-between text-xs font-semibold">
                          <span className="text-slate-200">{label}</span>
                          <span className="font-mono tabular-nums text-[#ffd166]">
                            {Math.round(audioVolumes[key] * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={audioVolumes[key]}
                          onChange={(e) => onUpdateAudioVolume(key, Number(e.target.value))}
                          className="w-full accent-[#ffd166] cursor-pointer"
                        />
                      </label>
                    ))}
                  </div>
                </div>

                <div className="bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-[#38bdf8]">
                      Confort & Graphismes
                    </span>
                    <button
                      type="button"
                      onClick={onResetGameSettings}
                      className="px-2.5 py-1 rounded-lg bg-[#1d325c] hover:bg-[#264176] border border-[#2f4d87] text-[11px] font-bold text-slate-200 cursor-pointer flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Réinitialiser</span>
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs font-semibold">
                        <span className="text-slate-200">Sensibilité souris</span>
                        <span className="font-mono tabular-nums text-[#38bdf8]">
                          {gameSettings.mouseSensitivity.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.3}
                        max={2.5}
                        step={0.05}
                        value={gameSettings.mouseSensitivity}
                        onChange={(e) =>
                          onUpdateGameSetting('mouseSensitivity', Number(e.target.value))
                        }
                        className="w-full accent-[#38bdf8] cursor-pointer"
                      />
                    </label>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs font-semibold">
                        <span className="text-slate-200">Champ de vision (FOV)</span>
                        <span className="font-mono tabular-nums text-[#38bdf8]">
                          {gameSettings.fov}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={105}
                        step={1}
                        value={gameSettings.fov}
                        onChange={(e) => onUpdateGameSetting('fov', Number(e.target.value))}
                        className="w-full accent-[#38bdf8] cursor-pointer"
                      />
                    </label>

                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-slate-200">
                        Qualité graphique
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ['low', 'Basse'],
                            ['medium', 'Normale'],
                            ['high', 'Haute'],
                          ] as const
                        ).map(([tier, label]) => (
                          <button
                            key={tier}
                            type="button"
                            onClick={() => onUpdateGameSetting('graphicsQuality', tier)}
                            className={`py-1.5 rounded-xl border-2 text-xs font-bold cursor-pointer transition-colors ${
                              gameSettings.graphicsQuality === tier
                                ? 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                                : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-slate-200">
                        Mode de visée (Clic droit)
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => onUpdateGameSetting('aimMode', 'hold')}
                          className={`py-1.5 rounded-xl border-2 text-xs font-bold cursor-pointer transition-colors ${
                            gameSettings.aimMode === 'hold'
                              ? 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                          }`}
                        >
                          Maintenir
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateGameSetting('aimMode', 'toggle')}
                          className={`py-1.5 rounded-xl border-2 text-xs font-bold cursor-pointer transition-colors ${
                            gameSettings.aimMode === 'toggle'
                              ? 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                          }`}
                        >
                          Basculer
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {settingsTab === 'keys' && (
              <div className="bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#223763] pb-2.5">
                  <div className="text-xs text-slate-300">
                    Cliquez sur une touche puis appuyez sur la nouvelle touche (Échap pour annuler).
                  </div>
                  <button
                    type="button"
                    onClick={onResetKeyBindings}
                    className="px-2.5 py-1 rounded-lg bg-[#1d325c] hover:bg-[#264176] border border-[#2f4d87] text-[11px] font-bold text-slate-200 cursor-pointer flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Réinitialiser</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(['move', 'actions'] as const).map((group) => (
                    <div key={group} className="space-y-1.5">
                      <div className="text-[11px] uppercase tracking-wider font-extrabold text-[#38bdf8]">
                        {group === 'move' ? 'Déplacements' : 'Actions & Équipement'}
                      </div>
                      {keyActionItems
                        .filter((it) => it.group === group)
                        .map((item) => {
                          const isListening = rebindingAction === item.action;
                          return (
                            <div
                              key={item.action}
                              className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#162647] border border-[#253c69] text-xs"
                            >
                              <span className="font-semibold text-slate-100">{item.label}</span>
                              <button
                                type="button"
                                onClick={() => onStartRebind(isListening ? null : item.action)}
                                className={`min-w-24 px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold border-2 cursor-pointer transition-colors ${
                                  isListening
                                    ? 'bg-[#ffd166] text-[#0a1326] border-[#fff3bf]'
                                    : 'bg-[#0e1930] hover:bg-[#1b2e55] text-[#ffd166] border-[#2e4b82]'
                                }`}
                              >
                                {isListening ? 'Appuyez...' : keyBindings[item.action].label}
                              </button>
                            </div>
                          );
                        })}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {settingsTab === 'profile' && (
              <div className="bg-[#0e1930] border-2 border-[#0a1326] rounded-2xl p-4 space-y-4">
                <label className="block space-y-1">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#34d399]">
                    Pseudo du joueur (max 16 caractères)
                  </span>
                  <input
                    type="text"
                    maxLength={16}
                    value={playerName}
                    onChange={(e) => onPlayerNameChange(e.target.value)}
                    placeholder="Joueur"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#17284b] border-2 border-[#2a4375] text-sm font-bold text-white focus:outline-none focus:border-[#34d399]"
                  />
                </label>

                <div className="space-y-2">
                  <div className="text-xs font-extrabold uppercase tracking-wider text-[#34d399]">
                    Choix du skin
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {AVAILABLE_SKINS.map((skinOpt, idx) => {
                      const active = playerSkin === skinOpt.id;
                      return (
                        <button
                          key={skinOpt.id}
                          type="button"
                          onClick={() => onPlayerSkinChange(skinOpt.id)}
                          className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border-2 text-left cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#123d3a] border-[#34d399] text-white'
                              : 'bg-[#17284b] border-[#294170] hover:bg-[#1e3562] text-slate-200'
                          }`}
                        >
                          <span
                            className="w-4 h-4 rounded shrink-0 border border-white/40"
                            style={{ backgroundColor: skinOpt.accentHex }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold truncate">
                              Skin {idx + 1} · {skinOpt.label}
                            </div>
                            <div className="text-[11px] text-slate-300 truncate">
                              {skinOpt.subtitle}
                            </div>
                          </div>
                          {active && <Check className="w-4 h-4 text-[#34d399] shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-xs font-semibold text-slate-300">{syncLabel}</div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeModal}
                  className="px-4 py-2 rounded-xl bg-[#ffd166] hover:bg-[#ffe08a] text-[#0b1326] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#b77d0b] cursor-pointer"
                >
                  Terminer
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
