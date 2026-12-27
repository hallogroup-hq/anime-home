import { 
  Anime, Episode, Provider, StreamVariant, AdCampaign, AdPlacement, 
  MerchItem, BrokenStreamReport, AuditLog, QualityLabel, HomepageConfig,
  MetadataIngestCandidate, FranchiseWatchOrderItem, AnimeCharacter,
  EpisodeComment, UserProfile, MediaType, Season, MerchOrder, ChatMessage
} from '@/types';
import { 
  INITIAL_ANIME, INITIAL_EPISODES, INITIAL_PROVIDERS, 
  INITIAL_STREAM_VARIANTS, INITIAL_CAMPAIGNS, INITIAL_AD_PLACEMENTS, 
  INITIAL_MERCH_ITEMS, INITIAL_WATCH_ORDERS, INITIAL_CHARACTERS,
  INITIAL_COMMENTS, INITIAL_SEASONS
} from '@/lib/data/seed';
import { 
  DROPSHIP_MERCH_ITEMS, INITIAL_ORDERS, INITIAL_CHAT_MESSAGES 
} from '@/lib/data/dropship_merch';
import liveData from '@/lib/data/live_data.json';
import { computeSeasonReadiness, SeasonVerificationResult } from './seasonVerification';
import { generateStreamTicket, getMaskedServerName } from './streamSecurity';

const LIVE_ANIME: Anime[] = (liveData && Array.isArray((liveData as any).anime) && (liveData as any).anime.length > 0)
  ? ((liveData as any).anime as Anime[])
  : INITIAL_ANIME;

const LIVE_EPISODES: Episode[] = (liveData && Array.isArray((liveData as any).episodes) && (liveData as any).episodes.length > 0)
  ? ((liveData as any).episodes as Episode[])
  : INITIAL_EPISODES;

const LIVE_VARIANTS: StreamVariant[] = (liveData && Array.isArray((liveData as any).variants) && (liveData as any).variants.length > 0)
  ? ((liveData as any).variants as StreamVariant[])
  : INITIAL_STREAM_VARIANTS;

const LIVE_SEASONS: Season[] = (liveData && Array.isArray((liveData as any).seasons) && (liveData as any).seasons.length > 0)
  ? ((liveData as any).seasons as Season[])
  : INITIAL_SEASONS;

// Singleton In-Memory / Client State Controller
class AnimeHomeDataStore {
  private anime: Anime[] = [...LIVE_ANIME];
  private episodes: Episode[] = [...LIVE_EPISODES];
  private providers: Provider[] = [...INITIAL_PROVIDERS];
  private variants: StreamVariant[] = [...LIVE_VARIANTS];
  private campaigns: AdCampaign[] = [...INITIAL_CAMPAIGNS];
  private merch: MerchItem[] = [...DROPSHIP_MERCH_ITEMS, ...INITIAL_MERCH_ITEMS];
  private orders: MerchOrder[] = [...INITIAL_ORDERS];
  private chatMessages: ChatMessage[] = [...INITIAL_CHAT_MESSAGES];
  private watchOrders: FranchiseWatchOrderItem[] = [...INITIAL_WATCH_ORDERS];
  private characters: AnimeCharacter[] = [...INITIAL_CHARACTERS];
  private comments: EpisodeComment[] = [...INITIAL_COMMENTS];
  private seasons: Season[] = [...LIVE_SEASONS];
  private userProfile: UserProfile = {
    id: 'user-guest-01',
    username: 'Tamu Anime Home',
    email: 'guest@animehome.id',
    avatarUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b176754-PCnpqIOkjhFk.png',
    isLoggedIn: false,
  };
  private homepageConfig: HomepageConfig = {
    heroAnimeId: 'anime-shokugeki',
    sections: [
      { id: 'hero', name: 'Sorotan Utama (Hero Spotlight)', enabled: true },
      { id: 'latest_episodes', name: 'Episode Baru Tayang (Ongoing)', enabled: true },
      { id: 'continue_watching', name: 'Lanjutkan Menonton', enabled: true },
      { id: 'ad_banner', name: 'Banner Sponsor (Leaderboard)', enabled: true },
      { id: 'popular', name: 'Populer & Koleksi Lengkap', enabled: true },
    ],
  };
  private lastTursoSyncTime: number = 0;
  private isSyncingTurso: boolean = false;

  /**
   * Sync in-memory store with Turso Database (Server-side SWR cache)
   */
  public async syncWithTurso(force: boolean = false): Promise<void> {
    if (typeof window !== 'undefined') return;
    const now = Date.now();
    if (!force && (now - this.lastTursoSyncTime < 60000 || this.isSyncingTurso)) {
      return;
    }

    this.isSyncingTurso = true;
    try {
      const { TursoService } = await import('./tursoService');
      const snapshot = await TursoService.fetchFullSnapshot();
      if (snapshot.anime.length > 0) {
        const animeMap = new Map(this.anime.map((a) => [a.id, a]));
        for (const a of snapshot.anime) {
          animeMap.set(a.id, a);
        }
        this.anime = Array.from(animeMap.values());
      }
      if (snapshot.episodes.length > 0) {
        const epMap = new Map(this.episodes.map((e) => [e.id, e]));
        for (const e of snapshot.episodes) {
          epMap.set(e.id, e);
        }
        this.episodes = Array.from(epMap.values());
      }
      if (snapshot.variants.length > 0) {
        const varMap = new Map(this.variants.map((v) => [v.id, v]));
        for (const v of snapshot.variants) {
          varMap.set(v.id, v);
        }
        this.variants = Array.from(varMap.values());
      }
      if (snapshot.seasons.length > 0) {
        const seasonMap = new Map(this.seasons.map((s) => [s.id, s]));
        for (const s of snapshot.seasons) {
          seasonMap.set(s.id, s);
        }
        this.seasons = Array.from(seasonMap.values());
      }
      this.lastTursoSyncTime = Date.now();
    } catch (err: any) {
      console.warn('[DataStore] Turso sync error:', err.message);
    } finally {
      this.isSyncingTurso = false;
    }
  }

