import fs from 'fs';
import path from 'path';
import { db } from '@/lib/services/store';
import { Anime, Episode, Season, StreamVariant } from '@/types';
import { getOngoingAnime, getAnimeDetails, getEpisodeStreams, searchAnime } from '@/lib/services/otakudesuScraper.mjs';
import { SamehadakuScraper } from '@/lib/services/samehadakuScraper';
import { NontonAnimeIDScraper } from '@/lib/services/nontonanimeidScraper';
import { isAllowedStreamHost } from '@/lib/services/streamSecurity';
import { TursoService } from '@/lib/services/tursoService';
import { getTursoClient } from '@/lib/db/tursoClient';
import { findAniListCovers, isSourceSiteCover } from '@/lib/services/coverService';

const LIVE_DATA_PATH = path.resolve('src/lib/data/live_data.json');

type SourceName = 'Samehadaku' | 'Otakudesu' | 'NontonAnimeID';

export interface SyncUpdateItem {
  animeId: string;
  animeTitle: string;
  isNewAnime: boolean;
  episodeNumber: number;
  displayNumber: string;
  episodeTitle: string;
  sourceUrl: string;
  sourceName: SourceName | 'DualSource';
  variantsAdded: number;
  providers: string[];
}

export interface OngoingSyncReport {
  timestamp: string;
  /** partial = sebagian tersimpan, tetapi ada sumber utama atau penyimpanan yang gagal */
  status: 'success' | 'no_updates' | 'partial' | 'error';
  checkedAnimeCount: number;
  newAnimeCount: number;
  newEpisodesCount: number;
  updates: SyncUpdateItem[];
  /** Episode yang tidak diterbitkan karena belum ada video yang bisa diputar */
  skipped: { animeTitle: string; episodeNumber: number; reason: string }[];
  /** Masalah yang membuat status menjadi partial atau error */
  failures: string[];
  warnings: string[];
  coversUpdated: { animeTitle: string; matchedTitle: string }[];
  /** Cover masih dari situs sumber karena judulnya tidak ada yang sama persis di AniList */
  coversUnmatched: string[];
  /** Episode yang belum sempat diproses dan dilanjutkan pada run berikutnya */
  remainingBackfill: number;
  message: string;
}

interface SyncOptions {
  dryRun?: boolean;
  /** Batas episode lama per run, supaya satu serial panjang tidak menahan sync */
  maxBackfill?: number;
}

interface ScrapedStream {
  key: string;
  providerId: string;
  providerName: string;
  quality: string;
  url: string;
  priority: number;
}

interface EpisodeCandidate {
  source: SourceName;
  url: string;
  title?: string;
  airedAt?: string;
  load: () => Promise<ScrapedStream[]>;
}

interface EpisodeJob {
  anime: Anime;
  isNew: boolean;
  ordinal: number;
  isLatest: boolean;
  candidates: EpisodeCandidate[];
}

const DEFAULT_MAX_BACKFILL = 300;
const CONCURRENCY = 3;
const MONTHS = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];

/** Player cadangan Alpha/Beta hanya memutar klip contoh, jadi tidak dihitung sebagai video asli. */
function isPlayable(url: string): boolean {
  return url.startsWith('https://') && isAllowedStreamHost(url) && !new URL(url).hostname.endsWith('nontonanimeid.boats');
}

/** Hasil scraping YouTube adalah trailer, bukan episode. */
function isEpisodeStream(url: string): boolean {
  return isPlayable(url) && !/(^|\.)(youtube(-nocookie)?\.com|youtu\.be)$/.test(new URL(url).hostname);
}

/** Nomor episode bulat. Judul tanpa nomor, "12.5", atau "1-12" menghasilkan null. */
function parseEpisodeNumber(text: unknown): number | null {
  const m = String(text ?? '').match(/(?:^\s*|episode\s*)(\d+)(?!\d|[.,]\d|\s*[-\u2013]\s*\d)/i);
  return m ? parseInt(m[1], 10) : null;
}

