/**
 * Uji pipeline ongoing tanpa internet dan tanpa Turso asli: database file sementara,
 * dan https dipalsukan dengan HTML yang mengikuti struktur situs sumber.
 */
import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anime-pipeline-'));
process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = '';

let failed = 0;
let total = 0;
function assert(ok: boolean, msg: string) {
  total++;
  if (!ok) { failed++; process.exitCode = 1; }
  console.log(`  ${ok ? '✅ [PASS]' : '❌ [FAIL]'} ${msg}`);
}

// ---------------------------------------------------------------- situs tiruan
const OTAKU = 'https://otakudesu.host';
const SAME = 'https://samehadaku.casa';
interface Series { slug: string; title: string; episodes: number[]; noVideo?: number[]; multiServer?: number[]; wrongSeries?: number[] }
let otaku: Series[] = [];
let same: (Series & { latest: number })[] = [];
let down = false;
const posts: string[] = [];

const episodeLabel = (s: Series, n: number) => `${s.title} Episode ${n}${n === Math.max(...s.episodes) ? ' (End)' : ''} Subtitle Indonesia`;

function page(url: URL): { status: number; body?: string; location?: string } {
  if (down) return { status: 503 };
  if (url.hostname === 'otakudesu.blog') return { status: 301, location: `${OTAKU}${url.pathname}${url.search}` };
  if (url.hostname === 'v2.samehadaku.how') return { status: 301, location: `${SAME}${url.pathname}${url.search}` };
  const p = url.pathname;
  if (url.origin === OTAKU) {
    if (p === '/ongoing-anime/') {
      return { status: 200, body: otaku.map((s) => `<div class="detpost"><div class="epz"><i></i> Episode ${Math.max(...s.episodes)}</div><div class="epztipe"><i></i> Senin</div><div class="thumb"><a href="${OTAKU}/anime/${s.slug}/"><div class="thumbz"><img src="${OTAKU}/wp-content/${s.slug}.jpg" /><h2 class="jdlflm">${s.title}</h2></div></a></div></div>`).join('') };
    }
    const s = otaku.find((x) => p === `/anime/${x.slug}/`);
    if (s) {
      return { status: 200, body: `<ul>${[...s.episodes].sort((a, b) => b - a).map((n) => `<li><span><a href="${OTAKU}/episode/${s.slug}-episode-${n}-sub-indo/" target="_blank" rel="nofollow" data-wpel-link="internal">${episodeLabel(s, n)}</a></span><span class='zeebr' style='float:right'>${n} Oktober,2026</span></li>`).join('')}</ul>` };
    }
    const ep = p.match(/^\/episode\/(.+)-episode-(\d+)-sub-indo\/$/);
    if (ep) {
      const owner = otaku.find((x) => x.slug === ep[1])!;
      const empty = owner.noVideo?.includes(Number(ep[2]));
      const data = Buffer.from(JSON.stringify({ id: `${ep[1]}-${ep[2]}`, i: 0, q: '720p' })).toString('base64');
      return { status: 200, body: empty ? '<p>segera</p>' : `<ul><li><a href="#" data-content="${data}">mega</a></li></ul>` };
    }
  }
  if (url.origin === SAME) {
    if (p === '/wp-json/apk/latest') {
      return { status: 200, body: JSON.stringify(url.search ? [] : same.map((s) => ({ title: `${s.title} Episode ${s.latest}`, series_title: s.title, episode: String(s.latest), url: `${SAME}/${s.slug}-episode-${s.latest}/`, thumb: '' }))) };
    }
    const list = (s: Series) => s.episodes.map((n) => `<a href="${SAME}/${s.slug}-episode-${n}/" class="x">Ep</a>`).join('');
    const series = same.find((x) => p === `/anime/${x.slug}/`);
    const sidebar = `<a href="${SAME}/anime-lain-episode-99/">Lain</a>`;
    if (series) return { status: 200, body: list(series) + sidebar };
    const s = same.find((x) => p.startsWith(`/${x.slug}-episode-`));
    if (s) {
      const n = Number(p.match(/episode-(\d+)/)![1]);
      if (s.wrongSeries?.includes(n)) {
        return { status: 200, body: `<a href="${SAME}/anime/${s.slug}-season-lama/">Serial</a><iframe src="https://www.blogger.com/video.g?token=${s.slug}-${n}-panjang-sekali"></iframe>` };
      }
      if (s.multiServer?.includes(n)) {
        // Susunan halaman baru: iframe tiap server tersimpan di atribut data-embed
        const servers = [
          ['VIP HD', 'https://sametv.online/embed/abc'],
          ['Blogspot', `https://www.blogger.com/video.g?token=${s.slug}-${n}-panjang&amp;x=1`],
          ['VIP STREAMING', 'https://filedon.co/embed/abc'],
          ['Mega 480p', 'https://mega.nz/embed/aaa#kunci-480'],
          ['Mega 1080p', 'https://mega.nz/embed/bbb#kunci-1080'],
          ['Mega 4K', 'https://mega.nz/embed/ccc#kunci-4k'],
        ];
        const options = servers.map(([label, src], i) => `<div id="player-option-${i + 1}"
          class="east_player_option player-server-btn"
          data-post="1"
          data-nume="${i + 1}"
          data-type="schtml"
          data-url=""
          data-embed="&lt;iframe src=&quot;${src}&quot; class=&quot;w-full&quot;&gt;&lt;/iframe&gt;">
            <span>${label}
            </span></div>`).join('');
        return { status: 200, body: `<a href="${SAME}/anime/${s.slug}/">Serial</a>${options}<iframe src="${servers[0][1]}"></iframe>` };
      }
      const src = s.noVideo?.includes(n) ? 'https://sametv.online/embed/abc/123' : `https://www.blogger.com/video.g?token=${s.slug}-${n}-panjang-sekali`;
      return { status: 200, body: `<a href="${SAME}/anime/${s.slug}/">Serial</a>${sidebar}<iframe src="${src}"></iframe>` };
    }
  }
  return { status: 404 };
}

