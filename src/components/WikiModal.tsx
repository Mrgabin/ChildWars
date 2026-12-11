import { useMemo, useState } from 'react';
import { BookOpen, Flame, ShieldAlert, Sparkles, Swords, X } from 'lucide-react';
import { BOMB_VARIANT_IDS, BOMB_VARIANTS } from '../game/bombVariants';

interface WikiModalProps {
  open: boolean;
  onClose: () => void;
}

type WikiTab = 'weapons' | 'items' | 'bombs' | 'modes';

interface WikiEntry {
  id: string;
  name: string;
  tag: string;
  accent: string;
  summary: string;
  stats: string[];
  tips: string;
}

const WEAPON_ENTRIES: WikiEntry[] = [
  {
    id: 'knife',
    name: 'Couteau (Corps à corps)',
    tag: 'Emplacement 1 · Équilibré',
    accent: '#a78bfa',
    summary:
      'Arme de mêlée rapide toujours disponible en emplacement 1 (sauf en mode Kamikaze ou Only Sheriff). Idéale au contact ou pour finir un adversaire affaibli.',
    stats: ['22 dégâts au corps', '52 dégâts à la tête', 'Délai d’attaque : 0,26 s'],
    tips: 'Dégâts calibrés à 22 / 52 en duel pour privilégier l’esquive, le placement et la précision à la tête.',
  },
  {
    id: 'woodgun',
    name: 'Pistolet cure-dents (Bois)',
    tag: 'Arme ramassable · Précision',
    accent: '#f59e0b',
    summary:
      'Pistolet de précision tirant des cure-dents rapides en rafale ou au coup par coup, à ramasser sur la carte.',
    stats: ['Précis à moyenne & longue distance', 'Tir rapide & visée clic droit', '35 cure-dents par chargeur'],
    tips: 'Maintenez le clic droit pour stabiliser la visée à longue portée.',
  },
  {
    id: 'nerfgun',
    name: 'Pistolet Nerf',
    tag: 'Emplacement 1 en Only Sheriff & Kamikaze · Ou au sol',
    accent: '#38bdf8',
    summary:
      'Pistolet à fléchettes en mousse monocoup. Arme exclusive du mode Only Sheriff en emplacement [1], et isolé en [1] en mode Kamikaze afin de ne jamais entrer en conflit avec vos bombes [2].',
    stats: ['1 fléchette par chargeur', 'Rechargement rapide [R]', 'Élimination rapide en Only Sheriff'],
    tips: 'En Only Sheriff, le Nerf reste verrouillé dans votre main [1] ; travaillez votre précision à la tête.',
  },
  {
    id: 'watergun',
    name: 'Pistolet à peinture (Watergun)',
    tag: 'Emplacement 2 · Ramassable',
    accent: '#2dd4bf',
    summary:
      'Arme automatique projetant des gouttes de peinture colorée en continu avec un grand réservoir de 40 tirs.',
    stats: ['40 munitions', 'Cadence continue', 'Laisse des taches visuelles'],
    tips: 'Maintenez le clic droit pour stabiliser la visée et harceler l’adversaire à mi-distance.',
  },
  {
    id: 'dart',
    name: 'Fléchette',
    tag: 'Lancer unique · Haute précision',
    accent: '#f43f5e',
    summary:
      'Fléchette aérodynamique à lancer d’un clic gauche pour infliger de gros dégâts sur trajectoire tendue.',
    stats: ['1 lancer par objet ramassé', 'Trajectoire tendue', 'Très efficace sur cible statique'],
    tips: 'Visez légèrement au-dessus de la cible à longue distance pour compenser la gravité.',
  },
];

