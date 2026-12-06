import { useState, type FormEvent } from 'react';
import { type User } from 'firebase/auth';
import {
  ArrowRight,
  Check,
  Clock,
  Copy,
  Gamepad2,
  Heart,
  Keyboard,
  Lock,
  LogIn,
  LogOut,
  Mail,
  MapPin,
  Play,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Swords,
  UserPlus,
  UserRound,
  Users,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  formatFirebaseAuthError,
  registerWithEmail,
  resendVerificationEmail,
  signInWithEmail,
  signInWithGooglePopup,
  signOutAccount,
} from '../firebase';
import { AVAILABLE_SKINS, getSkinOption } from '../game/playerModel';
import {
  ALL_ROOM_ITEMS,
  getMaxPlayersForMode,
  ROOM_ITEM_LABELS,
  type AudioVolumes,
  type GameSettings,
  type KeyAction,
  type KeyBindings,
  type MapId,
  type MatchMode,
  type MultiplayerRoomState,
  type RoomConfig,
  type RoomItemId,
  type TeamId,
} from '../game/types';

export interface KeyActionItem {
  action: KeyAction;
  label: string;
  group: 'move' | 'actions';
}

export type CloudSyncStatus = 'guest' | 'loading' | 'saving' | 'synced' | 'error';

interface HomeScreenProps {
  user: User | null;
  authReady: boolean;
  syncStatus: CloudSyncStatus;
  syncError: string | null;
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
  onPrepareSignupPseudo: (pseudo: string) => void;
  onForceCloudSave: () => Promise<void>;
  onStartSolo: () => void;
  onStartGuest: () => void;
  onStartMatchmaking: (mode: '1v1' | '2v2' | '3v3') => void;
  onCancelMatchmaking: () => void;
  onCreateWaitingRoom: () => void;
  onJoinRoom: (roomCode: string) => void;
  onUpdateRoomConfig: (config: Partial<RoomConfig>) => void;
  onSwitchTeam: (team: TeamId) => void;
  onStartLobbyMatch: () => void;
  onLeaveLobby: () => void;
}

type ActiveModal = null | 'arena' | 'multiplayer' | 'settings' | 'account';
type SettingsTab = 'audio' | 'keys' | 'profile';
type AuthTab = 'login' | 'register';

const MODE_LABELS: Record<MatchMode, string> = {
  '1v1': '1v1 Duel',
  '2v2': '2v2 Équipes',
  '3v3': '3v3 Équipes',
  ffa: 'Chacun pour soi',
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
];