function respond(cb: (res: any) => void, status: number, body = '', location?: string) {
  const res: any = new EventEmitter();
  Object.assign(res, { statusCode: status, headers: location ? { location } : {}, resume() {}, setEncoding() {} });
  setImmediate(() => { cb(res); setImmediate(() => { if (body) res.emit('data', body); res.emit('end'); }); });
}
(https as any).get = (href: string, _o: unknown, cb: (r: any) => void) => {
  const r = page(new URL(href));
  respond(cb, r.status, r.body, r.location);
  const req: any = new EventEmitter();
  req.destroy = () => {};
  return req;
};
(https as any).request = (a: any, b: any, c?: any) => {
  const cb = typeof b === 'function' ? b : c;
  let body = '';
  const req: any = new EventEmitter();
  req.destroy = () => {};
  req.write = (d: string) => { body += d; };
  req.end = () => {
    posts.push(typeof a === 'string' ? new URL(a).hostname : a.hostname);
    const q = new URLSearchParams(body);
    const id = q.get('id');
    const data = id ? Buffer.from(`<iframe src="https://mega.nz/embed/${id}"></iframe>`).toString('base64') : 'nonce';
    respond(cb, 200, JSON.stringify({ data }));
  };
  return req;
};
// AniList tiruan: hanya mengenal season 1 dan 2 dari "Zzuji Kota Awan"
const media = (romaji: string, cover: string) => ({ title: { romaji, english: null }, synonyms: [], coverImage: { extraLarge: `https://s4.anilist.co/${cover}.jpg` }, bannerImage: null });
globalThis.fetch = (async (url: string, init: any) => {
  const { variables } = JSON.parse(init?.body || '{}');
  if (!String(url).includes('anilist') || !variables?.s0) throw new Error('jaringan diblokir di tes');
  const data = Object.fromEntries(Object.keys(variables).map((k) => [k.replace('s', 'r'), { media: [media('Zzuji Kota Awan 2nd Season', 'salah'), media('Zzuji Kota Awan', 'benar')] }]));
  return { ok: true, status: 200, headers: new Map(), json: async () => ({ data }) };
}) as any;

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

