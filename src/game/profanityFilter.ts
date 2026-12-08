/**
 * Strict French + English profanity & insult moderation filter shared across
 * server and PeerJS host/client chat channels.
 */

const EXACT_BANNED_TOKENS = new Set<string>([
  // French insults & slurs
  'connard',
  'connards',
  'connasse',
  'connasses',
  'salope',
  'salopes',
  'salopard',
  'salop',
  'pute',
  'putes',
  'putain',
  'encule',
  'encules',
  'enculer',
  'enculee',
  'fdp',
  'ntm',
  'nique',
  'niquer',
  'niquetamere',
  'batard',
  'batards',
  'batarde',
  'merde',
  'merdeux',
  'pd',
  'pede',
  'pedale',
  'tapette',
  'gouine',
  'bougnoule',
  'negro',
  'negre',
  'youpin',
  'feuj',
  'chintok',
  'bamboula',
  'mongol',
  'mongole',
  'triso',
  'attarde',
  'debile',
  'abruti',
  'abrutie',
  'cretin',
  'cretine',
  'enfoire',
  'enfoiree',
  'ordure',
  'raclure',
  'sousmerde',
  'petasse',
  'pouffiasse',
  'couille',
  'couillon',
  'branleur',
  'branleuse',
  'suceur',
  'suceuse',
  'trouduc',
  'tg',
  'ta gueule',
  'ferme ta gueule',
  'ftg',
  'fils de pute',
  'va te faire',
  'creve',
  'suicide',
  'kys',
  // English insults & slurs
  'fuck',
  'fucking',
  'fucker',
  'motherfucker',
  'mf',
  'bitch',
  'bitches',
  'asshole',
  'bastard',
  'dickhead',
  'cunt',
  'whore',
  'slut',
  'faggot',
  'fag',
  'retard',
  'retarded',
  'nigger',
  'nigga',
  'chink',
  'kike',
  'spic',
  'tranny',
  'wanker',
  'prick',
  'twat',
  'shit',
  'bullshit',
  'dumbass',
  'jackass',
  'stfu',
]);

const SUBSTRING_BANNED_ROOTS = [
  'encul',
  'niquetam',
  'filsdeput',
  'connard',
  'connass',
  'pouffiass',
  'bougnoul',
  'motherfuck',
  'nigger',
  'faggot',
  'asshole',
  'dickhead',
];

function stripDiacritics(input: string): string {
  return input.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeLeet(input: string): string {
  return stripDiacritics(input.toLowerCase())
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/!/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/@/g, 'a')
    .replace(/5/g, 's')
    .replace(/\$/g, 's')
    .replace(/7/g, 't')
    .replace(/\*/g, '')
    .replace(/[_.-]+/g, ' ');
}

export interface ProfanityCheckResult {
  flagged: boolean;
  matchedTerms: string[];
  censoredText: string;
}

export function checkProfanity(rawText: string): ProfanityCheckResult {
  const clean = rawText.trim();
  if (!clean) {
    return { flagged: false, matchedTerms: [], censoredText: '' };
  }

  const matchedTerms: string[] = [];
  const normalizedFull = normalizeLeet(clean);
  const compactNoSpaces = normalizedFull.replace(/[^a-z0-9]/g, '');

  for (const root of SUBSTRING_BANNED_ROOTS) {
    if (compactNoSpaces.includes(root)) {
      matchedTerms.push(root);
    }
  }

  const words = normalizedFull.split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (EXACT_BANNED_TOKENS.has(w)) {
      matchedTerms.push(w);
    }
    if (i + 1 < words.length) {
      const pair = `${w} ${words[i + 1]}`;
      if (EXACT_BANNED_TOKENS.has(pair)) {
        matchedTerms.push(pair);
      }
    }
    if (i + 2 < words.length) {
      const triple = `${w} ${words[i + 1]} ${words[i + 2]}`;
      if (EXACT_BANNED_TOKENS.has(triple)) {
        matchedTerms.push(triple);
      }
    }
  }

  const flagged = matchedTerms.length > 0;
  let censoredText = clean;
  if (flagged) {
    censoredText = clean
      .split(/(\s+)/)
      .map((part) => {
        if (/^\s+$/.test(part)) return part;
        const norm = normalizeLeet(part).replace(/[^a-z0-9]/g, '');
        if (
          EXACT_BANNED_TOKENS.has(norm) ||
          SUBSTRING_BANNED_ROOTS.some((r) => norm.includes(r))
        ) {
          return '*'.repeat(Math.max(3, part.length));
        }
        return part;
      })
      .join('');
  }

  return {
    flagged,
    matchedTerms: Array.from(new Set(matchedTerms)),
    censoredText,
  };
}

export const CHAT_BAN_STRIKE_LIMIT = 3;