const SPECIAL_ITEM_ENTRIES: WikiEntry[] = [
  {
    id: 'fakegrenade',
    name: 'Grenade piégée',
    tag: 'Piège instantané · Kamikaze par défaut (Custom tous modes)',
    accent: '#ef4444',
    summary:
      'Ressemble à une grenade abandonnée sur la carte, mais explose instantanément dès qu’un joueur tente de la ramasser ! Présente par défaut uniquement en mode Kamikaze, et activable dans tous les modes en partie personnalisée.',
    stats: ['Détonation immédiate au ramassage', 'Retire 50 % des PV max', 'Kamikaze par défaut · Custom tous modes'],
    tips: 'Observez bien les objets au sol avant d’appuyer sur la touche Ramasser — une grenade piégée peut vous coûter la moitié de votre vie.',
  },
  {
    id: 'drone',
    name: 'Drone kamikaze pilotable',
    tag: 'Mode 1v1 & Salons Custom',
    accent: '#22d3ee',
    summary:
      'Objet tactique rare permettant de prendre le contrôle d’un drone volant en vue embarquée (POV) pendant 30 secondes maximum, avec délai de réapparition au sol de 25 s après usage.',
    stats: [
      'Activation : Clic gauche (corps invisible & invincible)',
      'Vol libre 6 directions (avant/arrière/gauche/droite/haut/bas)',
      'Détonation manuelle : touche [B] (ou Clic gauche)',
      'Expiration à 30 s : disparaît sans explosion · Cooldown sol 25 s',
    ],
    tips: 'Pendant le vol, votre personnage disparaît complètement de la carte. Déclenchez l’explosion près de votre adversaire avant la fin des 30 secondes !',
  },
  {
    id: 'minicar',
    name: 'Mini voiture RC kamikaze',
    tag: 'Véhicule explosif · 5 secondes',
    accent: '#fb923c',
    summary:
      'Conduisez une voiture télécommandée à pleine vitesse pendant 5 secondes avant son explosion automatique.',
    stats: ['Durée : 5,0 secondes', 'Conducteur invulnérable (1 dégât final)', 'Turbo [Maj] & Saut [Espace]'],
    tips: 'Votre personnage disparaît le temps de la conduite : foncez droit sur vos ennemis avant le compte à rebours final.',
  },
  {
    id: 'sheep',
    name: 'Mouton montable (surnommé « Chien »)',
    tag: 'Monture · Activable en Custom · Échelle × 1,50',
    accent: '#34d399',
    summary:
      'Créature neutre (parfois surnommée « chien » par les joueurs) apparaissant progressivement après le début de manche. Appuyez sur Ramasser pour monter dessus. Désormais activable ou désactivable comme objet à part entière en Mode Custom sur toutes les cartes !',
    stats: ['Galop haute vitesse', 'Saut amplifié', 'Descente à tout moment avec [X]'],
    tips: 'Sa taille a été ajustée (× 1,50) pour ne plus gêner la visée : utilisez sa mobilité pour esquiver les grenades ou surprendre en hauteur.',
  },
];