async function main() {
  console.log('Menyiapkan database sementara...');
  execFileSync('npx', ['tsx', 'scripts/migrate_and_seed_turso.ts'], { env: process.env, stdio: 'ignore' });

  const { OngoingSyncService } = await import('../src/lib/services/ongoingSyncService');
  const { TursoService } = await import('../src/lib/services/tursoService');
  const { normalizeTitle } = await import('../src/lib/services/coverService');
  const { getTursoClient } = await import('../src/lib/db/tursoClient');
  const { deduplicateTurso } = await import('../scripts/deduplicate_anime');
  const client = getTursoClient()!;
  const log = console.log;
  const sync = async (o = {}) => {
    console.log = () => {};
    try { return await OngoingSyncService.syncOngoingAnime(o); } finally { console.log = log; }
  };
  const q = async (sql: string, ...args: any[]) => (await client.execute({ sql, args })).rows as any[];
  const ordinals = async (id: string) => (await q('SELECT ordinal FROM episodes WHERE anime_id = ? ORDER BY ordinal', id)).map((r) => Number(r.ordinal));

  // Cover bawaan dianggap sudah benar, supaya tes hanya mencari cover anime tiruan
  await client.execute("UPDATE anime SET poster_url = 'https://s4.anilist.co/lama.jpg'");

  const live = 'src/lib/data/live_data.json';
  const liveBefore = fs.statSync(live).mtimeMs;
  const A = 'anime-zzuji-kota-awan';
  const B = 'anime-qqtes-laut-biru';

  console.log('\n1. Mode uji tidak menulis');
  otaku = [{ slug: 'zzuji-kota-awan', title: 'Zzuji Kota Awan', episodes: range(1, 12), noVideo: [5] }];
  same = [{ slug: 'qqtes-laut-biru', title: 'Qqtes Laut Biru', episodes: range(1, 6), latest: 6 }];
  const dry = await sync({ dryRun: true });
  assert(dry.newAnimeCount === 2 && dry.newEpisodesCount === 17, `Laporan uji: 2 anime, 17 episode (${dry.newAnimeCount}, ${dry.newEpisodesCount})`);
  assert((await ordinals(A)).length === 0, 'Database tidak berubah');

  console.log('\n2. Anime baru: semua episode, dan run terputus dilanjutkan');
  const first = await sync({ maxBackfill: 4 });
  assert(first.remainingBackfill > 0 && (await ordinals(A)).length < 11, `Run pertama dibatasi, sisa ${first.remainingBackfill}`);
  await sync();
  assert(JSON.stringify(await ordinals(A)) === JSON.stringify(range(1, 12).filter((n) => n !== 5)), 'Otakudesu: semua episode yang punya video masuk');
  assert(JSON.stringify(await ordinals(B)) === JSON.stringify(range(1, 6)), 'Samehadaku: semua episode dari halaman serial masuk, tanpa episode sidebar');
  assert((await q('SELECT id FROM seasons WHERE anime_id = ?', A)).length === 1, 'Baris season dibuat');
  assert(posts.every((h) => h === 'otakudesu.host'), 'AJAX dikirim ke domain baru');
  const aired = await q('SELECT ordinal, aired_at FROM episodes WHERE anime_id = ? AND ordinal IN (3, 12) ORDER BY ordinal', A);
  assert(String(aired[0].aired_at).startsWith('2026-10-03'), 'Episode lama memakai tanggal rilis asli');
  assert((await q("SELECT id FROM stream_variants WHERE episode_id LIKE 'ep-zzuji%' AND embed_url LIKE '/embed/player%'")).length === 0, 'Tidak ada klip contoh Alpha/Beta');

  console.log('\n3. Run ulang tidak menambah apa pun; episode menyusul diambil');
  const again = await sync();
  assert(again.newEpisodesCount === 0 && again.status === 'no_updates', `Run ulang menambah 0 (${again.newEpisodesCount}, ${again.status})`);
  assert(again.skipped.some((s) => s.episodeNumber === 5), 'Episode tanpa video dilaporkan dilewati');
  await client.execute({ sql: "UPDATE anime SET synopsis = 'EDIT ADMIN' WHERE id = ?", args: [A] });
  otaku[0].noVideo = [];
  const late = await sync();
  const row = (await q('SELECT synopsis, total_canonical_episodes t FROM anime WHERE id = ?', A))[0];
  assert(late.newEpisodesCount === 1 && (await ordinals(A)).includes(5), 'Episode 5 masuk setelah videonya ada');
  assert(Number(row.t) === 12, `Jumlah episode tetap 12 (${row.t})`);
  assert(row.synopsis === 'EDIT ADMIN', 'Sinopsis hasil edit tidak tertimpa');

  console.log('\nCover');
  const cover = async (id: string) => (await q('SELECT poster_url p FROM anime WHERE id = ?', id))[0].p;
  assert(await cover(A) === 'https://s4.anilist.co/benar.jpg', 'Cover situs sumber diganti AniList, tidak tertukar dengan season 2');
  assert(again.coversUnmatched.includes('Qqtes Laut Biru') && !(await cover(B)), 'Judul yang tidak cocok dilaporkan dan tidak diisi poster lain');
  assert(await cover('anime-aoashi') === 'https://s4.anilist.co/lama.jpg', 'Cover lain tidak disentuh');
  assert(!(await TursoService.replaceCover(A, 'https://otakudesu.host/lama.jpg', 'x', null)), 'Cover yang baru diubah admin tidak tertimpa');
  const same2 = (x: string, y: string) => normalizeTitle(x) === normalizeTitle(y);
  assert(same2('X Tensei II', 'X Tensei 2nd Season') && same2('X Tensei Season 2 Part 2', 'X Tensei 2nd Season Cour 2'), 'Variasi penulisan season dianggap sama');
  assert(!same2('X Tensei', 'X Tensei Season 2') && !same2('X Tensei Season 2', 'X Tensei Season 2 Part 2'), 'Season atau part berbeda tidak dianggap sama');

  console.log('\n4. Video tidak bisa diputar dan episode yang hanya berisi klip contoh');
  same[0].episodes.push(7); same[0].latest = 7; same[0].noVideo = [7];
  const blocked = await sync();
  assert(!(await ordinals(B)).includes(7) && blocked.skipped.some((s) => s.reason.includes('sametv.online')), 'Host tidak diizinkan: tidak terbit dan host-nya dilaporkan');
  same[0].episodes.push(8); same[0].latest = 8; same[0].multiServer = [8];
  const samePosts = () => posts.filter((h) => h.includes('samehadaku')).length;
  const postsBefore = samePosts();
  const multi = await sync();
  const servers = await q("SELECT provider_name n, provider_id i, quality_label k, embed_url u FROM stream_variants WHERE episode_id = (SELECT id FROM episodes WHERE anime_id = ? AND ordinal = 8) ORDER BY priority DESC", B);
  assert((await ordinals(B)).includes(8) && !multi.skipped.some((s) => s.episodeNumber === 8), 'Server pertama tidak diizinkan: episode tetap terbit lewat server lain');
  assert(servers.map((v: any) => new URL(v.u).hostname).join() === 'www.blogger.com,mega.nz,mega.nz,mega.nz', 'Hanya server yang diizinkan yang disimpan, sesuai urutan halaman');
  assert(servers.map((v: any) => v.k).join() === '720p,480p,1080p,Auto' && servers[1].i === 'prov-mega', 'Kualitas dan penyedia tiap server benar');
  assert(servers[0].u.endsWith('&x=1') && servers[1].u.endsWith('#kunci-480'), 'Alamat video utuh setelah entity HTML dibuka');
  assert(samePosts() === postsBefore, 'Server di halaman tidak diminta lagi lewat AJAX');
  same[0].episodes.push(9, 10); same[0].latest = 10; same[0].wrongSeries = [10];
  await sync();
  const afterWrong = await ordinals(B);
  assert(afterWrong.includes(9) && afterWrong.includes(10), 'Tautan serial di halaman episode salah: episode lama tetap ditemukan');
  await client.execute("UPDATE stream_variants SET embed_url = '/embed/player?x=1' WHERE episode_id = 'ep-zzuji-kota-awan-2'");
  const repaired = await sync();
  assert(repaired.newEpisodesCount === 1 && repaired.updates[0].episodeNumber === 2, 'Episode berisi klip contoh diperbaiki dengan video asli');

  console.log('\n5. Deduplikasi');
  const dup = async (id: string, eps: number[]) => {
    await client.execute({ sql: "INSERT INTO anime (id, canonical_title, slug, media_type, genres, publish_state, airing_status, created_at, updated_at) SELECT ?, 'Dup ' || ?, ?, media_type, genres, publish_state, airing_status, created_at, updated_at FROM anime LIMIT 1", args: [id, id, `dup-${id}`] });
    for (const n of eps) {
      await client.execute({ sql: "INSERT INTO episodes (id, anime_id, ordinal, display_number, episode_type, publish_state, airing_state, subtitle_state, watchability_state, created_at, updated_at) SELECT ?, ?, ?, ?, episode_type, publish_state, airing_state, subtitle_state, watchability_state, created_at, updated_at FROM episodes LIMIT 1", args: [`${id}-${n}`, id, n, String(n)] });
      await client.execute({ sql: "INSERT INTO stream_variants (id, episode_id, provider_id, provider_name, quality_label, source_ref, embed_url, audio_locale, subtitle_locale, priority, verification_state, moderation_state) SELECT ?, ?, provider_id, provider_name, quality_label, source_ref, 'https://mega.nz/embed/x', audio_locale, subtitle_locale, priority, verification_state, moderation_state FROM stream_variants LIMIT 1", args: [`v-${id}-${n}`, `${id}-${n}`] });
    }
  };
  const shared = (await ordinals('anime-aoashi'))[0];
  await dup('anime-ao-ashi-s2', [shared, 77]);
  console.log = () => {};
  await deduplicateTurso(client);
  console.log = log;
  assert((await ordinals('anime-aoashi')).includes(77), 'Episode yang hanya ada di duplikat dipindahkan');
  assert((await q("SELECT id FROM stream_variants WHERE id LIKE 'v-anime-ao-ashi-s2-%'")).length === 2, 'Semua video duplikat ikut pindah');
  assert((await q("SELECT id FROM anime WHERE id = 'anime-ao-ashi-s2'")).length === 0, 'Anime duplikat dihapus');
  await client.execute("DELETE FROM anime WHERE id IN ('anime-overgeared', 'anime-otk-tempal-item-no-chikara')");
  await dup('anime-otk-tempal-item-no-chikara', [1]);
  console.log = () => {};
  await deduplicateTurso(client);
  console.log = log;
  assert((await ordinals('anime-otk-tempal-item-no-chikara')).length === 1, 'Target tidak ada: duplikat tidak dihapus');

  console.log('\n6. Kegagalan dilaporkan sebagai gagal');
  otaku[0].episodes.push(13);
  const batch = client.batch;
  (client as any).batch = async () => { throw new Error('Turso mati'); };
  const writeFail = await sync();
  (client as any).batch = batch;
  assert(writeFail.status === 'partial' && writeFail.newEpisodesCount === 0, `Gagal simpan: ${writeFail.status}, 0 tersimpan`);
  assert((await sync()).newEpisodesCount === 1, 'Episode yang gagal disimpan dicoba lagi');
  const snapshot = TursoService.fetchFullSnapshot;
  (TursoService as any).fetchFullSnapshot = async () => { throw new Error('Turso mati'); };
  assert((await sync()).status === 'error', 'Turso tidak terbaca: error');
  (TursoService as any).fetchFullSnapshot = snapshot;
  down = true;
  assert((await sync()).status === 'error', 'Semua sumber mati: error');
  down = false;
  same = [];
  assert((await sync()).status === 'partial', 'Satu sumber utama mati: partial');
  assert(fs.statSync(live).mtimeMs === liveBefore, 'live_data.json tidak ditulis saat memakai Turso');

  console.log(`\nFINAL RESULT: ${total - failed} / ${total} CHECKS PASSED`);
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
