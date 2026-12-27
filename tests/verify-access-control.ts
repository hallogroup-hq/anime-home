import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

process.env.ADMIN_EMAIL = 'pemilik@contoh.test';
process.env.ADMIN_PASSWORD = 'kata-sandi-uji-lokal';
// Kosongkan agar tes tidak pernah menyentuh database atau gateway sungguhan.
process.env.DATABASE_URL = '';
process.env.GOPAY_GATEWAY_API_KEY = '';

const BASE = 'http://localhost:3000';
const json = (url: string, method: string, body: unknown) =>
  new NextRequest(BASE + url, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function main() {
  const { registerAction, loginAction } = await import('../src/lib/actions/authActions');
  const { db } = await import('../src/lib/services/store');
  const orders = await import('../src/app/api/merch/orders/route');
  const qris = await import('../src/app/api/payment/create-qris/route');
  const status = await import('../src/app/api/payment/status/[id]/route');
  const dispatch = await import('../src/app/api/dropship/dispatch/route');
  const sessions = await import('../src/app/api/admin/chat/sessions/route');
  const chat = await import('../src/app/api/chat/messages/route');
  const { createVisitorSessionId } = await import('../src/lib/chatSession');

  console.log('1. Akun');
  for (const email of ['admin@animehome.id', 'owner@animehome.id', 'xadmin@contoh.test']) {
    const res: any = await registerAction({ email, username: 'penyerang', password: 'password-123' });
    assert.equal(res.user?.role, 'user', `${email} harus menjadi pengguna biasa`);
  }
  const taken = await registerAction({ email: 'pemilik@contoh.test', username: 'penyerang', password: 'password-123' });
  assert.equal(taken.success, false, 'Email pemilik tidak bisa didaftarkan publik');
  const wrong = await loginAction({ email: 'pemilik@contoh.test', password: 'salah-sekali' });
  assert.equal(wrong.success, false);
  const owner: any = await loginAction({ email: 'pemilik@contoh.test', password: 'kata-sandi-uji-lokal' });
  assert.equal(owner.user?.role, 'owner', 'Pemilik dari env bisa masuk');

  console.log('2. Endpoint staf menolak tamu');
  assert.equal((await orders.GET(new Request(`${BASE}/api/merch/orders`))).status, 401);
  assert.equal((await orders.PATCH(json('/api/merch/orders', 'PATCH', { orderId: 'x', paymentStatus: 'paid' }))).status, 401);
  assert.equal((await dispatch.POST(json('/api/dropship/dispatch', 'POST', { orderId: 'x' }))).status, 401);
  assert.equal((await sessions.GET()).status, 401);
  assert.equal((await sessions.PATCH(json('/api/admin/chat/sessions', 'PATCH', { sessionId: 'x' }))).status, 401);

  console.log('3. Chat');
  const sid = createVisitorSessionId();
  assert.equal((await chat.GET(new Request(`${BASE}/api/chat/messages?sessionId=session-628123456789`))).status, 403);
  assert.equal((await chat.POST(json('/api/chat/messages', 'POST', { sessionId: sid, sender: 'admin', message: 'palsu' }))).status, 403);
  assert.equal((await chat.POST(json('/api/chat/messages', 'POST', { sessionId: sid, senderName: 'Admin', message: 'halo' }))).status, 200);
  assert.equal(db.getChatMessages(sid)[0].senderName, 'Pengunjung');

  console.log('4. Pesanan dan pembayaran');
  const item = db.getAllMerch()[0];
  const form = { merchId: item.id, customerName: 'Budi', customerContact: '0812', shippingAddress: 'Jl. Uji 1', city: 'Bandung' };
  const create = async (extra = {}) => {
    const res = await orders.POST(json('/api/merch/orders', 'POST', { ...form, ...extra }));
    return { code: res.status, body: await res.json() };
  };
  const made = await create({ totalAmount: 1, paymentStatus: 'paid', costAmount: 0 });
  assert.equal(made.body.order.totalAmount, item.price, 'Harga dari server');
  assert.equal(made.body.order.paymentStatus, 'unpaid', 'Klien tidak bisa membuat pesanan lunas');
  assert.ok(!('profitAmount' in made.body.order) && !('supplierUrl' in made.body.order));
  assert.equal((await create({ quantity: -1 })).code, 400);
  assert.equal((await create({ merchId: 'tidak-ada' })).code, 404);

  const orderId = made.body.order.id;
  const qr = await (await qris.POST(json('/api/payment/create-qris', 'POST', { orderId, amount: 1000 }))).json();
  assert.equal(qr.data.amount, item.price, 'Nominal QRIS mengikuti pesanan');
  const id = qr.data.qris_id;
  const confirm = (qrisId: string, body: object) =>
    status.POST(json(`/api/payment/status/${qrisId}`, 'POST', { orderId, manualConfirmed: true, ...body }), ctx(qrisId));

  assert.equal((await confirm('qris_lain', { paymentProofUrl: 'x' })).status, 404, 'QRIS lain ditolak');
  assert.equal((await confirm(id, { paymentProofUrl: 'javascript:alert(1)' })).status, 400);
  const review = await (await confirm(id, { paymentProofUrl: 'data:image/png;base64,iVBORw0KGgo=' })).json();
  assert.equal(review.paid, false);
  assert.equal(review.status, 'PENDING_REVIEW');
  assert.equal(db.getOrderById(orderId)?.paymentStatus, 'unpaid', 'Bukti transfer tidak melunasi pesanan');

  // Gateway tiruan: pelunasan memakai nominal dan transaksi pesanan, bukan parameter klien.
  process.env.GOPAY_GATEWAY_API_KEY = 'uji';
  process.env.GOPAY_GATEWAY_URL = 'http://gateway.test';
  const realFetch = globalThis.fetch;
  let sent: any;
  globalThis.fetch = (async (_url: any, init: any) => {
    sent = JSON.parse(init.body);
    return Response.json({ success: true, paid: true });
  }) as typeof fetch;
  const url = `/api/payment/status/${id}?order_id=${orderId}&amount=1&trx_id=TRX-CURIAN`;
  const paid = await (await status.GET(new NextRequest(BASE + url), ctx(id))).json();
  globalThis.fetch = realFetch;
  assert.equal(sent.amount, item.price);
  assert.equal(sent.trxId, qr.data.trx_id);
  assert.equal(paid.order.paymentStatus, 'paid', 'Pembayaran sah tetap melunasi pesanan');

  console.log('5. Tidak ada secret di kode');
  const files = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx|mjs)$/.test(e.name) ? [path.join(dir, e.name)] : []);
  for (const f of files('src')) {
    assert.doesNotMatch(
      fs.readFileSync(f, 'utf8'),
      /process\.env\.\w*(?:KEY|SECRET|TOKEN|PASSWORD)\w*\s*(?:\|\||\?\?)\s*['"`]/,
      `${f} memakai secret bawaan`
    );
  }
  console.log('✅ Semua pemeriksaan akses lulus');
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