export function HomeScreen({
  user,
  authReady,
  syncStatus,
  syncError,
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
  onPrepareSignupPseudo,
  onForceCloudSave,
  onStartSolo,
  onStartGuest,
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
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('audio');
  const [authTab, setAuthTab] = useState<AuthTab>('login');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signupPseudo, setSignupPseudo] = useState(playerName === 'Joueur' ? '' : playerName);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [savingManual, setSavingManual] = useState(false);
  const [copiedLobby, setCopiedLobby] = useState<'code' | 'link' | null>(null);

  const selectedSkin = getSkinOption(playerSkin);
  const isEmailPasswordUser = Boolean(
    user?.providerData?.some((p) => p.providerId === 'password'),
  );
  const inWaitingLobby = Boolean(mpState.roomCode && mpState.lobbyStatus === 'waiting');
  const isMatchmakingModalOpen = Boolean(mpState.matchmaking.searching || mpState.matchmaking.error);
  const isLobbyHost = Boolean(mpState.selfId && mpState.hostId === mpState.selfId);
  const isTeamMatchMode = mpState.config.mode === '2v2' || mpState.config.mode === '3v3';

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

  const syncLabel = !authReady
    ? 'Chargement du profil...'
    : !user
      ? 'Mode invité · Sauvegarde locale'
      : syncStatus === 'loading'
        ? 'Chargement du compte...'
        : syncStatus === 'saving'
          ? 'Sauvegarde sur le compte...'
          : syncStatus === 'error'
            ? syncError || 'Erreur de synchronisation'
            : 'Profil sauvegardé sur le compte';

  const closeModal = () => {
    onStartRebind(null);
    setActiveModal(null);
    setAuthError(null);
    setAuthNotice(null);
  };

  const handleEmailAuth = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setAuthError('Veuillez saisir une adresse e-mail.');
      return;
    }
    if (password.length < 6) {
      setAuthError('Le mot de passe doit contenir au moins 6 caractères.');
      return;
    }

    setAuthBusy(true);
    try {
      if (authTab === 'register') {
        const chosenPseudo = signupPseudo.trim().slice(0, 16) || playerName || 'Joueur';
        onPrepareSignupPseudo(chosenPseudo);
        await registerWithEmail(trimmedEmail, password, chosenPseudo);
        setAuthNotice('Compte créé et profil initialisé !');
      } else {
        await signInWithEmail(trimmedEmail, password);
        setAuthNotice('Connexion réussie !');
      }
      setPassword('');
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleAuth = async () => {
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await signInWithGooglePopup();
      setAuthNotice('Connecté avec Google !');
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await signOutAccount();
      setAuthNotice('Vous êtes repassé en mode invité.');
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!user) return;
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await resendVerificationEmail(user);
      setAuthNotice(`E-mail de vérification envoyé à ${user.email}.`);
    } catch (err) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSaveProfileNow = async () => {
    setSavingManual(true);
    setAuthNotice(null);
    try {
      await onForceCloudSave();
      setAuthNotice('Pseudo, skin et réglages sauvegardés !');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erreur de sauvegarde.');
    } finally {
      setSavingManual(false);
    }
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
              {user ? user.email || 'Compte connecté' : 'Mode Invité'} · {selectedSkin.label}
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setAuthError(null);
              setAuthNotice(null);
              setActiveModal('account');
            }}
            className="px-3.5 py-2 rounded-xl bg-[#ffd166] hover:bg-[#ffe08a] text-[#0b1326] font-display font-bold text-xs sm:text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#b77d0b] active:translate-y-0.5 active:shadow-[0_1px_0_#b77d0b] cursor-pointer transition-all duration-150 flex items-center gap-1.5"
          >
            <UserRound className="w-4 h-4" />
            <span>{user ? 'Mon compte' : 'Connexion'}</span>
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
            onClick={() => setActiveModal('arena')}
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
                  Matchmaking 1v1 · 2v2 · 3v3 ou Solo · {playerName || 'Joueur'}
                </div>
              </div>
            </div>
            <ArrowRight className="w-6 h-6 shrink-0 group-hover:translate-x-1 transition-transform" />
          </button>

          {/* Multiplayer */}
          <button
            type="button"
            onClick={() => setActiveModal('multiplayer')}
            className="group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#38bdf8] to-[#0284c7] hover:from-[#5cd0ff] hover:to-[#0ea5e9] text-white border-[3px] border-[#0a1326] shadow-[0_7px_0_#074f78,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#074f78] cursor-pointer transition-all duration-150 flex items-center gap-3"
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

          {/* Guest Mode */}
          <button
            type="button"
            onClick={onStartGuest}
            className="group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#34d399] to-[#059669] hover:from-[#5ee7b5] hover:to-[#10b981] text-[#05241a] border-[3px] border-[#0a1326] shadow-[0_7px_0_#065f46,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#065f46] cursor-pointer transition-all duration-150 flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-[#d1fae5] border-2 border-[#0a1326] flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5 text-[#047857]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-lg leading-tight">
                MODE INVITÉ
              </div>
              <div className="text-xs font-bold text-[#064e3b] truncate">
                Lancer sans créer de compte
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

          {/* Account Space */}
          <button
            type="button"
            onClick={() => {
              setAuthError(null);
              setAuthNotice(null);
              setActiveModal('account');
            }}
            className="group text-left px-4 py-3.5 rounded-2xl bg-gradient-to-b from-[#fb7185] to-[#e11d48] hover:from-[#fd8ea0] hover:to-[#f43f5e] text-white border-[3px] border-[#0a1326] shadow-[0_7px_0_#881337,inset_0_3px_0_rgba(255,255,255,0.45)] hover:-translate-y-0.5 active:translate-y-1 active:shadow-[0_2px_0_#881337] cursor-pointer transition-all duration-150 flex items-center gap-3"
          >
            <div className="w-10 h-10 rounded-xl bg-[#ffe4e6] border-2 border-[#0a1326] flex items-center justify-center shrink-0">
              <Gamepad2 className="w-5 h-5 text-[#be123c]" />
            </div>
            <div className="min-w-0">
              <div className="font-display font-bold text-lg leading-tight drop-shadow-[0_1px_0_rgba(87,8,34,0.6)]">
                {user ? 'MON PROFIL' : 'COMPTE JOUEUR'}
              </div>
              <div className="text-xs font-semibold text-rose-100 truncate">
                {user ? 'Sauvegarde cloud active' : 'Connexion e-mail ou Google'}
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
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                    {(['1v1', '2v2', '3v3', 'ffa'] as MatchMode[]).map((mode) => {
                      const active = mpState.config.mode === mode;
                      const maxP = getMaxPlayersForMode(mode);
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={!isLobbyHost}
                          onClick={() => onUpdateRoomConfig({ mode, maxPlayers: maxP })}
                          className={`px-2.5 py-2 rounded-xl border-2 text-xs font-bold transition-colors ${
                            active
                              ? 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                              : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                          } disabled:opacity-70 disabled:cursor-not-allowed cursor-pointer`}
                        >
                          <div>{MODE_LABELS[mode]}</div>
                          <div className="text-[10px] opacity-80">Max {maxP}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Map + Duration + Max Pain */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#34d399]" />
                      <span>Carte</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {MAP_OPTIONS.map((m) => {
                        const active = mpState.config.mapId === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            disabled={!isLobbyHost}
                            onClick={() => onUpdateRoomConfig({ mapId: m.id })}
                            className={`px-2.5 py-2 rounded-xl border-2 text-left text-xs font-bold transition-colors ${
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
                      <span>Objets & armes autorisés</span>
                    </div>
                    {isLobbyHost && (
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

                  {mpState.config.randomItemsMode ? (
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
                    ? `File ${MODE_LABELS[mpState.matchmaking.mode]}`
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
                    {mpState.matchmaking.foundCount} / {mpState.matchmaking.requiredCount} joueurs
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-1.5">
                  {Array.from({ length: Math.max(2, mpState.matchmaking.requiredCount) }).map(
                    (_, idx) => {
                      const filled = idx < mpState.matchmaking.foundCount;
                      return (
                        <div
                          key={idx}
                          className={`h-3 rounded-md border ${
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
          <div className="w-full max-w-lg bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-6 space-y-4 text-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display font-bold text-2xl text-[#ffd166]">
                  Entrer dans l’arène
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  Choisissez un format de matchmaking rapide ou lancez l’entraînement solo.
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

            <div className="space-y-2.5">
              {(
                [
                  {
                    mode: '1v1' as const,
                    title: 'Matchmaking 1v1',
                    desc: '2 joueurs · Duel direct dans l’arène',
                    colors:
                      'from-[#ffca3a] to-[#ff8c1a] text-[#111827] shadow-[0_6px_0_#9b4400]',
                  },
                  {
                    mode: '2v2' as const,
                    title: 'Matchmaking 2v2',
                    desc: '4 joueurs · Équipe Bleue contre Équipe Rouge',
                    colors:
                      'from-[#38bdf8] to-[#0284c7] text-white shadow-[0_6px_0_#074f78]',
                  },
                  {
                    mode: '3v3' as const,
                    title: 'Matchmaking 3v3',
                    desc: '6 joueurs · Bataille d’équipes 3 contre 3',
                    colors:
                      'from-[#fb7185] to-[#e11d48] text-white shadow-[0_6px_0_#881337]',
                  },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => {
                    closeModal();
                    onStartMatchmaking(opt.mode);
                  }}
                  className={`w-full px-4 py-3.5 rounded-2xl bg-gradient-to-b ${opt.colors} border-[3px] border-[#0a1326] hover:-translate-y-0.5 active:translate-y-0.5 cursor-pointer transition-all text-left flex items-center justify-between gap-3`}
                >
                  <div>
                    <div className="font-display font-bold text-lg leading-tight">{opt.title}</div>
                    <div className="text-xs font-bold opacity-85 mt-0.5">{opt.desc}</div>
                  </div>
                  <ArrowRight className="w-5 h-5 shrink-0" />
                </button>
              ))}

              <div className="w-full px-4 py-3 rounded-2xl bg-[#0e1930] border-2 border-dashed border-[#2c4575] text-slate-300 flex items-center justify-between gap-3 opacity-80">
                <div>
                  <div className="font-display font-bold text-sm text-[#c4b5fd]">
                    Nouveaux modes à venir
                  </div>
                  <div className="text-[11px] text-slate-400">
                    D’autres modes spéciaux seront bientôt ajoutés ici.
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-[#1c2f56] text-[10px] font-bold uppercase text-slate-300">
                  Bientôt
                </span>
              </div>
            </div>

            <div className="pt-2 border-t-2 border-[#233a66]">
              <button
                type="button"
                onClick={() => {
                  closeModal();
                  onStartSolo();
                }}
                className="w-full py-3 rounded-2xl bg-[#34d399] hover:bg-[#5ee7b5] text-[#05241a] font-display font-bold text-sm border-[3px] border-[#0a1326] shadow-[0_5px_0_#065f46] cursor-pointer transition-all"
              >
                Entraînement Solo (exploration libre)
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
                  Créez un salon personnalisable (1v1, 2v2, 3v3 ou chacun pour soi) ou rejoignez des amis.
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
                  {user
                    ? 'Synchronisé automatiquement avec votre compte.'
                    : 'Sauvegarde locale active (connectez-vous pour synchroniser sur votre compte).'}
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
                {user && (
                  <button
                    type="button"
                    onClick={handleSaveProfileNow}
                    disabled={savingManual}
                    className="px-4 py-2 rounded-xl bg-[#34d399] hover:bg-[#5ee7b5] disabled:opacity-60 text-[#05241a] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#065f46] cursor-pointer"
                  >
                    {savingManual ? 'Sauvegarde...' : 'Sauvegarder sur le compte'}
                  </button>
                )}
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

      {/* MODAL: ACCOUNT */}
      {activeModal === 'account' && (
        <div className="fixed inset-0 z-40 bg-[#070e1d]/80 flex items-center justify-center p-4 pointer-events-auto">
          <div className="w-full max-w-md bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] p-6 space-y-4 text-white">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-display font-bold text-2xl text-[#ffd166]">
                  {user ? 'Mon compte joueur' : 'Compte & Sauvegarde'}
                </h2>
                <p className="text-xs text-slate-300 mt-0.5">
                  {user
                    ? 'Votre pseudo, vos volumes audio et vos touches sont enregistrés.'
                    : 'Connectez-vous pour retrouver votre pseudo, vos volumes et vos touches.'}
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

            {authError && (
              <div className="rounded-xl bg-[#4c1324] border-2 border-[#fb7185] px-3.5 py-2.5 text-xs font-semibold text-rose-100 leading-relaxed">
                {authError}
              </div>
            )}

            {authNotice && (
              <div className="rounded-xl bg-[#103b31] border-2 border-[#34d399] px-3.5 py-2.5 text-xs font-semibold text-emerald-100">
                {authNotice}
              </div>
            )}

            {!user ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('login');
                      setAuthError(null);
                    }}
                    className={`py-2 rounded-xl border-2 border-[#0a1326] font-display font-bold text-sm cursor-pointer flex items-center justify-center gap-1.5 ${
                      authTab === 'login'
                        ? 'bg-[#ffd166] text-[#0a1326]'
                        : 'bg-[#1c3159] text-slate-200 hover:bg-[#243e6f]'
                    }`}
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Connexion</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAuthTab('register');
                      setAuthError(null);
                    }}
                    className={`py-2 rounded-xl border-2 border-[#0a1326] font-display font-bold text-sm cursor-pointer flex items-center justify-center gap-1.5 ${
                      authTab === 'register'
                        ? 'bg-[#34d399] text-[#05241a]'
                        : 'bg-[#1c3159] text-slate-200 hover:bg-[#243e6f]'
                    }`}
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Créer un compte</span>
                  </button>
                </div>

                <form onSubmit={handleEmailAuth} className="space-y-3">
                  {authTab === 'register' && (
                    <label className="block space-y-1">
                      <span className="text-xs font-bold text-slate-200">
                        Pseudo (max 16 caractères)
                      </span>
                      <div className="relative">
                        <UserRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          maxLength={16}
                          value={signupPseudo}
                          onChange={(e) => setSignupPseudo(e.target.value)}
                          placeholder="Votre pseudo en jeu"
                          className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] text-sm font-semibold text-white focus:outline-none focus:border-[#34d399]"
                        />
                      </div>
                    </label>
                  )}

                  <label className="block space-y-1">
                    <span className="text-xs font-bold text-slate-200">Adresse e-mail</span>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="exemple@mail.com"
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] text-sm font-semibold text-white focus:outline-none focus:border-[#ffd166]"
                      />
                    </div>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-bold text-slate-200">Mot de passe</span>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="6 caractères minimum"
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] text-sm font-semibold text-white focus:outline-none focus:border-[#ffd166]"
                      />
                    </div>
                  </label>

                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full py-3 rounded-2xl bg-[#ffd166] hover:bg-[#ffe08a] disabled:opacity-60 text-[#0a1326] font-display font-bold text-base border-[3px] border-[#0a1326] shadow-[0_5px_0_#b77d0b] active:translate-y-0.5 cursor-pointer transition-all"
                  >
                    {authBusy
                      ? 'Chargement...'
                      : authTab === 'register'
                        ? 'Créer mon compte'
                        : 'Se connecter'}
                  </button>
                </form>

                <div className="relative flex items-center justify-center text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  <span className="h-px flex-1 bg-[#253c69]" />
                  <span className="px-3">ou</span>
                  <span className="h-px flex-1 bg-[#253c69]" />
                </div>

                <button
                  type="button"
                  disabled={authBusy}
                  onClick={handleGoogleAuth}
                  className="w-full py-3 rounded-2xl bg-white hover:bg-slate-100 disabled:opacity-60 text-[#0f172a] font-display font-bold text-base border-[3px] border-[#0a1326] shadow-[0_5px_0_#94a3b8] active:translate-y-0.5 cursor-pointer transition-all flex items-center justify-center gap-2.5"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M12 10.2v3.9h5.5c-.24 1.25-.96 2.31-2.04 3.02l3.3 2.56c1.92-1.77 3.04-4.38 3.04-7.48 0-.72-.06-1.41-.19-2.08H12z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 22c2.7 0 4.97-.89 6.62-2.42l-3.3-2.56c-.91.61-2.07.98-3.32.98-2.55 0-4.71-1.72-5.48-4.04H3.1v2.64C4.74 19.86 8.11 22 12 22z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M6.52 13.96A5.98 5.98 0 0 1 6.2 12c0-.68.12-1.34.32-1.96V7.4H3.1A9.97 9.97 0 0 0 2 12c0 1.61.39 3.13 1.1 4.6l3.42-2.64z"
                    />
                    <path
                      fill="#4285F4"
                      d="M12 6c1.47 0 2.78.5 3.82 1.49l2.86-2.86C16.96 2.98 14.7 2 12 2 8.11 2 4.74 4.14 3.1 7.4l3.42 2.64C7.29 7.72 9.45 6 12 6z"
                    />
                  </svg>
                  <span>Continuer avec Google</span>
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="rounded-2xl bg-[#0e1930] border-2 border-[#0a1326] p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-[#34d399] flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Compte actif</span>
                    </span>
                    <span className="text-[11px] font-semibold text-slate-300">
                      {user.email}
                    </span>
                  </div>

                  {isEmailPasswordUser && !user.emailVerified && (
                    <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
                      <span>Adresse e-mail non vérifiée</span>
                      <button
                        type="button"
                        onClick={handleResendVerification}
                        disabled={authBusy}
                        className="px-2.5 py-1 rounded-lg bg-[#ffd166] text-[#0a1326] font-bold text-[11px] cursor-pointer"
                      >
                        Renvoyer l’e-mail
                      </button>
                    </div>
                  )}
                </div>

                <label className="block space-y-1">
                  <span className="text-xs font-extrabold uppercase tracking-wider text-[#ffd166]">
                    Votre pseudo sauvegardé
                  </span>
                  <input
                    type="text"
                    maxLength={16}
                    value={playerName}
                    onChange={(e) => onPlayerNameChange(e.target.value)}
                    placeholder="Joueur"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#0e1930] border-2 border-[#2a4375] text-sm font-bold text-white focus:outline-none focus:border-[#ffd166]"
                  />
                </label>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleSaveProfileNow}
                    disabled={savingManual}
                    className="flex-1 py-2.5 rounded-xl bg-[#34d399] hover:bg-[#5ee7b5] disabled:opacity-60 text-[#05241a] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#065f46] cursor-pointer"
                  >
                    {savingManual ? 'Sauvegarde...' : 'Sauvegarder'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsTab('audio');
                      setActiveModal('settings');
                    }}
                    className="px-4 py-2.5 rounded-xl bg-[#a78bfa] hover:bg-[#bba5fc] text-[#140a33] font-display font-bold text-sm border-2 border-[#0a1326] shadow-[0_4px_0_#4c1d95] cursor-pointer"
                  >
                    Volumes & Touches
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={authBusy}
                  className="w-full py-2.5 rounded-xl bg-[#24375f] hover:bg-[#314a7d] text-rose-200 font-bold text-xs border-2 border-[#0a1326] cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Se déconnecter (passer en mode invité)</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
