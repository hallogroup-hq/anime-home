import type { Anime } from '@/types';

const ANILIST_URL = 'https://graphql.anilist.co';
const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 10500; // AniList: 30 judul per menit, tiap judul dihitung satu permintaan
const MAX_RETRY_WAIT_MS = 65000;
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };

export interface AniListMedia {
  title: { romaji?: string | null; english?: string | null };
  synonyms?: string[] | null;
  coverImage?: { extraLarge?: string | null } | null;
  bannerImage?: string | null;
}

export interface CoverMatch {
  anime: Anime;
  posterUrl: string;
  bannerUrl: string;
  matchedTitle: string;
}

/** Cover dari situs sumber sering diblokir ISP Indonesia, jadi perlu diganti. */
export function isSourceSiteCover(url?: string | null): boolean {
  try {
    return /(^|\.)(otakudesu|samehadaku|nontonanimeid)\.[a-z]+$/.test(new URL(url || '').hostname);
  } catch {
    return !url;
  }
}

/**
 * Samakan penulisan judul tanpa menghilangkan penanda season dan part:
 * "X 2nd Season", "X Season 2", dan "X II" sama, tetapi berbeda dari "X".
 */
export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/&#8211;|&#8212;/g, '-')
    .replace(/&#8217;|&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(?:sub(?:title)?\s*indo(?:nesia)?)\b/g, ' ')
    .replace(/\b(\d+)(?:st|nd|rd|th)\s+(season|part|cour)\b/g, '$2 $1')
    .replace(/\b(?:season|s)\s*(\d+)\b/g, ' ~$1 ')
    .replace(/\b(?:part|cour)\s*(\d+)\b/g, ' ^$1 ')
    .replace(/\s(ii|iii|iv|v|vi)(?=\s|$|:)/g, (_, r) => ` ~${ROMAN[r]} `)
    .replace(/~1\b/g, ' ')
    .replace(/[^a-z0-9~^]/g, '');
}

/** Hanya menerima judul yang sama persis setelah dinormalkan; poster yang salah lebih buruk daripada tidak ada. */
export function pickCover(anime: Anime, media: AniListMedia[]): CoverMatch | null {
  // Judul utama lebih dipercaya daripada alias
  for (const wanted of [anime.canonicalTitle, ...(anime.aliases || []).map((a) => a.title)]) {
    const key = normalizeTitle(wanted);
    if (key.length < 4) continue;
    for (const m of media) {
      const posterUrl = m.coverImage?.extraLarge;
      const matchedTitle = [m.title.romaji, m.title.english, ...(m.synonyms || [])].find((t) => t && normalizeTitle(t) === key);
      if (posterUrl && matchedTitle) return { anime, posterUrl, bannerUrl: m.bannerImage || posterUrl, matchedTitle };
    }
  }
  return null;
}

/** Kata kunci tanpa penanda season, karena pencarian AniList peka terhadap penulisannya. */
function searchTerm(title: string): string {
  return title.replace(/\(.*?\)|[#★☆!]/g, ' ').replace(/\s+/g, ' ').trim();
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function queryAniList(body: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(ANILIST_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 429 && attempt < 2) {
      await wait(Math.min((Number(res.headers.get('retry-after')) || 60) * 1000 + 1000, MAX_RETRY_WAIT_MS));
      continue;
    }
    if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
    return (await res.json()).data;
  }
}

/** Bila AniList gagal di tengah jalan, hasil yang sudah didapat tetap dikembalikan bersama error-nya. */
export async function findAniListCovers(list: Anime[]): Promise<{ matches: CoverMatch[]; unmatched: Anime[]; error?: string }> {
  const matches: CoverMatch[] = [];
  const unmatched: Anime[] = [];
  for (let i = 0; i < list.length; i += BATCH_SIZE) {
    if (i > 0) await wait(BATCH_DELAY_MS);
    const batch = list.slice(i, i + BATCH_SIZE);
    const variables = Object.fromEntries(batch.map((a, n) => [`s${n}`, searchTerm(a.canonicalTitle)]));
    const query = `query (${batch.map((_, n) => `$s${n}: String`).join(', ')}) {
      ${batch.map((_, n) => `r${n}: Page(perPage: 10) { media(search: $s${n}, type: ANIME) { title { romaji english } synonyms coverImage { extraLarge } bannerImage } }`).join('\n')}
    }`;
    let data: any;
    try {
      data = await queryAniList(JSON.stringify({ query, variables }));
    } catch (err) {
      return { matches, unmatched, error: err instanceof Error ? err.message : String(err) };
    }
    batch.forEach((anime, n) => {
      const match = pickCover(anime, data?.[`r${n}`]?.media || []);
      if (match) matches.push(match);
      else unmatched.push(anime);
    });
  }
  return { matches, unmatched };
}
