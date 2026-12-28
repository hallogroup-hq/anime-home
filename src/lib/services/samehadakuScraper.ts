import https from 'https';
import querystring from 'querystring';

const BASE_URL = 'https://v2.samehadaku.how';
const MOBILE_UA = 'Samehadaku/2.0 (Android; Mobile)';

export interface SamehadakuLatestItem {
  id?: number;
  title: string;
  series_id?: number;
  series_title?: string;
  episode?: string;
  type?: string;
  url?: string;
  thumb?: string;
  img?: string;
  time?: string;
  score?: string;
  data?: {
    url?: string;
    episode?: string;
    time?: string;
  };
}

export interface SamehadakuResolvedStream {
  serverName: string;
  quality: string;
  iframeSrc: string;
}

const decodeEntities = (text: string): string => text
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'")
  .replace(/&amp;/g, '&');

/** Server yang iframe-nya sudah tertulis di atribut data-embed tombol pilihan server. */
function parseEmbeddedServers(html: string): SamehadakuResolvedStream[] {
  const streams = new Map<string, SamehadakuResolvedStream>();
  for (const [, embed, label] of html.matchAll(/\bdata-embed="([^"]*)"[^>]*>([\s\S]*?)<\/div>/gi)) {
    const iframeSrc = decodeEntities(embed).match(/<iframe[^>]+src=['"](https?:[^'"]+)['"]/i)?.[1];
    if (!iframeSrc || streams.has(iframeSrc)) continue;
    const name = label.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const quality = name.match(/1080p|720p|480p|360p/i)?.[0].toLowerCase() ?? (/4k/i.test(name) ? 'Auto' : '720p');
    streams.set(iframeSrc, {
      serverName: iframeSrc.includes('blogger.com') ? 'Blogger Official' : `Samehadaku ${name}`.trim(),
      quality,
      iframeSrc,
    });
  }
  return [...streams.values()];
}

