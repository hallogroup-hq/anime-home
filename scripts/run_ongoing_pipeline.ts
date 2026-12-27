import dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config();

/**
 * Sync anime ongoing langsung ke Turso, tanpa git push dan tanpa deploy Vercel.
 *
 *   npm run cron:ongoing                 simpan ke Turso
 *   npm run cron:ongoing -- --dry-run    uji saja, tidak menulis apa pun
 *
 * Exit code 1 bila Turso atau sumber utama bermasalah, supaya penjadwal tahu run-nya gagal.
 */
async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (!process.env.TURSO_DATABASE_URL) {
    throw new Error('TURSO_DATABASE_URL belum diisi, jadi tidak ada database tujuan.');
  }

  const { OngoingSyncService } = await import('../src/lib/services/ongoingSyncService');
  const { deduplicateWithTurso } = await import('./deduplicate_anime');

  const report = await OngoingSyncService.syncOngoingAnime({ dryRun });
  if (!dryRun && report.status !== 'error') await deduplicateWithTurso();

  console.log('\n--- RINGKASAN PIPELINE ---');
  console.log(`Mode: ${dryRun ? 'UJI (tidak ada yang ditulis)' : 'SIMPAN KE TURSO'}`);
  console.log(`Status: ${report.status.toUpperCase()}`);
  console.log(`Diperiksa: ${report.checkedAnimeCount}`);
  console.log(`Anime baru: ${report.newAnimeCount}`);
  console.log(`Episode baru: ${report.newEpisodesCount}`);
  console.log(`Dilewati (belum ada video): ${report.skipped.length}`);
  console.log(`Cover diganti: ${report.coversUpdated.length}`);
  console.log(`Sisa episode lama untuk run berikutnya: ${report.remainingBackfill}`);

  const byAnime = new Map<string, number[]>();
  for (const u of report.updates) byAnime.set(u.animeTitle, [...(byAnime.get(u.animeTitle) || []), u.episodeNumber]);
  for (const [title, eps] of byAnime) console.log(`  + ${title}: ${eps.sort((a, b) => a - b).join(', ')}`);
  for (const s of report.skipped.slice(0, 40)) console.log(`  - ${s.animeTitle} ${s.episodeNumber}: ${s.reason}`);
  if (report.coversUnmatched.length > 0) console.log(`  ? Cover perlu diisi manual: ${report.coversUnmatched.join('; ')}`);
  for (const w of report.warnings) console.log(`  ! ${w}`);
  for (const f of report.failures) console.error(`  x ${f}`);

  if (report.status === 'error' || report.status === 'partial') process.exitCode = 1;
}

main().catch((err) => {
  console.error('Pipeline gagal:', err);
  process.exit(1);
});
