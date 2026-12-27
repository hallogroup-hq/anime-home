import https from 'https';
import querystring from 'querystring';

const BASE_URL = 'https://otakudesu.blog';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const TIMEOUT_MS = 12000;

/**
 * Perform HTTPS GET request with browser headers.
 * Domain sumber sering pindah, jadi redirect (termasuk yang relatif) diikuti.
 */
export function fetchHtml(url, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const u = new URL(url, BASE_URL);
    const req = https.get(u.href, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'id,en-US;q=0.9,en;q=0.8',
        'Referer': `${u.origin}/`
      },
      timeout: TIMEOUT_MS
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error(`Terlalu banyak redirect: ${u.href}`));
        return resolve(fetchHtml(new URL(res.headers.location, u).href, redirectsLeft - 1));
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}: ${u.href}`));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => body += chunk);
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Timeout: ${u.href}`)));
    req.on('error', reject);
  });
}

/**
 * Perform HTTPS POST request to Otakudesu admin-ajax.php.
 * Dikirim ke domain halaman episodenya: POST tidak bisa ikut redirect domain lama.
 */
export function postAjax(data, referer = BASE_URL) {
  return new Promise((resolve, reject) => {
    const postData = querystring.stringify(data);
    const { origin, hostname } = new URL(referer, BASE_URL);
    const req = https.request({
      hostname,
      path: '/wp-admin/admin-ajax.php',
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'X-Requested-With': 'XMLHttpRequest',
        'Referer': referer,
        'Origin': origin,
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: TIMEOUT_MS
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve({ raw: body });
        }
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timeout: admin-ajax')));
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

/**
 * Extract Anime Details and Episode list from an anime page URL
 */
export async function getAnimeDetails(animeUrlOrSlug) {
  const url = animeUrlOrSlug.startsWith('http')
    ? animeUrlOrSlug
    : `${BASE_URL}/anime/${animeUrlOrSlug.replace(/^\/anime\//, '').replace(/\/$/, '')}/`;

  const html = await fetchHtml(url);

  // Poster
  const posterMatch = html.match(/<div[^>]+class=['"][^'"]*fotoanime[^'"]*['"][^>]*>[\s\S]*?<img[^>]+src=['"]([^'"]+)['"]/i)
    || html.match(/<img[^>]+src=['"]([^'"]+)['"][^>]+class=['"][^'"]*attachment-post-thumbnail/i);
  const posterUrl = posterMatch ? posterMatch[1] : null;

  // Title in header
  const titleHeaderMatch = html.match(/<div class=['"]jdlcontent['"][^>]*>([^<]+)<\/div>/i);
  const mainTitle = titleHeaderMatch ? titleHeaderMatch[1].trim() : '';

  // Metadata block (infozingle)
  const metaObj = {};
  const metaRegex = /<b>([^<]+)<\/b>\s*:\s*([^<]+)/gi;
  let m;
  while ((m = metaRegex.exec(html)) !== null) {
    const key = m[1].trim().toLowerCase();
    const val = m[2].trim();
    metaObj[key] = val;
  }

  // Genres
  const genreMatches = [...html.matchAll(/<a href=['"][^'"]*\/genres\/[^'"]*['"][^>]*>([^<]+)<\/a>/gi)];
  const genres = [...new Set(genreMatches.map(g => g[1].trim()))];

  // Synopsis
  const sinopMatch = html.match(/<div class=['"]sinopc['"][^>]*>([\s\S]*?)<\/div>/i);
  let synopsis = '';
  if (sinopMatch) {
    synopsis = sinopMatch[1]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#8211;/g, '-')
      .replace(/&#8217;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Episodes List
  // Domain sengaja tidak dikunci: situs ini sudah pindah dari .blog ke .host.
  const epRegex = /<a href=['"]([^'"]*\/episode\/[^'"]+)['"][^>]*>([^<]+)<\/a>(?:\s*<\/span>\s*<span class=['"]zee(?:br|-date)['"][^>]*>([^<]+)<\/span>)?/gi;
  const episodes = [];
  while ((m = epRegex.exec(html)) !== null) {
    episodes.push({
      title: m[2].trim(),
      url: new URL(m[1].trim(), url).href,
      date: m[3] ? m[3].trim() : null
    });
  }

  return {
    url,
    title: metaObj['judul'] || mainTitle,
    japaneseTitle: metaObj['japanese'] || null,
    score: metaObj['skor'] || null,
    producer: metaObj['produser'] || null,
    type: metaObj['tipe'] || null,
    status: metaObj['status'] || null,
    totalEpisodes: metaObj['total episode'] || null,
    duration: metaObj['durasi'] || null,
    releaseDate: metaObj['tanggal rilis'] || null,
    studio: metaObj['studio'] || null,
    genres: genres.length > 0 ? genres : (metaObj['genre'] ? metaObj['genre'].split(',').map(s => s.trim()) : []),
    synopsis,
    posterUrl,
    episodesCount: episodes.length,
    episodes
  };
}

/**
 * Get Episode Details and Video Streaming / Download URLs
 */
export async function getEpisodeStreams(episodeUrl, options = { resolveAllMirrors: false }) {
  const html = await fetchHtml(episodeUrl);

  // Default iframe in responsive-embed-stream
  const defaultIframeMatch = html.match(/<div class=['"]responsive-embed-stream['"][^>]*>\s*<iframe[^>]+src=['"]([^'"]+)['"]/i);
  const defaultStreamUrl = defaultIframeMatch ? defaultIframeMatch[1] : null;

  // Mirror tabs
  const mirrorMatch = [...html.matchAll(/<li[^>]*><a[^>]+data-content=['"]([^'"]+)['"][^>]*>([^<]+)<\/a><\/li>/gi)];
  const rawMirrors = [];
  for (const item of mirrorMatch) {
    let payload = null;
    try {
      payload = JSON.parse(Buffer.from(item[1], 'base64').toString('utf8'));
    } catch {}
    rawMirrors.push({
      server: item[2].trim().toLowerCase(),
      payload
    });
  }

  // Download links
  const downloadSection = [];
  const downloadBlocks = [...html.matchAll(/<div class=['"]download['"][^>]*>([\s\S]*?)<\/div>/gi)];
  for (const block of downloadBlocks) {
    const listItems = [...block[1].matchAll(/<li>([\s\S]*?)<\/li>/gi)];
    for (const li of listItems) {
      const formatMatch = li[1].match(/<strong>([^<]+)<\/strong>/i);
      const links = [...li[1].matchAll(/<a href=['"]([^'"]+)['"][^>]*>([^<]+)<\/a>/gi)].map(a => ({
        host: a[2].trim(),
        url: a[1].trim()
      }));
      if (formatMatch && links.length > 0) {
        downloadSection.push({
          quality: formatMatch[1].trim(),
          links
        });
      }
    }
  }

  const result = {
    episodeUrl,
    defaultStreamUrl,
    availableServers: rawMirrors,
    downloads: downloadSection,
    resolvedStreams: []
  };

  // If resolveAllMirrors is requested, fetch dynamic iframes via AJAX
  if (options.resolveAllMirrors && rawMirrors.length > 0) {
    try {
      const nonceRes = await postAjax({ action: 'aa1208d27f29ca340c92c66d1926f13f' }, episodeUrl);
      const nonce = nonceRes.data;

      if (nonce) {
        for (const mirror of rawMirrors) {
          if (!mirror.payload) continue;
          try {
            const streamRes = await postAjax({
              ...mirror.payload,
              nonce,
              action: '2a3505c93b0035d3f455df82bf976b84'
            }, episodeUrl);

            if (streamRes && streamRes.data) {
              const decodedHtml = Buffer.from(streamRes.data, 'base64').toString('utf8');
              let iframeSrc = decodedHtml.match(/src=['"]([^'"]+)['"]/i)?.[1] || null;
              if (iframeSrc && iframeSrc.includes('desudrive.com/stream/yuplod.php?id=')) {
                const yuId = iframeSrc.split('id=')[1]?.split('&')[0];
                if (yuId) iframeSrc = `https://www.yourupload.com/embed/${yuId}`;
              }
              const canEmbed = iframeSrc ? (
                iframeSrc.includes('yourupload.com') ||
                iframeSrc.includes('desudrive.com') ||
                iframeSrc.includes('blogger.com') ||
                iframeSrc.includes('mega.nz') ||
                iframeSrc.includes('odvidhide.com') ||
                iframeSrc.includes('vidhide')
              ) : false;
              result.resolvedStreams.push({
                server: mirror.server,
                quality: mirror.payload.q,
                iframeSrc,
                canEmbedDirectly: canEmbed
              });
            }
          } catch (err) {
            result.resolvedStreams.push({
              server: mirror.server,
              quality: mirror.payload.q,
              error: err.message
            });
          }
        }
      }
    } catch (err) {
      result.resolveError = err.message;
    }
  }

  return result;
}

/**
 * Search anime by query
 */
export async function searchAnime(query) {
  const url = `${BASE_URL}/?s=${encodeURIComponent(query)}&post_type=anime`;
  const html = await fetchHtml(url);

  const results = [];
  const srcBlock = html.match(/<ul class=['"]chivsrc['"][^>]*>([\s\S]*?)<\/ul>/i);
  if (srcBlock) {
    const items = [...srcBlock[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)];
    for (const item of items) {
      const img = item[1].match(/<img[^>]+src=['"]([^'"]+)['"]/i)?.[1] || null;
      const link = item[1].match(/<h2><a href=['"]([^'"]+)['"][^>]*>([^<]+)<\/a>/i);
      const sets = [...item[1].matchAll(/<div class=['"]set['"]><b>([^<]+)<\/b>\s*:\s*([^<]+)<\/div>/gi)];
      const meta = {};
      for (const s of sets) {
        meta[s[1].trim().toLowerCase()] = s[2].trim();
      }

      if (link) {
        results.push({
          title: link[2].trim(),
          url: link[1].trim(),
          posterUrl: img,
          genres: meta['genres'] ? meta['genres'].split(',').map(x => x.trim()) : [],
          status: meta['status'] || null,
          rating: meta['rating'] || null
        });
      }
    }
  }
  return results;
}

/**
 * Get currently ongoing anime (supports multi-page, default 2 pages = full 7-day broadcast week)
 */
export async function getOngoingAnime(maxPages = 2) {
  const allItems = [];
  const seenUrls = new Set();

  for (let p = 1; p <= maxPages; p++) {
    try {
      const pageUrl = p === 1 ? `${BASE_URL}/ongoing-anime/` : `${BASE_URL}/ongoing-anime/page/${p}/`;
      const html = await fetchHtml(pageUrl);
      const items = [...html.matchAll(/<div class=['"]detpost['"]>[\s\S]*?<div class=['"]epz['"]>([\s\S]*?)<\/div>[\s\S]*?<div class=['"]epztipe['"]>([\s\S]*?)<\/div>[\s\S]*?<a href=['"]([^'"]+)['"][^>]*>[\s\S]*?<img[^>]+src=['"]([^'"]+)['"][^>]*>[\s\S]*?<h2 class=['"]jdlflm['"]>([^<]+)<\/h2>/gi)];

      for (const m of items) {
        const itemUrl = m[3].trim();
        if (seenUrls.has(itemUrl)) continue;
        seenUrls.add(itemUrl);

        allItems.push({
          title: m[5].trim(),
          latestEpisode: m[1].replace(/<[^>]+>/g, '').trim(),
          releaseDay: m[2].replace(/<[^>]+>/g, '').trim(),
          url: itemUrl,
          posterUrl: m[4].trim()
        });
      }
    } catch (err) {
      console.warn(`[OtakudesuScraper] Failed to fetch ongoing page ${p}:`, err.message);
    }
  }

  return allItems;
}