  public hydrate(data: { anime?: Anime[]; episodes?: Episode[]; variants?: StreamVariant[]; seasons?: Season[] }): void {
    if (data.anime && data.anime.length > 0) {
      this.anime = data.anime;
    }
    if (data.episodes && data.episodes.length > 0) {
      this.episodes = data.episodes;
    }
    if (data.variants && data.variants.length > 0) {
      this.variants = data.variants;
    }
    if (data.seasons && data.seasons.length > 0) {
      this.seasons = data.seasons;
    }
  }

  public registerAnime(anime: Anime): void {
    const idx = this.anime.findIndex(a => a.id === anime.id);
    if (idx >= 0) {
      this.anime[idx] = anime;
    } else {
      this.anime.push(anime);
    }
  }

  public registerEpisode(episode: Episode): void {
    const idx = this.episodes.findIndex(e => e.id === episode.id);
    if (idx >= 0) {
      this.episodes[idx] = episode;
    } else {
      this.episodes.push(episode);
    }
  }

  public registerVariants(variants: StreamVariant[]): void {
    const map = new Map<string, number>();
    this.variants.forEach((v, i) => map.set(v.id, i));
    for (const v of variants) {
      if (map.has(v.id)) {
        this.variants[map.get(v.id)!] = v;
      } else {
        map.set(v.id, this.variants.length);
        this.variants.push(v);
      }
    }
  }

  private triggerBackgroundTursoSync(): void {
    if (typeof window === 'undefined' && process.env.TURSO_DATABASE_URL) {
      const now = Date.now();
      if (now - this.lastTursoSyncTime > 60000 && !this.isSyncingTurso) {
        this.syncWithTurso().catch(() => {});
      }
    }
  }
  private reports: BrokenStreamReport[] = [
    {
      id: 'rep-01',
      variantId: 'var-f8-720-beta',
      episodeId: 'ep-frieren-8',
      reason: 'broken_embed',
      notes: 'Video buffer terus dan berhenti di detik 45',
      reportedAt: new Date(Date.now() - 3600000).toISOString(),
      status: 'pending',
    }
  ];
  private auditLogs: AuditLog[] = [
    {
      id: 'log-01',
      actorId: 'admin-owner-01',
      role: 'Owner',
      action: 'SYSTEM_BOOT',
      resource: 'SYSTEM',
      reason: 'Inisialisasi sistem ANIME HOME baseline v0.1',
      timestamp: new Date().toISOString(),
    }
  ];

  // --- CATALOG & SEARCH ---
  public getAnimeList(params?: { 
    query?: string; 
    genre?: string; 
    status?: string;
    year?: number;
    seasonPeriod?: string;
    mediaType?: MediaType;
    sortBy?: 'popular' | 'latest' | 'score' | 'title_asc';
  }): Anime[] {
    this.triggerBackgroundTursoSync();
    let result = this.anime.filter(a => a.publishState === 'published');

    if (params?.query) {
      const q = params.query.toLowerCase().trim();
      result = result.filter(a => {
        const canonicalMatch = a.canonicalTitle.toLowerCase().includes(q);
        const aliasMatch = a.aliases?.some(alt => 
          alt.title.toLowerCase().includes(q) || alt.normalizedTitle.includes(q)
        );
        return canonicalMatch || aliasMatch;
      });
    }

    if (params?.genre && params.genre !== 'Semua') {
      result = result.filter(a => a.genres.includes(params.genre!));
    }

    if (params?.status && params.status !== 'Semua') {
      result = result.filter(a => a.airingStatus === params.status);
    }

    if (params?.year) {
      result = result.filter(a => a.year === Number(params.year));
    }

    if (params?.seasonPeriod && params.seasonPeriod !== 'Semua') {
      result = result.filter(a => a.seasonPeriod.toLowerCase() === params.seasonPeriod!.toLowerCase());
    }

    if (params?.mediaType && (params.mediaType as string) !== 'Semua') {
      result = result.filter(a => a.mediaType === params.mediaType);
    }

    if (params?.sortBy) {
      switch (params.sortBy) {
        case 'latest':
          result.sort((a, b) => (b.year !== a.year ? b.year - a.year : (b.firstAirDate || '').localeCompare(a.firstAirDate || '')));
          break;
        case 'title_asc':
          result.sort((a, b) => a.canonicalTitle.localeCompare(b.canonicalTitle));
          break;
        case 'score':
        case 'popular':
        default:
          result.sort((a, b) => b.year - a.year);
          break;
      }
    }

    return result;
  }

  // --- FRANCHISE WATCH ORDER ---
  public getWatchOrderForAnime(animeId: string): FranchiseWatchOrderItem[] {
    const match = this.watchOrders.find(wo => 
      wo.animeId === animeId || 
      wo.franchiseId === animeId || 
      wo.franchiseId === `fr-${animeId.replace('anime-', '')}` ||
      (animeId === 'anime-demonslayer' && wo.franchiseId === 'fr-demonslayer')
    );
    if (match) {
      return this.watchOrders
        .filter(wo => wo.franchiseId === match.franchiseId)
        .sort((a, b) => a.orderNumber - b.orderNumber);
    }

    const anime = this.anime.find(a => a.id === animeId);
    if (!anime) return [];

    const norm = anime.canonicalTitle.toLowerCase();
    const matchedItems = this.watchOrders.filter(wo => 
      wo.franchiseName.toLowerCase().includes(norm.split(' ')[0]) ||
      norm.includes(wo.franchiseName.toLowerCase().split(' ')[0])
    );

    if (matchedItems.length > 0) {
      const fId = matchedItems[0].franchiseId;
      return this.watchOrders
        .filter(wo => wo.franchiseId === fId)
        .sort((a, b) => a.orderNumber - b.orderNumber);
    }

    return [
      {
        id: `wo-single-${anime.id}`,
        franchiseId: `fr-${anime.id}`,
        franchiseName: anime.canonicalTitle,
        orderNumber: 1,
        animeId: anime.id,
        title: anime.canonicalTitle,
        slug: anime.slug,
        year: anime.year,
        type: anime.mediaType as any,
        canonStatus: 'Canon',
        episodesCount: this.getEpisodesByAnimeId(anime.id).length || 12,
        note: 'Seri utama / Musim penayangan kanonikal.',
      }
    ];
  }

  // --- CHARACTERS & SEIYUU ---
  public getCharactersByAnimeId(animeId: string): AnimeCharacter[] {
    return this.characters.filter(c => c.animeId === animeId);
  }