const MODE_ENTRIES: WikiEntry[] = [
  {
    id: 'classic',
    name: 'Classique (1v1 à 5v5 & Chacun pour soi)',
    tag: 'Arsenal complet · Public ou Entre amis',
    accent: '#fbbf24',
    summary:
      'Affrontements dynamiques avec toutes les armes, objets spéciaux et montures sur Salle à manger, Terrain Basketball ou Cuisine. Créez un salon entre amis puis lancez en Public ou en Privé avec décompte de 5 s et Mode Spectateur libre en vol.',
    stats: ['2 à 10 joueurs (effectifs pairs ou impairs)', 'Cartes : Salle à manger, Basketball, Cuisine', 'Décompte 5 s & Caméra Spectateur libre'],
    tips: 'En cas d’élimination alors que des survivants combattent encore, explorez la carte librement en vue spectateur sans bruit !',
  },
  {
    id: 'only_sheriff',
    name: 'Only Sheriff',
    tag: 'Pistolet Nerf exclusif · 100% Custom en salon',
    accent: '#f59e0b',
    summary:
      'Duel tendu où chaque joueur démarre avec le Pistolet Nerf en emplacement 1. En salon entre amis, le mode est désormais 100 % personnalisable jusqu’à 10 joueurs (5v5) avec choix libre de la carte et des objets additionnels.',
    stats: ['2 joueurs en file rapide (4 cartes)', 'Jusqu’à 10 joueurs (5v5) et 100 % custom en salon', 'Pistolet Nerf personnel verrouillé'],
    tips: 'En salon privé, activez des objets bonus, choisissez la Cuisine ou passez en 5v5 tout en gardant le Nerf obligatoire.',
  },
  {
    id: 'kamikaze',
    name: 'Kamikaze (1v1 à 5v5)',
    tag: '20 bombes · Nerf [1] + Bombes [2]',
    accent: '#fb7185',
    summary:
      'Mode explosif en équipes sur Squid Game en file rapide (ou toute carte en salon custom). Pistolet Nerf en [1], 3 bombes de départ en [2] et largage automatique toutes les 7 secondes.',
    stats: ['Inventaire séparé Nerf / Bombes', 'Jusqu’à 20 variantes de bombes', 'Compatible Grenade piégée'],
    tips: 'Utilisez la molette ou [R] sur l’emplacement bombes pour choisir la bonne variante avant de dégoupiller.',
  },
  {
    id: 'custom',
    name: '1v1 Couteau & Mode Custom',
    tag: 'Mode de jeu sur mesure dans les salons',
    accent: '#a78bfa',
    summary:
      'Dans les salons entre amis, tout est personnalisable en temps réel : format (Équipes asymétriques acceptées ou Chacun pour soi), effectifs pairs ou impairs (2 à 10), cartes dont la Cuisine, PV, durée, arsenal Kamikaze, bombes et monture Mouton.',
    stats: ['Salon persistant · Pseudo & skin modifiables sur place', 'Chat public [Entrée] & transfert d’hôte (Étoile)', 'Équipes impaires / asymétriques autorisées'],
    tips: 'Le bouton étoile permet à l’hôte de transférer ses droits à un ami, en salon comme depuis le menu Pause !',
  },
];