export class SamehadakuScraper {
  /**
   * HTTPS GET with timeout guard. Mengembalikan '' bila gagal atau status >= 400.
   */
  public static async fetch(url: string, timeoutMs: number = 8000, redirectsLeft: number = 5): Promise<string> {
    return new Promise((resolve) => {
      try {
        const u = new URL(url, BASE_URL);
        const req = https.get(u.href, {
          headers: {
            'User-Agent': MOBILE_UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Referer': `${u.origin}/`
          },
          timeout: timeoutMs,
        }, (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) return resolve('');
            return resolve(this.fetch(new URL(res.headers.location, u).href, timeoutMs, redirectsLeft - 1));
          }
          if (status >= 400) {
            res.resume();
            return resolve('');
          }
          let body = '';
          res.setEncoding('utf8');
          res.on('data', chunk => body += chunk);
          res.on('end', () => resolve(body));
          res.on('error', () => resolve(''));
        });
        req.on('timeout', () => {
          req.destroy();
          resolve('');
        });
        req.on('error', () => resolve(''));
      } catch {
        resolve('');
      }
    });
  }

  /**
   * Ambil semua episode satu serial dari halaman serialnya.
   * Hanya tautan dengan slug serial yang sama yang diterima, supaya episode
   * anime lain di sidebar tidak ikut masuk.
   */
  public static async getSeriesEpisodes(episodeUrl: string): Promise<{ ordinal: number; url: string }[]> {
    const slug = episodeUrl.match(/\/([^/]+)-episode-\d+[^/]*\/?$/i)?.[1];
    if (!slug) return [];

    const collect = (html: string) => {
      const found = new Map<number, string>();
      for (const m of html.matchAll(/href=['"]([^'"?#]+?)\/?['"]/gi)) {
        const ep = m[1].match(/\/([^/]+)-episode-(\d+)(?:-(?:end|tamat|final))?$/i);
        if (ep && ep[1].toLowerCase() === slug.toLowerCase()) {
          found.set(parseInt(ep[2], 10), new URL(`${m[1]}/`, episodeUrl).href);
        }
      }
      return found;
    };

    const page = await this.fetch(episodeUrl);
    const episodes = collect(page);
    const seriesLinks = [...new Set([...page.matchAll(/href=['"]([^'"]*\/anime\/[^'"/]+\/?)['"]/gi)].map(m => m[1]))];
    // Halaman episode kadang menautkan serial season lain, jadi alamat dari slug-nya sendiri dicoba dulu
    for (const link of [...new Set([`/anime/${slug}/`, ...seriesLinks.slice(0, 3)])]) {
      const fromSeries = collect(await this.fetch(new URL(link, episodeUrl).href));
      if (fromSeries.size > 0) {
        for (const [ordinal, url] of fromSeries) episodes.set(ordinal, url);
        break;
      }
    }
    return [...episodes].map(([ordinal, url]) => ({ ordinal, url })).sort((x, y) => x.ordinal - y.ordinal);
  }

  /**
   * Fetch latest released episodes from Samehadaku mobile API (supports multi-page)
   */
  public static async getLatestReleases(maxPages: number = 2): Promise<SamehadakuLatestItem[]> {
    try {
      const allItems: SamehadakuLatestItem[] = [];
      const seenUrls = new Set<string>();

      for (let p = 1; p <= maxPages; p++) {
        const path = p === 1 ? '/wp-json/apk/latest' : `/wp-json/apk/latest?page=${p}`;
        const raw = await this.fetch(path);
        if (!raw) continue;
        try {
          const data = JSON.parse(raw);
          if (Array.isArray(data)) {
            for (const item of data) {
              const url = (item.data?.url || item.url || '').trim();
              const title = (item.series_title || item.title || '').trim();
              const ep = String(item.data?.episode || item.episode || '1');
              const key = url || `${title}-ep-${ep}`;
              if (key && seenUrls.has(key)) continue;
              if (key) seenUrls.add(key);
              allItems.push(item);
            }
          }
        } catch {}
      }
      return allItems;
    } catch (err: any) {
      console.warn('[SamehadakuScraper] Failed to fetch latest releases:', err.message);
      return [];
    }
  }

  /**
   * Resolve stream mirror from Samehadaku episode player AJAX
   */
  public static async resolvePlayerAjax(postId: string | number, nume: string | number, type: string = 'urliframe', refererUrl: string = BASE_URL): Promise<string | null> {
    return new Promise((resolve) => {
      try {
        const postData = querystring.stringify({
          action: 'player_ajax',
          post: String(postId),
          nume: String(nume),
          type
        });

        const req = https.request(new URL('/wp-admin/admin-ajax.php', refererUrl).href, {
          method: 'POST',
          headers: {
            'User-Agent': MOBILE_UA,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'Content-Length': Buffer.byteLength(postData),
            'Referer': refererUrl
          },
          timeout: 6000,
        }, (res) => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => {
            const match = body.match(/src=['"]([^'"]+)['"]/i);
            resolve(match ? match[1] : null);
          });
        });
        req.on('timeout', () => {
          req.destroy();
          resolve(null);
        });
        req.on('error', () => resolve(null));
        req.write(postData);
        req.end();
      } catch {
        resolve(null);
      }
    });
  }

  /**
   * Scrape and resolve all playable mirrors for an episode page on Samehadaku
   */
  public static async getEpisodeStreams(episodeUrl: string): Promise<SamehadakuResolvedStream[]> {
    const resolvedStreams: SamehadakuResolvedStream[] = [];
    try {
      // 1. Check if episodeUrl contains an ID query parameter (e.g. from APK / mobile API)
      const idMatch = episodeUrl.match(/[?&]id=(\d+)/);
      if (idMatch) {
        const episodeId = idMatch[1];
        const rawJson = await this.fetch(`/wp-json/apk/episode?id=${episodeId}`, 6000);
        if (rawJson) {
          try {
            const data = JSON.parse(rawJson);
            if (Array.isArray(data.player)) {
              for (const p of data.player) {
                const srcMatch = p.url?.match(/src=['"]([^'"]+)['"]/i);
                const iframeSrc = srcMatch ? srcMatch[1] : (typeof p.url === 'string' && p.url.startsWith('http') ? p.url : null);
                // Validate that iframeSrc is a playable mirror with content
                if (iframeSrc && iframeSrc.length > 25 && !iframeSrc.endsWith('embed/')) {
                  const pTitle = (p.title || '').trim();
                  let quality = '720p';
                  if (pTitle.includes('1080')) quality = '1080p';
                  else if (pTitle.includes('480')) quality = '480p';

                  let sName = `Samehadaku ${pTitle}`;
                  if (iframeSrc.includes('mega.nz')) sName = `Samehadaku Mega (${quality})`;
                  else if (iframeSrc.includes('blogger.com')) sName = `Blogger Official (${quality})`;
                  else if (iframeSrc.includes('filedon')) sName = `VIP Stream (${quality})`;

                  resolvedStreams.push({
                    serverName: sName,
                    quality,
                    iframeSrc
                  });
                }
              }
            }

            if (data.download && data.download.startsWith('http') && resolvedStreams.length === 0) {
              episodeUrl = data.download;
            }
          } catch {}
        }
      }

      if (resolvedStreams.length > 0) {
        return resolvedStreams;
      }

      // 2. Fallback to HTML scraping
      const html = await this.fetch(episodeUrl, 6000);
      if (!html) return resolvedStreams;

      const embedded = parseEmbeddedServers(html);
      if (embedded.length > 0) return embedded;

      // Check default iframe embedded in HTML
      const defaultIframe = html.match(/<iframe[^>]+src=['"]([^'"]+)['"]/i)?.[1];
      if (defaultIframe && !defaultIframe.includes('/maintenance')) {
        resolvedStreams.push({
          serverName: defaultIframe.includes('blogger.com') ? 'Blogger Official' : 'Samehadaku Primary',
          quality: '720p',
          iframeSrc: defaultIframe
        });
      }

      // Extract server option buttons (post id and nume)
      const serverOptions = [...html.matchAll(/<div[^>]+class=['"][^'"]*east_player_option[^'"]*['"][^>]*data-post=['"]([^'"]+)['"][^>]*data-nume=['"]([^'"]+)['"][\s\S]*?>([^<]+)<\/span>/gi)]
        .concat([...html.matchAll(/<span[^>]+data-post=['"]([^'"]+)['"][^>]+data-nume=['"]([^'"]+)['"][^>]*>([^<]+)<\/span>/gi)]);

      for (const opt of serverOptions) {
        const postId = opt[1];
        const nume = opt[2];
        const serverName = opt[3].replace(/<[^>]+>/g, '').trim();

        if (nume === '1') continue;

        const mirrorUrl = await this.resolvePlayerAjax(postId, nume, 'urliframe', episodeUrl);
        if (mirrorUrl && mirrorUrl.startsWith('http')) {
          let quality = '720p';
          if (serverName.includes('1080')) quality = '1080p';
          else if (serverName.includes('480')) quality = '480p';

          resolvedStreams.push({
            serverName: `Samehadaku ${serverName}`,
            quality,
            iframeSrc: mirrorUrl
          });
        }
      }
    } catch (err: any) {
      console.warn(`[SamehadakuScraper] Error scraping episode ${episodeUrl}:`, err.message);
    }

    return resolvedStreams;
  }
}