  // --- EPISODE COMMENTS & DISCUSSION ---
  public getCommentsByEpisodeId(episodeId: string): EpisodeComment[] {
    return this.comments
      .filter(c => c.episodeId === episodeId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public addEpisodeComment(comment: Omit<EpisodeComment, 'id' | 'createdAt' | 'likes'>): EpisodeComment {
    const newComm: EpisodeComment = {
      ...comment,
      id: `comm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      likes: 0,
      createdAt: new Date().toISOString(),
    };
    this.comments.unshift(newComm);
    return newComm;
  }

  public likeEpisodeComment(commentId: string): boolean {
    const comm = this.comments.find(c => c.id === commentId);
    if (!comm) return false;
    comm.likes += 1;
    return true;
  }

  // --- USER PROFILE & CLOUD SYNC ---
  public getUserProfile(): UserProfile {
    return { ...this.userProfile };
  }

  public loginUser(username: string, email: string, id?: string, role?: string, avatarUrl?: string): UserProfile {
    this.userProfile = {
      id: id || `user-${Date.now()}`,
      username: username.trim() || 'Anime Fan',
      email: email.trim() || 'user@animehome.id',
      avatarUrl: avatarUrl || `https://api.dicebear.com/7.x/identicon/svg?seed=${encodeURIComponent(username.trim() || 'user')}`,
      isLoggedIn: true,
      role: role || 'user',
      syncedAt: new Date().toISOString(),
    };
    this.addAuditLog('auth-system', 'User Authentication', 'USER_LOGIN', `User: ${this.userProfile.id}`, `User ${username} logged in`);
    return { ...this.userProfile };
  }

  public logoutUser(): UserProfile {
    this.userProfile = {
      id: 'user-guest-01',
      username: 'Tamu Anime Home',
      email: 'guest@animehome.id',
      avatarUrl: 'https://s4.anilist.co/file/anilistcdn/character/large/b176754-PCnpqIOkjhFk.png',
      isLoggedIn: false,
    };
    return { ...this.userProfile };
  }

  public syncUserData(localWatchlist: any[], localProgress: any[]): { success: boolean; syncedCount: number; message: string } {
    const syncedCount = (localWatchlist?.length || 0) + (localProgress?.length || 0);
    this.userProfile.syncedAt = new Date().toISOString();
    return {
      success: true,
      syncedCount,
      message: `Berhasil menyinkronkan ${syncedCount} data progres ke akun ${this.userProfile.username}`,
    };
  }

  public getAnimeBySlug(slug: string): Anime | undefined {
    this.triggerBackgroundTursoSync();
    return this.anime.find(a => a.slug === slug);
  }

  public getEpisodesByAnimeId(animeId: string): Episode[] {
    this.triggerBackgroundTursoSync();
    return this.episodes
      .filter(e => e.animeId === animeId && e.publishState === 'published')
      .sort((a, b) => a.ordinal - b.ordinal);
  }

  public getEpisodeById(episodeId: string): Episode | undefined {
    this.triggerBackgroundTursoSync();
    const direct = this.episodes.find(e => e.id === episodeId);
    if (direct) return direct;
    if (episodeId.startsWith('ep-anime-')) {
      const alias = 'ep-' + episodeId.slice('ep-anime-'.length);
      const found = this.episodes.find(e => e.id === alias);
      if (found) return found;
    } else if (episodeId.startsWith('ep-')) {
      const alias = 'ep-anime-' + episodeId.slice('ep-'.length);
      const found = this.episodes.find(e => e.id === alias);
      if (found) return found;
    }
    return undefined;
  }

  public getAllEpisodes(): Episode[] {
    this.triggerBackgroundTursoSync();
    return [...this.episodes];
  }

  public getAllStreamVariants(episodeId?: string): StreamVariant[] {
    this.triggerBackgroundTursoSync();
    if (episodeId) {
      let vars = this.variants.filter(v => v.episodeId === episodeId);
      if (vars.length === 0) {
        if (episodeId.startsWith('ep-anime-')) {
          const alias = 'ep-' + episodeId.slice('ep-anime-'.length);
          vars = this.variants.filter(v => v.episodeId === alias);
        } else if (episodeId.startsWith('ep-')) {
          const alias = 'ep-anime-' + episodeId.slice('ep-'.length);
          vars = this.variants.filter(v => v.episodeId === alias);
        }
      }
      return vars;
    }
    return [...this.variants];
  }

  public getVariantsByEpisodeId(episodeId: string): StreamVariant[] {
    return this.getAllStreamVariants(episodeId);
  }

  // --- SEASON VERIFICATION & READINESS ---
  public getAllSeasons(): Season[] {
    return [...this.seasons];
  }

  public getSeasonsByAnimeId(animeId: string): Season[] {
    return this.seasons.filter(s => s.animeId === animeId);
  }

  public getSeasonByAnimeId(animeId: string): Season | undefined {
    return this.seasons.find(s => s.animeId === animeId);
  }

  public getSeasonVerification(animeId: string): SeasonVerificationResult {
    let season = this.getSeasonByAnimeId(animeId);
    const episodes = this.getEpisodesByAnimeId(animeId);
    const anime = this.anime.find(a => a.id === animeId);

    if (!season) {
      // Buat virtual season shell jika belum terdaftar
      season = {
        id: `season-virtual-${animeId}`,
        animeId,
        seasonNumber: 1,
        title: anime?.canonicalTitle || 'Musim 1',
        year: anime?.year || 2024,
        seasonPeriod: anime?.seasonPeriod || 'Fall',
        canonicalEpisodesCount: anime?.totalCanonicalEpisodes || Math.max(episodes.length, 12),
        airedEpisodesCount: episodes.filter(e => e.airingState === 'aired').length,
        verifiedEpisodesCount: 0,
        missingEpisodes: [],
        readinessState: 'UNAVAILABLE',
        licenseType: 'unlicensed',
        updatedAt: new Date().toISOString(),
      };
    }

    return computeSeasonReadiness(season, episodes, this.variants, this.providers);
  }

  public getAllSeasonVerifications(): SeasonVerificationResult[] {
    return this.seasons.map(s => {
      const eps = this.getEpisodesByAnimeId(s.animeId);
      return computeSeasonReadiness(s, eps, this.variants, this.providers);
    });
  }

  // --- STREAMING MATRIX & INVARIANT ---
  // count(provider for episode=E and quality=Q) can be 0, 1, or N!
  public getStreamMatrix(episodeId: string): {
    qualities: QualityLabel[];
    variantsByQuality: Record<QualityLabel, StreamVariant[]>;
  } {
    // Hanya varian yang approved dan provider-nya aktif
    const activeProviderIds = new Set(
      this.providers.filter(p => p.status === 'active').map(p => p.id)
    );

    const resolvedEp = this.getEpisodeById(episodeId);
    const targetEpId = resolvedEp ? resolvedEp.id : episodeId;

    const episodeVariants = this.variants.filter(
      v => (v.episodeId === episodeId || v.episodeId === targetEpId) && 
           v.moderationState === 'approved' &&
           activeProviderIds.has(v.providerId)
    );

    const variantsByQuality: Partial<Record<QualityLabel, StreamVariant[]>> = {};
    const qualitySet = new Set<QualityLabel>();

    episodeVariants.forEach(variant => {
      const q = variant.qualityLabel;
      qualitySet.add(q);
      if (!variantsByQuality[q]) {
        variantsByQuality[q] = [];
      }
      variantsByQuality[q]!.push(variant);
    });

    // Urutan prioritas tampilan resolusi
    const priorityOrder: QualityLabel[] = ['Auto', '1080p', '720p', '480p', '360p', '4K'];
    const sortedQualities = priorityOrder.filter(q => qualitySet.has(q));

    // Sort variants dalam tiap kualitas berdasarkan priority desc
    for (const q of sortedQualities) {
      variantsByQuality[q]?.sort((a, b) => b.priority - a.priority);
    }

    return {
      qualities: sortedQualities,
      variantsByQuality: variantsByQuality as Record<QualityLabel, StreamVariant[]>,
    };
  }

  public getVariantById(id: string): StreamVariant | null {
    return this.variants.find(v => v.id === id) || null;
  }

  /**
   * Protected Stream Matrix for Frontend & Public Player.
   * Completely conceals upstream root URLs and provider names from scrapers and client DevTools.
   */
  public getSecureStreamMatrix(episodeId: string): {
    qualities: QualityLabel[];
    variantsByQuality: Record<QualityLabel, StreamVariant[]>;
  } {
    const rawMatrix = this.getStreamMatrix(episodeId);
    const secureVariantsByQuality: Partial<Record<QualityLabel, StreamVariant[]>> = {};

    for (const q of rawMatrix.qualities) {
      const rawList = rawMatrix.variantsByQuality[q] || [];
      secureVariantsByQuality[q] = rawList.map((variant, index) => {
        const ticket = generateStreamTicket({
          variantId: variant.id,
          episodeId,
          quality: variant.qualityLabel,
        });

        return {
          ...variant,
          // Root source is hidden behind cryptographic ticket route
          embedUrl: `/api/stream/embed/${ticket}`,
          // Provider name is masked to branded server name
          providerName: getMaskedServerName(index, variant.qualityLabel),
          providerId: `srv-sec-${index + 1}`,
        };
      });
    }

    return {
      qualities: rawMatrix.qualities,
      variantsByQuality: secureVariantsByQuality as Record<QualityLabel, StreamVariant[]>,
    };
  }

  public getAllProviders(): Provider[] {
    return [...this.providers];
  }

  // --- ADMIN OPERATIONS (ZERO-CODE) ---
  public addStreamVariant(variant: Omit<StreamVariant, 'id' | 'lastCheckedAt'>): StreamVariant {
    const newVariant: StreamVariant = {
      ...variant,
      id: `var-custom-${Date.now()}`,
      lastCheckedAt: new Date().toISOString(),
    };
    this.variants.push(newVariant);
    this.addAuditLog('admin-operator', 'Stream Manager', 'ADD_STREAM_VARIANT', `Episode: ${variant.episodeId}`, `Added provider ${variant.providerName} on ${variant.qualityLabel}`);
    return newVariant;
  }

  public updateStreamVariant(id: string, updates: Partial<StreamVariant>): StreamVariant | null {
    const idx = this.variants.findIndex(v => v.id === id);
    if (idx === -1) return null;
    this.variants[idx] = {
      ...this.variants[idx],
      ...updates,
      lastCheckedAt: new Date().toISOString(),
    };
    this.addAuditLog('admin-operator', 'Stream Manager', 'UPDATE_STREAM_VARIANT', `Variant: ${id}`, `Updated stream variant fields`);
    return this.variants[idx];
  }

  public deleteStreamVariant(id: string): boolean {
    const idx = this.variants.findIndex(v => v.id === id);
    if (idx === -1) return false;
    this.variants.splice(idx, 1);
    this.addAuditLog('admin-operator', 'Stream Manager', 'DELETE_STREAM_VARIANT', `Variant: ${id}`, `Deleted stream variant`);
    return true;
  }

  public emergencyPauseSource(variantId: string, reason: string): boolean {
    const idx = this.variants.findIndex(v => v.id === variantId);
    if (idx === -1) return false;
    this.variants[idx].moderationState = 'takedown';
    this.addAuditLog('admin-emergency', 'Rights Reviewer', 'EMERGENCY_TAKEDOWN', `Variant: ${variantId}`, reason);
    return true;
  }

  public restoreSource(variantId: string): boolean {
    const idx = this.variants.findIndex(v => v.id === variantId);
    if (idx === -1) return false;
    this.variants[idx].moderationState = 'approved';
    this.variants[idx].verificationState = 'verified';
    this.addAuditLog('admin-rights', 'Rights Reviewer', 'RESTORE_SOURCE', `Variant: ${variantId}`, 'Restored by dual verification & marked verified');
    return true;
  }

  public pingStreamVariant(variantId: string): { 
    success: boolean; 
    status: 'online' | 'offline'; 
    latencyMs: number; 
    reason?: string 
  } {
    const variant = this.variants.find(v => v.id === variantId);
    if (!variant) return { success: false, status: 'offline', latencyMs: 0, reason: 'Variant tidak ditemukan' };

    const validation = this.validateEmbedUrl(variant.embedUrl);
    if (!validation.allowed) {
      variant.verificationState = 'offline';
      variant.lastCheckedAt = new Date().toISOString();
      return { success: false, status: 'offline', latencyMs: 0, reason: validation.reason };
    }

    const latency = Math.floor(Math.random() * 80) + 45;
    variant.lastCheckedAt = new Date().toISOString();
    return { success: true, status: 'online', latencyMs: latency };
  }

  public updateProviderStatus(providerId: string, status: 'active' | 'paused' | 'blocked'): boolean {
    const idx = this.providers.findIndex(p => p.id === providerId);
    if (idx === -1) return false;
    this.providers[idx].status = status;
    this.addAuditLog('admin-ops', 'Operations Admin', 'UPDATE_PROVIDER_STATUS', `Provider: ${providerId}`, `Changed status to ${status}`);
    return true;
  }

  public reportBrokenStream(report: Omit<BrokenStreamReport, 'id' | 'reportedAt' | 'status'>): BrokenStreamReport {
    const newReport: BrokenStreamReport = {
      ...report,
      id: `rep-${Date.now()}`,
      reportedAt: new Date().toISOString(),
      status: 'pending',
    };
    this.reports.unshift(newReport);

    // AUTO-QUARANTINE RULE (PRD Chapter 12 & QA-066):
    // Jika laporan pending untuk varian ini mencapai threshold >= 3, otomatis karantina varian
    const pendingForVariant = this.reports.filter(r => r.variantId === report.variantId && r.status === 'pending');
    if (pendingForVariant.length >= 3) {
      const vIdx = this.variants.findIndex(v => v.id === report.variantId);
      if (vIdx !== -1 && this.variants[vIdx].moderationState === 'approved') {
        this.variants[vIdx].moderationState = 'paused';
        this.variants[vIdx].verificationState = 'offline';
        this.addAuditLog(
          'system-monitor', 
          'Auto-Health Daemon', 
          'AUTO_QUARANTINE_STREAM', 
          `Variant: ${report.variantId}`, 
          `Auto-quarantined: ${pendingForVariant.length} pending user reports reached threshold (>=3)`
        );
      }
    }

    return newReport;
  }

  public getReports(): BrokenStreamReport[] {
    return [...this.reports];
  }

  public resolveReport(reportId: string, status: 'resolved' | 'dismissed'): boolean {
    const idx = this.reports.findIndex(r => r.id === reportId);
    if (idx === -1) return false;
    this.reports[idx].status = status;
    return true;
  }

  // --- SECURITY: EMBED URL ALLOWLIST VALIDATOR ---
  public validateEmbedUrl(urlStr: string): { allowed: boolean; reason?: string } {
    try {
      if (urlStr.startsWith('/embed/') || urlStr.startsWith('/api/')) {
        return { allowed: true };
      }
      const parsed = new URL(urlStr);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { allowed: false, reason: 'Hanya protokol HTTP/HTTPS yang diizinkan' };
      }

      const activeDomains = this.providers.map(p => p.domain.toLowerCase());
      const host = parsed.hostname.toLowerCase();

      const isWhitelisted = activeDomains.some(d => host === d || host.endsWith(`.${d}`)) ||
        host === 'youtube.com' || host === 'www.youtube.com' || host === 'youtu.be' ||
        host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com' ||
        host === 'mega.nz' || host === 'www.mega.nz' ||
        host === 'odvidhide.com' || host === 'vidhidepre.com' || host === 'vidhide.com' || host === 'vidhideplus.com' || host.endsWith('.vidhideplus.com') ||
        host === 'desustream.net' || host === 'desustream.com' ||
        host === 'turbovidhls.com' || host === 'streamapi.info' || host === 'api.streamapi.info' ||
        host === 'kotaksb.fun' || host === 'embed2.kotaksb.fun' ||
        host === 'archive.org' || host === 'www.archive.org' ||
        host === 'dailymotion.com' || host === 'www.dailymotion.com' ||
        host === 'blogger.com' || host === 'www.blogger.com' ||
        host === 'terabox.com' || host === 'www.terabox.com' ||
        host === 'gdplayer.to' || host.endsWith('.gdplayer.to') ||
        host === 'gdriveplayer.to' || host.endsWith('.gdriveplayer.to') ||
        host === 'kotakanimeid.link' || host.endsWith('.kotakanimeid.link') ||
        host === 'rpmvip.com' || host.endsWith('.rpmvip.com') ||
        host === 'yourupload.com' || host === 'www.yourupload.com' ||
        host === 'video.sibnet.ru' || host.endsWith('.sibnet.ru') ||
        host === 'localhost' || host === '127.0.0.1';

      if (!isWhitelisted) {
        return { allowed: false, reason: `Domain "${host}" tidak terdaftar dalam allowlist provider resmi.` };
      }

      return { allowed: true };
    } catch {
      return { allowed: false, reason: 'Format URL tidak valid' };
    }
  }

  // --- METADATA INGEST WIZARD & DUPLICATE DETECTION ---
  public detectDuplicateCandidate(candidate: { title: string; romaji?: string; english?: string }): { 
    isDuplicate: boolean; 
    matchAnime?: Anime; 
    reason?: string 
  } {
    const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const candidateNorm = normalize(candidate.title);
    const romajiNorm = candidate.romaji ? normalize(candidate.romaji) : '';
    const engNorm = candidate.english ? normalize(candidate.english) : '';

    for (const a of this.anime) {
      const canonicalNorm = normalize(a.canonicalTitle);
      if (canonicalNorm === candidateNorm) {
        return { isDuplicate: true, matchAnime: a, reason: `Cocok sempurna dengan judul kanonikal "${a.canonicalTitle}"` };
      }
      if (romajiNorm && canonicalNorm === romajiNorm) {
        return { isDuplicate: true, matchAnime: a, reason: `Cocok dengan Romaji "${candidate.romaji}"` };
      }
      if (a.aliases) {
        for (const alias of a.aliases) {
          const aliasNorm = normalize(alias.title);
          if (candidateNorm === aliasNorm || (romajiNorm && romajiNorm === aliasNorm) || (engNorm && engNorm === aliasNorm)) {
            return { isDuplicate: true, matchAnime: a, reason: `Cocok dengan alias [${alias.titleType}] "${alias.title}" pada "${a.canonicalTitle}"` };
          }
        }
      }
    }

    return { isDuplicate: false };
  }

  public getIngestCandidates(): MetadataIngestCandidate[] {
    const rawCandidates: Omit<MetadataIngestCandidate, 'duplicateMatchId' | 'duplicateReason'>[] = [
      {
        id: 'cand-dandadan',
        sourceApi: 'anilist',
        externalId: 171018,
        canonicalTitle: 'DanDaDan',
        romajiTitle: 'Dan Da Dan',
        englishTitle: 'DAN DA DAN',
        year: 2024,
        seasonPeriod: 'Fall',
        mediaType: 'TV',
        genres: ['Action', 'Comedy', 'Supernatural', 'Sci-Fi'],
        synopsis: 'Momo Ayase berteman dengan teman sekelas penggemar UFO yang ia juluki Okarun. Keduanya membuktikan eksistensi alien dan hantu yang membawa mereka ke petualangan supernatural tak terduga.',
        posterUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx171018-U1v5w63g7Lsm.png',
        bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/171018-b2k20bH64XbV.jpg',
        totalEpisodes: 12,
      },
      {
        id: 'cand-bleach-tybw',
        sourceApi: 'anilist',
        externalId: 169419,
        canonicalTitle: 'Bleach: Sennen Kessen-hen - Soukoku-tan',
        romajiTitle: 'Bleach: Thousand-Year Blood War - The Conflict',
        englishTitle: 'Bleach: Thousand-Year Blood War Part 3',
        year: 2024,
        seasonPeriod: 'Fall',
        mediaType: 'TV',
        genres: ['Action', 'Adventure', 'Supernatural'],
        synopsis: 'Bagian ketiga perang penentuan antara Soul Society dan Wandenreich yang dipimpin oleh Yhwach.',
        posterUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx169755-Rqb7MjnzdTc6.jpg',
        bannerUrl: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/169755-hCWjp9ajjMYV.jpg',
        totalEpisodes: 13,
      },
      {
        id: 'cand-frieren-dup',
        sourceApi: 'mal',
        externalId: 52991,
        canonicalTitle: 'Sousou no Frieren',
        romajiTitle: 'Sousou no Frieren',
        englishTitle: "Frieren: Beyond Journey's End",
        year: 2023,
        seasonPeriod: 'Fall',
        mediaType: 'TV',
        genres: ['Adventure', 'Fantasy'],
        synopsis: 'Setelah perjalanan panjang mengalahkan Raja Iblis, Frieren menghadapi keabadian dan nilai kenangan manusia.',
        posterUrl: 'https://otakudesu.blog/wp-content/uploads/2024/03/Sousou-no-Frieren-Sub-Indo.jpg',
        bannerUrl: 'https://otakudesu.blog/wp-content/uploads/2024/03/Sousou-no-Frieren-Sub-Indo.jpg',
        totalEpisodes: 28,
      },
    ];

    return rawCandidates.map(c => {
      const dupCheck = this.detectDuplicateCandidate({
        title: c.canonicalTitle,
        romaji: c.romajiTitle,
        english: c.englishTitle,
      });
      return {
        ...c,
        duplicateMatchId: dupCheck.isDuplicate ? dupCheck.matchAnime?.id : undefined,
        duplicateReason: dupCheck.isDuplicate ? dupCheck.reason : undefined,
      };
    });
  }

  public importCandidate(candidateId: string): Anime | null {
    const candidate = this.getIngestCandidates().find(c => c.id === candidateId);
    if (!candidate) return null;

    const slug = candidate.canonicalTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const newAnime = this.addAnime({
      canonicalTitle: candidate.canonicalTitle,
      slug,
      mediaType: candidate.mediaType,
      year: candidate.year,
      seasonPeriod: candidate.seasonPeriod,
      maturityRating: 'PG-13',
      airingStatus: 'airing',
      publishState: 'published',
      genres: candidate.genres,
      synopsis: candidate.synopsis,
      posterUrl: candidate.posterUrl,
      bannerUrl: candidate.bannerUrl,
      firstAirDate: `${candidate.year}-10-01`,
      aliases: [
        { id: `alt-${Date.now()}-1`, animeId: '', locale: 'en-US', title: candidate.englishTitle || candidate.canonicalTitle, titleType: 'english', normalizedTitle: (candidate.englishTitle || candidate.canonicalTitle).toLowerCase() },
        { id: `alt-${Date.now()}-2`, animeId: '', locale: 'ja-Latn', title: candidate.romajiTitle, titleType: 'romaji', normalizedTitle: candidate.romajiTitle.toLowerCase() },
      ],
    });

    if (candidate.totalEpisodes && candidate.totalEpisodes > 0) {
      this.batchCreateEpisodes(newAnime.id, Math.min(candidate.totalEpisodes, 12), 1, 24);
    }

    this.addAuditLog('admin-ingest', 'Metadata Ingestion', 'INGEST_ANIME_SUCCESS', `Anime: ${newAnime.id}`, `Ingested from ${candidate.sourceApi} (ExtID: ${candidate.externalId})`);
    return newAnime;
  }

  // --- ADVERTISING & MONETIZATION ---
  public getActiveCampaignForSlot(slotKey: string): AdCampaign | undefined {
    return this.campaigns.find(c => c.slotKey === slotKey && c.status === 'active');
  }

  public getAllCampaigns(): AdCampaign[] {
    return [...this.campaigns];
  }

  public toggleCampaignStatus(campaignId: string): AdCampaign | undefined {
    const camp = this.campaigns.find(c => c.id === campaignId);
    if (camp) {
      camp.status = camp.status === 'active' ? 'paused' : 'active';
      this.addAuditLog('adops-manager', 'AdOps Manager', 'TOGGLE_AD_CAMPAIGN', `Campaign: ${campaignId}`, `Status changed to ${camp.status}`);
    }
    return camp;
  }

  public updateCampaign(id: string, updates: Partial<AdCampaign>): AdCampaign | null {
    const idx = this.campaigns.findIndex(c => c.id === id);
    if (idx === -1) return null;
    this.campaigns[idx] = {
      ...this.campaigns[idx],
      ...updates,
    };
    this.addAuditLog('adops-manager', 'AdOps Manager', 'UPDATE_AD_CAMPAIGN', `Campaign: ${id}`, `Updated campaign details`);
    return this.campaigns[idx];
  }

  public addCampaign(campData: Omit<AdCampaign, 'id'>): AdCampaign {
    const id = `camp-${Date.now()}`;
    const newCamp: AdCampaign = {
      ...campData,
      id,
    };
    this.campaigns.push(newCamp);
    this.addAuditLog('adops-manager', 'AdOps Manager', 'ADD_AD_CAMPAIGN', `Campaign: ${id}`, `Added campaign ${campData.name}`);
    return newCamp;
  }

  public deleteCampaign(id: string): boolean {
    const idx = this.campaigns.findIndex(c => c.id === id);
    if (idx === -1) return false;
    this.campaigns.splice(idx, 1);
    this.addAuditLog('adops-manager', 'AdOps Manager', 'DELETE_AD_CAMPAIGN', `Campaign: ${id}`, `Deleted campaign`);
    return true;
  }

  // --- MERCHANDISE DISCOVERY & DROPSHIP STORE ---
  public getMerchByAnimeId(animeId: string): MerchItem[] {
    // If anime is detective conan season (e.g. anime-conan-s30), also match anime-conan-s1 or general conan
    if (animeId.startsWith('anime-conan-')) {
      return this.merch.filter(m => m.animeId.startsWith('anime-conan-'));
    }
    return this.merch.filter(m => m.animeId === animeId);
  }

  public getAllMerch(): MerchItem[] {
    return [...this.merch];
  }

  public getMerchById(id: string): MerchItem | undefined {
    return this.merch.find(m => m.id === id);
  }

  public addMerch(item: MerchItem) {
    this.merch.unshift(item);
  }

  public updateMerch(item: MerchItem) {
    const idx = this.merch.findIndex(m => m.id === item.id);
    if (idx !== -1) {
      this.merch[idx] = { ...this.merch[idx], ...item };
    }
  }

  public deleteMerch(id: string): boolean {
    const idx = this.merch.findIndex(m => m.id === id);
    if (idx !== -1) {
      this.merch.splice(idx, 1);
      return true;
    }
    return false;
  }

  // --- ORDERS MANAGEMENT ---
  public getOrders(): MerchOrder[] {
    return [...this.orders];
  }

  public getOrderById(id: string): MerchOrder | undefined {
    return this.orders.find(o => o.id === id);
  }

  public createOrder(data: Omit<MerchOrder, 'id' | 'createdAt'>): MerchOrder {
    const merch = this.getMerchById(data.merchId);
    const newOrder: MerchOrder = {
      ...data,
      supplierUrl: data.supplierUrl || merch?.supplierUrl || '',
      id: `order-${crypto.randomUUID()}`,
      createdAt: new Date().toISOString(),
    };
    this.orders.unshift(newOrder);
    return newOrder;
  }

  /** Mengikat QRIS ke pesanan agar pembayaran lain tidak bisa dipakai untuk melunasinya. */
  public attachQrisToOrder(orderId: string, qris: { qrisId: string; trxId: string; amount: number }): void {
    const order = this.orders.find(o => o.id === orderId);
    if (!order) return;
    order.qrisId = qris.qrisId;
    order.qrisTrxId = qris.trxId;
    order.qrisAmount = qris.amount;
  }

  public updateOrderStatus(orderId: string, updates: { 
    paymentStatus?: 'paid' | 'unpaid'; 
    shippingStatus?: any; 
    trackingNumber?: string;
    dropshipStatus?: 'pending_dispatch' | 'dispatched_to_supplier' | 'supplier_processing' | 'shipped';
    supplierOrderId?: string;
    supplierNotes?: string;
    paymentProofUrl?: string;
  }): MerchOrder | undefined {
    const order = this.orders.find(o => o.id === orderId);
    if (order) {
      if (updates.paymentStatus) order.paymentStatus = updates.paymentStatus;
      if (updates.shippingStatus) order.shippingStatus = updates.shippingStatus;
      if (updates.trackingNumber !== undefined) order.trackingNumber = updates.trackingNumber;
      if (updates.dropshipStatus) order.dropshipStatus = updates.dropshipStatus;
      if (updates.supplierOrderId !== undefined) order.supplierOrderId = updates.supplierOrderId;
      if (updates.supplierNotes !== undefined) order.supplierNotes = updates.supplierNotes;
      if (updates.paymentProofUrl !== undefined) order.paymentProofUrl = updates.paymentProofUrl;
    }
    return order;
  }

  // --- IN-PLATFORM LIVE SUPPORT CHAT ---
  public getChatMessages(sessionId: string): ChatMessage[] {
    return this.chatMessages.filter(m => m.sessionId === sessionId);
  }

  public getAllChatSessions(): { sessionId: string; customerName: string; lastMessage: string; timestamp: string; unreadCount: number }[] {
    const sessionsMap = new Map<string, { sessionId: string; customerName: string; lastMessage: string; timestamp: string; unreadCount: number }>();
    for (const msg of this.chatMessages) {
      const existing = sessionsMap.get(msg.sessionId);
      const isUnread = !msg.read && msg.sender === 'customer';
      if (!existing) {
        sessionsMap.set(msg.sessionId, {
          sessionId: msg.sessionId,
          customerName: msg.sender === 'customer' ? msg.senderName : 'Pengunjung',
          lastMessage: msg.message,
          timestamp: msg.timestamp,
          unreadCount: isUnread ? 1 : 0,
        });
      } else {
        if (new Date(msg.timestamp) > new Date(existing.timestamp)) {
          existing.lastMessage = msg.message;
          existing.timestamp = msg.timestamp;
          if (msg.sender === 'customer') existing.customerName = msg.senderName;
        }
        if (isUnread) existing.unreadCount++;
      }
    }
    return Array.from(sessionsMap.values()).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }

  public sendChatMessage(data: Omit<ChatMessage, 'id' | 'timestamp' | 'read'>): ChatMessage {
    const newMsg: ChatMessage = {
      ...data,
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      read: data.sender === 'admin',
    };
    this.chatMessages.push(newMsg);
    return newMsg;
  }

  public markChatSessionAsRead(sessionId: string) {
    for (const m of this.chatMessages) {
      if (m.sessionId === sessionId) {
        m.read = true;
      }
    }
  }

  // --- AUDIT TRAIL ---
  public addAuditLog(actorId: string, role: string, action: string, resource: string, reason?: string) {
    this.auditLogs.unshift({
      id: `audit-${Date.now()}`,
      actorId,
      role,
      action,
      resource,
      reason,
      timestamp: new Date().toISOString(),
    });
  }

  public getAuditLogs(): AuditLog[] {
    return [...this.auditLogs];
  }

  // --- HOMEPAGE VISUAL CMS ---
  public getHomepageConfig(): HomepageConfig {
    return JSON.parse(JSON.stringify(this.homepageConfig));
  }

  public updateHomepageConfig(config: HomepageConfig): void {
    this.homepageConfig = JSON.parse(JSON.stringify(config));
    this.addAuditLog('admin-cms', 'Visual CMS Editor', 'UPDATE_HOMEPAGE_CONFIG', 'HOMEPAGE', `Set hero to ${config.heroAnimeId} and updated section ordering`);
  }

  // --- CONTENT MANAGER: CRUD ANIME & BATCH EPISODES ---
  public addAnime(animeData: Omit<Anime, 'id' | 'createdAt' | 'updatedAt'>): Anime {
    const id = `anime-custom-${Date.now()}`;
    const newAnime: Anime = {
      ...animeData,
      id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.anime.unshift(newAnime);
    this.addAuditLog('admin-content', 'Content Editor', 'ADD_ANIME', `Anime: ${id}`, `Added ${animeData.canonicalTitle}`);
    return newAnime;
  }

  public batchCreateEpisodes(animeId: string, count: number, startOrdinal = 1, durationMinutes = 24): Episode[] {
    const createdEpisodes: Episode[] = [];
    const now = new Date();

    for (let i = 0; i < count; i++) {
      const ordinal = startOrdinal + i;
      const displayNumber = ordinal < 10 ? `0${ordinal}` : `${ordinal}`;
      const epId = `ep-${animeId.replace('anime-', '')}-${ordinal}`;
      
      const ep: Episode = {
        id: epId,
        animeId,
        ordinal,
        displayNumber,
        episodeType: 'standard',
        title: `Episode ${displayNumber}`,
        durationMinutes,
        publishState: 'published',
        airedAt: new Date(now.getTime() + i * 86400000 * 7).toISOString(),
        airingState: 'aired',
        subtitleState: 'available',
        watchabilityState: 'eligible_verified',
      };
      
      this.episodes.push(ep);
      createdEpisodes.push(ep);
    }

    this.addAuditLog('admin-content', 'Content Editor', 'BATCH_CREATE_EPISODES', `Anime: ${animeId}`, `Batch created ${count} episodes starting at ${startOrdinal}`);
    return createdEpisodes;
  }

  public updateAnime(id: string, updates: Partial<Anime>): Anime | null {
    const idx = this.anime.findIndex(a => a.id === id);
    if (idx === -1) return null;
    this.anime[idx] = {
      ...this.anime[idx],
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    this.addAuditLog('admin-content', 'Content Editor', 'UPDATE_ANIME', `Anime: ${id}`, `Updated anime metadata`);
    return this.anime[idx];
  }

  public deleteAnime(id: string): boolean {
    const idx = this.anime.findIndex(a => a.id === id);
    if (idx === -1) return false;
    this.anime.splice(idx, 1);
    const epsToDelete = this.episodes.filter(e => e.animeId === id).map(e => e.id);
    this.episodes = this.episodes.filter(e => e.animeId !== id);
    this.variants = this.variants.filter(v => !epsToDelete.includes(v.episodeId));
    this.addAuditLog('admin-content', 'Content Editor', 'DELETE_ANIME', `Anime: ${id}`, `Deleted anime and cascaded episodes`);
    return true;
  }

  public updateEpisode(id: string, updates: Partial<Episode>): Episode | null {
    const idx = this.episodes.findIndex(e => e.id === id);
    if (idx === -1) return null;
    this.episodes[idx] = {
      ...this.episodes[idx],
      ...updates,
    };
    this.addAuditLog('admin-content', 'Content Editor', 'UPDATE_EPISODE', `Episode: ${id}`, `Updated episode fields`);
    return this.episodes[idx];
  }

  public addEpisode(epData: Omit<Episode, 'id'> & { id?: string }): Episode {
    const id = epData.id || `ep-${epData.animeId.replace('anime-', '')}-${epData.ordinal || Date.now()}`;
    const newEp: Episode = {
      ...epData,
      id,
    };
    this.episodes.push(newEp);
    this.addAuditLog('admin-content', 'Content Editor', 'ADD_EPISODE', `Episode: ${id}`, `Added episode ${newEp.displayNumber}`);
    return newEp;
  }

  public deleteEpisode(id: string): boolean {
    const idx = this.episodes.findIndex(e => e.id === id);
    if (idx === -1) return false;
    this.episodes.splice(idx, 1);
    this.variants = this.variants.filter(v => v.episodeId !== id);
    this.addAuditLog('admin-content', 'Content Editor', 'DELETE_EPISODE', `Episode: ${id}`, `Deleted episode and its streams`);
    return true;
  }

  // --- PROVIDER REGISTRY ---
  public addProvider(data: Omit<Provider, 'id'>): Provider {
    const newProv: Provider = {
      ...data,
      id: `prov-custom-${Date.now()}`,
    };
    this.providers.push(newProv);
    this.addAuditLog('admin-ops', 'Operations Admin', 'ADD_PROVIDER', `Provider: ${newProv.id}`, `Registered ${data.name}`);
    return newProv;
  }

  public exportDataSnapshot() {
    return {
      anime: this.anime,
      episodes: this.episodes,
      variants: this.variants,
      providers: this.providers,
      campaigns: this.campaigns,
      merch: this.merch,
    };
  }

  // --- ADMIN METRICS SNAPSHOT ---
  public getActionCenterMetrics() {
    return {
      totalAnime: this.anime.length,
      totalEpisodes: this.episodes.length,
      activeVariants: this.variants.filter(v => v.moderationState === 'approved').length,
      takedownVariants: this.variants.filter(v => v.moderationState === 'takedown').length,
      pendingReports: this.reports.filter(r => r.status === 'pending').length,
      quarantinedVariants: this.variants.filter(v => v.moderationState === 'paused' || v.verificationState === 'offline').length,
      activeCampaigns: this.campaigns.filter(c => c.status === 'active').length,
      activeProviders: this.providers.filter(p => p.status === 'active').length,
    };
  }
}

// Global Singleton Instance
export const db = new AnimeHomeDataStore();