function parseIndonesianDate(text?: string | null): string | undefined {
  const m = text?.match(/(\d{1,2})\s+([a-z]+)\s*,?\s*(\d{4})/i);
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  return m && month >= 0 ? new Date(Date.UTC(Number(m[3]), month, Number(m[1]))).toISOString() : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

function unescapeHtml(s: string): string {
  return s
    .replace(/&#8211;/g, '-')
    .replace(/&#8212;/g, '-')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractSeason(title: string): number | null {
  const norm = unescapeHtml(title).toLowerCase();
  const m1 = norm.match(/(?:season|s|cour|part)\s*(\d+)/i);
  if (m1) return parseInt(m1[1]);
  const m2 = norm.match(/(\d+)(?:st|nd|rd|th)\s*season/i);
  if (m2) return parseInt(m2[1]);
  if (/\bvi\b/.test(norm)) return 6;
  if (/\bv\b/.test(norm)) return 5;
  if (/\biv\b/.test(norm)) return 4;
  if (/\biii\b/.test(norm)) return 3;
  if (/\bii\b/.test(norm)) return 2;
  return null;
}

function cleanBaseTitle(title: string): string {
  return unescapeHtml(title)
    .toLowerCase()
    .replace(/(?:season|s|cour|part)\s*\d+/gi, ' ')
    .replace(/\d+(?:st|nd|rd|th)\s*season/gi, ' ')
    .replace(/\b(?:ii|iii|iv|v|vi)\b/gi, ' ')
    .replace(/\b(?:sub\s*indo|subtitle\s*indonesia)\b/gi, ' ')
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getSpacelessBase(title: string): string {
  return cleanBaseTitle(title).replace(/[^a-z0-9]/g, '');
}

const CROSS_SOURCE_SYNONYMS: Record<string, string> = {
  'tempal': 'overgeared',
  'tempal item no chikara': 'overgeared',
  'item no chikara': 'overgeared',
  'chii fuyo': 'tsuihou sareta cheat fuyo majutsushi',
  'mission yozakura family': 'yozakura san chi no daisakusen',
  'yozakura family': 'yozakura san chi no daisakusen',
  'chitose-kun wa ramune bin no naka cour 2': 'chitose-kun wa ramune bin no naka part 2',
  'chitose-kun wa ramune bin no naka part 2': 'chitose-kun wa ramune bin no naka part 2',
  'bleach sennen kessen hen kashin tan': 'bleach thousand year blood war kashin tan',
  'bleach sennen kessen hen kashin tan cour 4': 'bleach thousand year blood war kashin tan',
};

export class OngoingSyncService {
  /**
   * Helper to find or auto-ingest anime and season in store
   */
  private static getOrCreateAnime(
    rawTitle: string,
    posterUrl: string,
    epNum: number,
    scheduleDay: string,
    synopsisText?: string,
    genresList?: string[]
  ): { anime: Anime; isNew: boolean; isFuzzy: boolean } {
    const timestamp = new Date().toISOString();
    const cleanRaw = unescapeHtml(rawTitle).trim();
    const normTitle = cleanRaw.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    const rawSpaceless = normTitle.replace(/\s+/g, '');
    const rawSeason = extractSeason(cleanRaw);
    let rawBaseSpaceless = getSpacelessBase(cleanRaw);

    // Check if known cross-source synonym applies
    if (CROSS_SOURCE_SYNONYMS[normTitle]) {
      rawBaseSpaceless = getSpacelessBase(CROSS_SOURCE_SYNONYMS[normTitle]);
    } else {
      for (const [k, v] of Object.entries(CROSS_SOURCE_SYNONYMS)) {
        if (normTitle.includes(k)) {
          rawBaseSpaceless = getSpacelessBase(v);
          break;
        }
      }
    }

    const allAnime = db.getAnimeList();

    // 1. Exact match on canonical title, slug, or alias (both spaced and spaceless)
    let matched = allAnime.find(a => {
      if (a.id === 'anime-sbr') return false; // Preserve PRD chapter 19 scheduled benchmark
      const cleanA = unescapeHtml(a.canonicalTitle);
      const normA = cleanA.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
      const aSpaceless = normA.replace(/\s+/g, '');

      if (normA === normTitle || aSpaceless === rawSpaceless) return true;
      if (a.slug === slugify(cleanRaw)) return true;

      for (const al of a.aliases || []) {
        const cleanAl = unescapeHtml(al.title);
        const normAl = cleanAl.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
        if (normAl === normTitle || normAl.replace(/\s+/g, '') === rawSpaceless) return true;
      }
      return false;
    });

    // 2. Base title and season match (ignoring spacing, symbol variations, and season phrasing).
    // Kecocokan sebagian judul (3) bisa salah serial, jadi ditandai fuzzy oleh pemanggil.
    let isFuzzy = false;
    for (const allowPartial of [false, true]) {
      if (matched) break;
      isFuzzy = allowPartial;
      matched = allAnime.find(a => {
        if (a.id === 'anime-sbr') return false;
        const cleanA = unescapeHtml(a.canonicalTitle);
        const aSeason = extractSeason(cleanA);

        // Disallow cross-season matching (e.g. Season 2 must not match Season 1 / unnumbered)
        if (rawSeason !== null && aSeason !== null && rawSeason !== aSeason) return false;
        if (rawSeason !== null && aSeason === null && rawSeason > 1) return false;
        if (rawSeason === null && aSeason !== null && aSeason > 1) return false;

        const aBaseSpaceless = getSpacelessBase(cleanA);
        if (rawBaseSpaceless && aBaseSpaceless) {
          if (rawBaseSpaceless === aBaseSpaceless) return true;
          if (allowPartial && rawBaseSpaceless.length > 6 && aBaseSpaceless.length > 6) {
            if (rawBaseSpaceless.includes(aBaseSpaceless) || aBaseSpaceless.includes(rawBaseSpaceless)) {
              return true;
            }
          }
        }

        // Also check aliases with season compatibility
        for (const al of a.aliases || []) {
          const cleanAl = unescapeHtml(al.title);
          const alSeason = extractSeason(cleanAl);
          if (rawSeason !== null && alSeason !== null && rawSeason !== alSeason) continue;

          const alBaseSpaceless = getSpacelessBase(cleanAl);
          if (rawBaseSpaceless && alBaseSpaceless) {
            if (rawBaseSpaceless === alBaseSpaceless) return true;
            if (allowPartial && rawBaseSpaceless.length > 6 && alBaseSpaceless.length > 6) {
              if (rawBaseSpaceless.includes(alBaseSpaceless) || alBaseSpaceless.includes(rawBaseSpaceless)) {
                return true;
              }
            }
          }
        }

        return false;
      });
    }

    if (matched) {
      // Update schedule to specific day if currently 'Berkala'
      if (scheduleDay && scheduleDay !== 'Berkala' && matched.airingStatus === 'airing') {
        const currentDay = matched.scheduleWIB?.split(',')[0]?.trim();
        if (!currentDay || currentDay === 'Berkala') {
          matched.scheduleWIB = `${scheduleDay}, 19:00 WIB`;
        }
      }

      // Record alternate title as alias if not already present
      if (!matched.aliases) matched.aliases = [];
      const hasAlias = matched.aliases.some(al =>
        al.title.toLowerCase() === cleanRaw.toLowerCase() ||
        (al.normalizedTitle && al.normalizedTitle === normTitle)
      );
      if (!hasAlias && cleanRaw.toLowerCase() !== matched.canonicalTitle.toLowerCase()) {
        matched.aliases.push({
          id: `alias-${slugify(cleanRaw)}`,
          animeId: matched.id,
          locale: 'id-ID',
          title: cleanRaw,
          titleType: 'alias',
          normalizedTitle: normTitle,
        });
      }

      return { anime: matched, isNew: false, isFuzzy };
    }

    // Auto-create new anime
    const baseSlug = slugify(rawTitle);
    const animeId = `anime-${baseSlug}`;

    const newAnime: Anime = {
      id: animeId,
      canonicalTitle: rawTitle,
      slug: baseSlug,
      mediaType: 'TV',
      synopsis: synopsisText || `Serial anime ${rawTitle} subtitle Indonesia. Tayang berkala dengan update episode terbaru di Anime Home.`,
      firstAirDate: new Date().toISOString().split('T')[0],
      year: new Date().getUTCFullYear(),
      seasonPeriod: 'Fall',
      maturityRating: 'PG-13',
      airingStatus: 'airing',
      publishState: 'published',
      posterUrl: posterUrl,
      bannerUrl: posterUrl,
      genres: genresList && genresList.length > 0 ? genresList : ['Action', 'Fantasy', 'Shounen'],
      aliases: [
        {
          id: `title-${baseSlug}-primary`,
          animeId,
          locale: 'id-ID',
          title: rawTitle,
          titleType: 'canonical',
          normalizedTitle: baseSlug,
        }
      ],
      totalCanonicalEpisodes: epNum,
      scheduleWIB: `${scheduleDay || 'Berkala'}, 19:00 WIB`,
      seasonReadinessState: 'READY_ONGOING',
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    (db as any).anime.unshift(newAnime);
    return { anime: newAnime, isNew: true, isFuzzy: false };
  }

  private static buildSeason(anime: Anime, ordinal: number, timestamp: string): Season {
    const seasonNumber = extractSeason(anime.canonicalTitle) || 1;
    return {
      id: `season-${anime.slug}-s${seasonNumber}`,
      animeId: anime.id,
      seasonNumber,
      title: anime.canonicalTitle,
      year: anime.year || new Date().getUTCFullYear(),
      seasonPeriod: anime.seasonPeriod || 'Fall',
      canonicalEpisodesCount: ordinal,
      airedEpisodesCount: ordinal,
      verifiedEpisodesCount: ordinal,
      missingEpisodes: [],
      readinessState: 'READY_ONGOING',
      licenseType: 'free_embed',
      updatedAt: timestamp,
    };
  }

  private static hasPlayableStream(episodeId: string): boolean {
    return db.getVariantsByEpisodeId(episodeId).some((v: StreamVariant) => isPlayable(v.embedUrl));
  }

  private static async loadSamehadakuStreams(url: string): Promise<ScrapedStream[]> {
    const streams = await SamehadakuScraper.getEpisodeStreams(url);
    return streams.map((s, idx) => ({
      key: `sh-${idx}`,
      providerId: s.serverName.toLowerCase().includes('mega') ? 'prov-mega' : 'prov-blogger',
      providerName: s.serverName,
      quality: s.quality || '720p',
      url: s.iframeSrc,
      priority: 15 - idx,
    }));
  }

  private static async loadOtakudesuStreams(url: string): Promise<ScrapedStream[]> {
    const info: any = await getEpisodeStreams(url, { resolveAllMirrors: true });
    const mirrors: any[] = [...(info.resolvedStreams || [])];
    if (info.defaultStreamUrl) mirrors.push({ server: 'default', iframeSrc: info.defaultStreamUrl });

    const streams = new Map<string, ScrapedStream>();
    for (const s of mirrors) {
      const src: string = s.iframeSrc || '';
      if (!src || src.includes('/maintenance')) continue;
      let stream: ScrapedStream | null = null;
      if (s.server === 'vidhide' || src.includes('vidhide')) {
        const quality = s.quality || '720p';
        stream = { key: `otaku-vidhide-${quality}`, providerId: 'prov-vidhide', providerName: `Vidhide High-Speed ${quality}`, quality, url: src, priority: 20 };
      } else if (s.server === 'mega' || src.includes('mega.nz')) {
        const quality = s.quality || '720p';
        stream = { key: `otaku-mega-${quality}`, providerId: 'prov-mega', providerName: `Mega Cloud Player ${quality}`, quality, url: src, priority: 18 };
      } else if (s.server === 'blogs' || src.includes('blogger.com')) {
        const quality = s.quality || '480p';
        stream = { key: `otaku-blogs-${quality}`, providerId: 'prov-blogger', providerName: `Google Blogger CDN ${quality}`, quality, url: src, priority: 19 };
      } else if (src.includes('desustream.')) {
        stream = { key: 'otaku-desu', providerId: 'prov-desu', providerName: 'DesuStream Fast CDN', quality: '480p', url: src, priority: 15 };
      }
      if (stream && !streams.has(stream.key)) streams.set(stream.key, stream);
    }
    return [...streams.values()];
  }

  private static async loadNontonStreams(url: string): Promise<ScrapedStream[]> {
    const streams = await NontonAnimeIDScraper.getEpisodeStreams(url);
    return streams.map((s, idx) => ({
      key: `na-${idx}`,
      providerId: s.providerId,
      providerName: s.providerName,
      quality: s.quality,
      url: s.iframeSrc,
      priority: s.priority,
    }));
  }

  /** Episode lengkap dari Otakudesu, hanya bila judul dan season-nya sama persis. */
  private static async findOtakudesuEpisodes(title: string): Promise<any[]> {
    const results: any[] = await searchAnime(title).catch(() => []);
    const match = results.find((r) =>
      getSpacelessBase(r.title) === getSpacelessBase(title) &&
      (extractSeason(r.title) || 1) === (extractSeason(title) || 1)
    );
    if (!match) return [];
    const details: any = await getAnimeDetails(match.url).catch(() => ({}));
    return details.episodes || [];
  }

  /**
   * Cari video, simpan ke Turso, lalu perbarui store.
   * Episode tanpa video asli tidak diterbitkan dan dicoba lagi pada run berikutnya.
   */
  private static async processJob(
    job: EpisodeJob,
    report: OngoingSyncReport,
    options: SyncOptions
  ): Promise<void> {
    const { anime, ordinal, isLatest } = job;
    const { timestamp } = report;
    try {
      const siblings = db.getEpisodesByAnimeId(anime.id);
      const existing = siblings.find((e) => e.ordinal === ordinal);

      const streams: ScrapedStream[] = [];
      const rejectedHosts = new Set<string>();
      let used: EpisodeCandidate | undefined;
      const errors: string[] = [];
      for (const candidate of job.candidates) {
        // Episode lama cukup satu sumber; episode terbaru memakai semua sumber
        if (used && !isLatest) break;
        try {
          const loaded = await candidate.load();
          const playable = loaded.filter((s) => isEpisodeStream(s.url));
          loaded.filter((s) => !isEpisodeStream(s.url)).forEach((s) => {
            try { rejectedHosts.add(new URL(s.url).hostname); } catch { rejectedHosts.add('url tidak valid'); }
          });
          if (playable.length > 0) {
            used = used || candidate;
            streams.push(...playable);
          }
        } catch (err) {
          errors.push(`${candidate.source}: ${errorMessage(err)}`);
        }
      }

      if (!used) {
        const reason = [
          rejectedHosts.size > 0 ? `host tidak diizinkan: ${[...rejectedHosts].join(', ')}` : '',
          ...errors,
        ].filter(Boolean).join('; ') || 'tidak ada video di sumber';
        report.skipped.push({ animeTitle: anime.canonicalTitle, episodeNumber: ordinal, reason });
        return;
      }

      const displayNumber = String(ordinal).padStart(2, '0');
      const episodeId = existing?.id
        ?? (anime.id === 'anime-conan-s30' ? `ep-conan-${ordinal}` : `ep-${anime.id.replace(/^anime-/, '')}-${ordinal}`);

      // Homepage mengurutkan dari airedAt: "sekarang" hanya untuk episode yang benar-benar paling baru
      const isNewRelease = isLatest && siblings.every((e) => e.ordinal < ordinal);
      const episode: Episode = existing ?? {
        id: episodeId,
        animeId: anime.id,
        ordinal,
        displayNumber,
        episodeType: 'standard',
        title: used.title || `${anime.canonicalTitle} Episode ${displayNumber}`,
        durationMinutes: 24,
        publishState: 'published',
        airedAt: isNewRelease ? timestamp : used.airedAt,
        airingState: 'aired',
        subtitleState: 'available',
        watchabilityState: 'eligible_verified',
      };

      const variants: StreamVariant[] = streams.map((s) => ({
        id: `var-${episodeId}-${s.key}`,
        episodeId,
        providerId: s.providerId,
        providerName: s.providerName,
        qualityLabel: s.quality as StreamVariant['qualityLabel'],
        sourceRef: `${anime.id}-ep-${ordinal}-${s.key}`,
        embedUrl: s.url,
        audioLocale: 'ja-JP',
        subtitleLocale: 'id-ID',
        priority: s.priority,
        verificationState: 'verified',
        moderationState: 'approved',
        lastCheckedAt: timestamp,
      }));

      const season = db.getSeasonByAnimeId(anime.id) ? undefined : this.buildSeason(anime, ordinal, timestamp);

      if (!options.dryRun && getTursoClient()) {
        try {
          await TursoService.insertNewEpisodeWithVariants(episode, variants, anime, season);
        } catch (err) {
          report.failures.push(`Gagal menyimpan ${anime.canonicalTitle} episode ${ordinal}: ${errorMessage(err)}`);
          return;
        }
      }

      db.registerEpisode(episode);
      db.registerVariants(variants);
      anime.totalCanonicalEpisodes = Math.max(anime.totalCanonicalEpisodes || 0, ordinal);
      if (season && !db.getSeasonByAnimeId(anime.id)) (db as any).seasons.push(season);
      const storedSeason = db.getSeasonByAnimeId(anime.id);
      if (storedSeason) {
        storedSeason.verifiedEpisodesCount = Math.max(storedSeason.verifiedEpisodesCount, ordinal);
        storedSeason.canonicalEpisodesCount = Math.max(storedSeason.canonicalEpisodesCount, ordinal);
      }

      console.log(`[OngoingSyncService] ${options.dryRun ? '[uji] ' : ''}${anime.canonicalTitle} episode ${ordinal}: ${variants.length} server`);
      report.updates.push({
        animeId: anime.id,
        animeTitle: anime.canonicalTitle,
        isNewAnime: job.isNew,
        episodeNumber: ordinal,
        displayNumber,
        episodeTitle: episode.title || '',
        sourceUrl: used.url,
        sourceName: used.source,
        variantsAdded: variants.length,
        providers: [...new Set(variants.map((v) => v.providerName))],
      });
    } catch (err) {
      report.failures.push(`Gagal memproses ${anime.canonicalTitle} episode ${ordinal}: ${errorMessage(err)}`);
    }
  }

  /** Ganti cover yang masih mengarah ke situs sumber dengan poster AniList. Cover lain tidak disentuh. */
  private static async replaceSourceCovers(report: OngoingSyncReport, options: SyncOptions): Promise<void> {
    const targets = db.getAnimeList().filter((a) => isSourceSiteCover(a.posterUrl));
    if (targets.length === 0) return;
    console.log(`[OngoingSyncService] Mencari ${targets.length} cover di AniList`);
    const { matches, unmatched, error } = await findAniListCovers(targets);
    if (error) report.warnings.push(`Pencarian cover berhenti: ${error}. Dilanjutkan pada run berikutnya`);
    report.coversUnmatched = unmatched.map((a) => a.canonicalTitle);
    for (const { anime, posterUrl, bannerUrl, matchedTitle } of matches) {
      const banner = isSourceSiteCover(anime.bannerUrl) ? bannerUrl : null;
      try {
        if (!options.dryRun && getTursoClient() &&
          !(await TursoService.replaceCover(anime.id, anime.posterUrl || null, posterUrl, banner))) continue;
      } catch (err) {
        report.failures.push(`Gagal menyimpan cover ${anime.canonicalTitle}: ${errorMessage(err)}`);
        continue;
      }
      anime.posterUrl = posterUrl;
      if (banner) anime.bannerUrl = banner;
      report.coversUpdated.push({ animeTitle: anime.canonicalTitle, matchedTitle });
    }
  }

  /**
   * Sinkronkan anime ongoing dari Otakudesu, Samehadaku, dan NontonAnimeID ke Turso.
   * Daftar episode di sumber dibandingkan dengan database, jadi anime baru mendapat
   * semua episodenya dan run yang terputus dilanjutkan pada run berikutnya.
   */
  public static async syncOngoingAnime(options: SyncOptions = {}): Promise<OngoingSyncReport> {
    const timestamp = new Date().toISOString();
    const store = db as any;
    const report: OngoingSyncReport = {
      timestamp, status: 'no_updates', checkedAnimeCount: 0, newAnimeCount: 0, newEpisodesCount: 0,
      updates: [], skipped: [], failures: [], warnings: [], coversUpdated: [], coversUnmatched: [], remainingBackfill: 0, message: '',
    };
    console.log(`[OngoingSyncService] Mulai sync ${options.dryRun ? '(mode uji) ' : ''}${timestamp}`);

    const before = { anime: store.anime, seasons: store.seasons, episodes: store.episodes, variants: store.variants };
    try {
      // 1. Turso adalah sumber kebenaran. Bila gagal dibaca, berhenti: data lama tidak boleh dipakai menulis.
      if (getTursoClient()) {
        const snapshot = await TursoService.fetchFullSnapshot();
        if (snapshot.anime.length === 0 || snapshot.episodes.length === 0) {
          throw new Error('Katalog di Turso kosong atau tidak terbaca');
        }
        Object.assign(store, snapshot);
      } else {
        Object.assign(store, structuredClone(before));
      }

      // 2. Daftar rilis dari semua sumber
      const [otaku, samehada, nonton, conan] = await Promise.all([
        getOngoingAnime().catch(() => []) as Promise<any[]>,
        SamehadakuScraper.getLatestReleases().catch(() => []),
        NontonAnimeIDScraper.getLatestReleases().catch(() => []),
        NontonAnimeIDScraper.getLatestConanEpisodes().catch(() => []),
      ]);
      console.log(`[OngoingSyncService] Otakudesu ${otaku.length}, Samehadaku ${samehada.length}, NontonAnimeID ${nonton.length}`);
      report.checkedAnimeCount = otaku.length + samehada.length + nonton.length;
      if (otaku.length === 0) report.failures.push('Otakudesu tidak mengembalikan daftar anime');
      if (samehada.length === 0) report.failures.push('Samehadaku tidak mengembalikan daftar rilis');
      if (nonton.length === 0) report.warnings.push('NontonAnimeID tidak tersedia');
      if (report.checkedAnimeCount === 0) throw new Error('Semua sumber gagal dibaca');

      // 3. Susun pekerjaan: satu per episode, dengan kandidat dari semua sumber
      const jobs = new Map<string, EpisodeJob>();
      const newAnimeIds = new Set<string>();
      const addJob = (anime: Anime, ordinal: number, isLatest: boolean, candidate: EpisodeCandidate) => {
        const key = `${anime.id}#${ordinal}`;
        const job = jobs.get(key);
        if (job) {
          job.candidates.push(candidate);
          job.isLatest = job.isLatest || isLatest;
          return;
        }
        const existing = db.getEpisodesByAnimeId(anime.id).find((e) => e.ordinal === ordinal);
        if (existing && this.hasPlayableStream(existing.id)) return;
        jobs.set(key, { anime, isNew: newAnimeIds.has(anime.id), ordinal, isLatest, candidates: [candidate] });
      };
      const resolveAnime = (title: string, poster: string, ordinal: number, day: string, synopsis?: string, genres?: string[]) => {
        const found = this.getOrCreateAnime(title, poster, ordinal, day, synopsis, genres);
        if (found.isNew) newAnimeIds.add(found.anime.id);
        if (found.isFuzzy) report.warnings.push(`"${title}" dicocokkan sebagian dengan "${found.anime.canonicalTitle}", hanya episode terbaru yang diambil`);
        return found;
      };
      const addOtakudesuEpisodes = (anime: Anime, episodes: any[], onlyLatest: boolean) => {
        const parsed = episodes
          .map((e) => ({ ...e, ordinal: parseEpisodeNumber(e.title.match(/episode.*/i)?.[0]) }))
          .filter((e) => e.ordinal !== null);
        const latest = Math.max(...parsed.map((e) => e.ordinal));
        for (const e of parsed) {
          if (onlyLatest && e.ordinal !== latest) continue;
          addJob(anime, e.ordinal, e.ordinal === latest, {
            source: 'Otakudesu', url: e.url, title: e.title, airedAt: parseIndonesianDate(e.date),
            load: () => this.loadOtakudesuStreams(e.url),
          });
        }
        return parsed.length;
      };

      // 3a. Otakudesu lebih dulu: metadatanya paling lengkap dan memuat daftar semua episode
      const otakuDetails = new Map<string, any>();
      await mapLimit(otaku, CONCURRENCY, async (item) => {
        otakuDetails.set(item.url, await getAnimeDetails(item.url).catch(() => null));
      });
      const coveredByOtaku = new Set<string>();
      let readableDetails = 0;
      for (const item of otaku) {
        const details = otakuDetails.get(item.url);
        if (!details?.episodes?.length) continue;
        readableDetails++;
        const latest = Math.max(1, ...details.episodes.map((e: any) => parseEpisodeNumber(e.title.match(/episode.*/i)?.[0]) || 0));
        const { anime, isFuzzy } = resolveAnime(
          item.title.trim(), details.posterUrl || item.posterUrl, latest, item.releaseDay || 'Berkala', details.synopsis, details.genres
        );
        if (addOtakudesuEpisodes(anime, details.episodes, isFuzzy) > 0 && !isFuzzy) coveredByOtaku.add(anime.id);
      }
      if (otaku.length > 0 && readableDetails < otaku.length / 2) {
        report.failures.push(`Daftar episode Otakudesu hanya terbaca untuk ${readableDetails} dari ${otaku.length} anime`);
      }

      // 3b. Samehadaku
      for (const item of samehada) {
        const title = unescapeHtml(item.series_title || item.title || '').trim();
        const url = item.data?.url || item.url || '';
        const ordinal = parseEpisodeNumber(item.data?.episode || item.episode);
        if (!title || !url || ordinal === null) {
          report.warnings.push(`Samehadaku: "${title || url}" dilewati karena nomor episodenya tidak jelas`);
          continue;
        }
        const { anime, isFuzzy } = resolveAnime(title, item.thumb || item.img || '', ordinal, 'Berkala');
        const candidate = (epUrl: string, epTitle?: string): EpisodeCandidate => ({
          source: 'Samehadaku', url: epUrl, title: epTitle, load: () => this.loadSamehadakuStreams(epUrl),
        });
        addJob(anime, ordinal, true, candidate(url, item.title));
        if (isFuzzy || coveredByOtaku.has(anime.id)) continue;

        // Serial yang tidak ada di daftar ongoing Otakudesu: lengkapi bila episode sebelumnya kurang
        const playable = db.getEpisodesByAnimeId(anime.id).filter((e) => e.ordinal < ordinal && this.hasPlayableStream(e.id));
        if (playable.length >= ordinal - 1) continue;
        coveredByOtaku.add(anime.id);
        addOtakudesuEpisodes(anime, await this.findOtakudesuEpisodes(title), false);
        for (const e of await SamehadakuScraper.getSeriesEpisodes(url)) {
          if (e.ordinal !== ordinal) addJob(anime, e.ordinal, false, candidate(e.url));
        }
      }

      // 3c. NontonAnimeID, termasuk Detective Conan
      const conanAnime = db.getAnimeList().find((a) => a.id === 'anime-conan-s30');
      if (conanAnime && conan.length > 0) {
        const ordinals = db.getEpisodesByAnimeId(conanAnime.id).map((e) => e.ordinal);
        const first = ordinals.length > 0 ? Math.min(...ordinals) : conan[0].epNum;
        for (const e of conan.filter((c) => c.epNum >= first)) {
          addJob(conanAnime, e.epNum, e.epNum === conan[0].epNum, {
            source: 'NontonAnimeID', url: e.url, title: `Detective Conan Episode ${e.epNum}`,
            load: () => this.loadNontonStreams(e.url),
          });
        }
      }
      for (const item of nonton) {
        if (item.title.toLowerCase().includes('conan')) continue;
        const { anime } = resolveAnime(item.title.trim(), item.thumb || '', item.episodeNumber, 'Berkala');
        addJob(anime, item.episodeNumber, true, {
          source: 'NontonAnimeID', url: item.url, load: () => this.loadNontonStreams(item.url),
        });
      }

      // 4. Episode terbaru dulu, lalu episode lama mulai dari anime baru dan kekurangan terkecil
      const all = [...jobs.values()];
      const latestJobs = all.filter((j) => j.isLatest);
      const missing = new Map<string, number>();
      for (const j of all) missing.set(j.anime.id, (missing.get(j.anime.id) || 0) + 1);
      const backfill = all.filter((j) => !j.isLatest).sort((x, y) =>
        Number(y.isNew) - Number(x.isNew) ||
        missing.get(x.anime.id)! - missing.get(y.anime.id)! ||
        x.anime.id.localeCompare(y.anime.id) ||
        x.ordinal - y.ordinal
      );
      const limit = options.maxBackfill ?? DEFAULT_MAX_BACKFILL;
      report.remainingBackfill = Math.max(0, backfill.length - limit);
      console.log(`[OngoingSyncService] ${latestJobs.length} episode terbaru dan ${backfill.length} episode lama perlu diproses`);
      await mapLimit(latestJobs, CONCURRENCY, (j) => this.processJob(j, report, options));
      await mapLimit(backfill.slice(0, limit), CONCURRENCY, (j) => this.processJob(j, report, options));

      // Anime baru yang belum punya satu pun episode tidak boleh tertinggal di store
      const savedIds = new Set(report.updates.map((u) => u.animeId));
      store.anime = store.anime.filter((a: Anime) => !newAnimeIds.has(a.id) || savedIds.has(a.id));
      const savedNew = [...newAnimeIds].filter((id) => savedIds.has(id));
      report.newAnimeCount = savedNew.length;
      report.newEpisodesCount = report.updates.length;

      await this.replaceSourceCovers(report, options);

      if (!options.dryRun && report.updates.length + report.coversUpdated.length > 0) {
        if (getTursoClient()) {
          const { CharacterService } = await import('./characterService');
          for (const id of savedNew) {
            const anime = db.getAnimeList().find((a) => a.id === id);
            if (anime) await CharacterService.getOrFetchCharacters(anime.id, anime.canonicalTitle).catch(() => {});
          }
        } else {
          fs.writeFileSync(LIVE_DATA_PATH, JSON.stringify({
            anime: store.anime, seasons: store.seasons, episodes: store.episodes, variants: store.variants, lastSyncAt: timestamp,
          }, null, 2), 'utf8');
        }
      }

      report.status = report.failures.length > 0 ? 'partial' : report.updates.length + report.coversUpdated.length > 0 ? 'success' : 'no_updates';
      const verb = options.dryRun ? 'akan ditambahkan' : 'tersimpan';
      report.message = `${report.newEpisodesCount} episode ${verb} (${report.newAnimeCount} anime baru), ${report.coversUpdated.length} cover diganti, ${report.skipped.length} dilewati karena belum ada video, ${report.failures.length} masalah.`;
    } catch (err) {
      report.status = 'error';
      report.failures.push(errorMessage(err));
      report.newEpisodesCount = report.updates.length;
      report.message = `Sinkronisasi gagal: ${errorMessage(err)}`;
    } finally {
      if (options.dryRun || report.status === 'error') Object.assign(store, before);
    }
    console.log(`[OngoingSyncService] ${report.message}`);
    return report;
  }
}