export function WikiModal({ open, onClose }: WikiModalProps) {
  const [tab, setTab] = useState<WikiTab>('weapons');
  const [search, setSearch] = useState('');

  const query = search.trim().toLowerCase();

  const filteredBombs = useMemo(() => {
    return BOMB_VARIANT_IDS.map((id) => BOMB_VARIANTS[id]).filter(
      (b) =>
        !query ||
        b.name.toLowerCase().includes(query) ||
        b.shortEffect.toLowerCase().includes(query),
    );
  }, [query]);

  const filterList = (list: WikiEntry[]) =>
    list.filter(
      (entry) =>
        !query ||
        entry.name.toLowerCase().includes(query) ||
        entry.summary.toLowerCase().includes(query) ||
        entry.tips.toLowerCase().includes(query) ||
        entry.stats.some((s) => s.toLowerCase().includes(query)),
    );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#070e1d]/85 flex items-center justify-center p-4 pointer-events-auto">
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col bg-[#142342] border-[4px] border-[#0a1326] rounded-3xl shadow-[0_12px_0_#070d1b] text-white overflow-hidden">
        {/* Header */}
        <div className="p-5 sm:p-6 border-b-2 border-[#233a66] flex flex-wrap items-center justify-between gap-3 bg-[#101c37]">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#ffd166] border-2 border-[#0a1326] flex items-center justify-center text-[#0a1326] shadow-[0_4px_0_#b77d0b]">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-display font-bold text-2xl text-[#ffd166] leading-none">
                Wiki ChildWars · Guide des Armes &amp; Objets
              </h2>
              <p className="text-xs text-slate-300 mt-1">
                Tout savoir sur les dégâts, effets spéciaux (cryo, toxique, incendie, slime…), drones, grenades et modes.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-[#1d325c] hover:bg-[#274174] border-2 border-[#0a1326] cursor-pointer"
            aria-label="Fermer le Wiki"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs & Search */}
        <div className="px-5 py-3 bg-[#0e1930] border-b-2 border-[#233a66] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['weapons', 'Armes', Swords],
                ['items', 'Objets & Monture', Sparkles],
                ['bombs', '20 Bombes & Effets', Flame],
                ['modes', 'Modes de Jeu', ShieldAlert],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`px-3 py-1.5 rounded-xl border-2 text-xs font-bold cursor-pointer transition-colors flex items-center gap-1.5 ${
                  tab === key
                    ? 'bg-[#38bdf8] text-[#07162b] border-[#0a1326]'
                    : 'bg-[#17284b] text-slate-200 border-[#284070] hover:bg-[#1e3562]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher (cryo, drone, chien...)"
            className="w-full sm:w-64 px-3 py-1.5 rounded-xl bg-[#17284b] border-2 border-[#2a4375] text-xs font-semibold text-white placeholder:text-slate-400 focus:outline-none focus:border-[#38bdf8]"
          />
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {tab === 'weapons' &&
            filterList(WEAPON_ENTRIES).map((entry) => (
              <WikiCard key={entry.id} entry={entry} />
            ))}

          {tab === 'items' &&
            filterList(SPECIAL_ITEM_ENTRIES).map((entry) => (
              <WikiCard key={entry.id} entry={entry} />
            ))}

          {tab === 'modes' &&
            filterList(MODE_ENTRIES).map((entry) => (
              <WikiCard key={entry.id} entry={entry} />
            ))}

          {tab === 'bombs' && (
            <div className="space-y-3">
              <div className="rounded-2xl bg-[#0e1930] border-2 border-[#263c68] p-3.5 text-xs text-slate-200 leading-relaxed">
                Les bombes ci-dessous (dont la <strong className="text-sky-300">Cryo</strong>,{' '}
                <strong className="text-purple-300">Toxique</strong>,{' '}
                <strong className="text-orange-300">Incendie</strong>,{' '}
                <strong className="text-lime-300">Slime</strong>,{' '}
                <strong className="text-pink-300">Fée/Confetti</strong>,{' '}
                <strong className="text-fuchsia-300">Vortex</strong> et{' '}
                <strong className="text-emerald-300">Soin</strong>) apparaissent en mode{' '}
                <strong>Kamikaze</strong> ou peuvent être sélectionnées individuellement en salon custom.
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {filteredBombs.map((b) => (
                  <div
                    key={b.id}
                    className="rounded-2xl bg-[#0e1930] border-2 border-[#263c68] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3.5 h-3.5 rounded-full shrink-0 border border-white/40"
                          style={{ backgroundColor: b.colorHex }}
                        />
                        <span className="font-display font-bold text-sm text-white truncate">
                          {b.name}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono font-bold text-[#ffd166] shrink-0">
                        {b.damage} dmg · {b.radius.toFixed(1)}m
                      </span>
                    </div>
                    <p className="text-xs text-slate-200 leading-snug">{b.shortEffect}</p>
                    <div className="flex flex-wrap gap-2 text-[10px] font-mono text-slate-400">
                      <span>Mèche : {b.fuseSec.toFixed(1)}s</span>
                      <span>· Recul : {b.impulse.toFixed(1)}</span>
                      <span>· Auto-dégât : {Math.round(b.selfDamageFactor * 100)}%</span>
                      {b.sticky && <span className="text-amber-300">· Collante</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function WikiCard({ entry }: { entry: WikiEntry }) {
  return (
    <div className="rounded-2xl bg-[#0e1930] border-2 border-[#263c68] p-4 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span
            className="w-3.5 h-3.5 rounded-sm shrink-0 border border-white/40"
            style={{ backgroundColor: entry.accent }}
          />
          <h3 className="font-display font-bold text-base sm:text-lg text-white">
            {entry.name}
          </h3>
        </div>
        <span className="px-2.5 py-0.5 rounded-lg bg-[#17284b] border border-[#2f4d87] text-[11px] font-bold text-sky-200">
          {entry.tag}
        </span>
      </div>
      <p className="text-xs sm:text-sm text-slate-200 leading-relaxed">{entry.summary}</p>
      <div className="flex flex-wrap gap-1.5">
        {entry.stats.map((stat) => (
          <span
            key={stat}
            className="px-2.5 py-1 rounded-lg bg-[#142342] border border-[#2a4375] text-[11px] font-mono font-semibold text-[#ffd166]"
          >
            {stat}
          </span>
        ))}
      </div>
      <div className="text-[11px] text-emerald-200 bg-[#0d2624] border border-[#1f5c54] rounded-xl px-3 py-1.5">
        <strong>Astuce :</strong> {entry.tips}
      </div>
    </div>
  );
}
