import { NextRequest, NextResponse } from 'next/server';
import { verifyQRISStatus } from '@/lib/services/paymentGateway';
import { db } from '@/lib/services/store';
import { checkRateLimit, getClientIp, isAllowedOrigin } from '@/lib/server/rateLimit';
import { toCustomerOrder } from '@/lib/server/orderView';
import { MerchOrder } from '@/types';

export const dynamic = 'force-dynamic';

const PROOF_PATTERN = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_PROOF_LENGTH = 7 * 1024 * 1024; // Berkas 5 MB setelah base64

function rejectRequest(req: NextRequest): NextResponse | null {
  if (!isAllowedOrigin(req)) {
    return NextResponse.json(
      { success: false, error: 'Forbidden cross-site request' },
      { status: 403 }
    );
  }

  // Polling max 40 checks/minute per IP
  const rl = checkRateLimit(`qris_status_${getClientIp(req)}`, 40, 60000);
  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: 'Terlalu sering memeriksa status pembayaran. Mohon tunggu.' },
      { status: 429 }
    );
  }
  return null;
}

/** Pesanan hanya cocok bila QRIS di URL memang diterbitkan untuk pesanan itu. */
function findOrderForQris(orderId: unknown, qrisId: string): MerchOrder | undefined {
  if (typeof orderId !== 'string' || !orderId) return undefined;
  const order = db.getOrderById(orderId);
  return order?.qrisId && order.qrisId === qrisId ? order : undefined;
}

const orderNotFound = () =>
  NextResponse.json(
    { success: false, paid: false, error: 'Pesanan untuk QRIS ini tidak ditemukan.' },
    { status: 404 }
  );

/** Memeriksa mutasi dengan nominal dan transaksi milik pesanan, bukan nilai dari klien. */
async function settleOrder(order: MerchOrder): Promise<boolean> {
  if (order.paymentStatus === 'paid') return true;

  const result = await verifyQRISStatus(
    order.qrisId!,
    order.qrisTrxId,
    order.qrisAmount,
    order.createdAt
  );
  if (!result.paid) return false;

  // Polling lain bisa saja sudah melunasi pesanan ini selama menunggu gateway.
  if ((order.paymentStatus as string) === 'paid') return true;

  db.updateOrderStatus(order.id, { paymentStatus: 'paid', dropshipStatus: 'pending_dispatch' });
  db.sendChatMessage({
    sessionId: `session-${order.customerContact.replace(/[^0-9]/g, '') || Date.now()}`,
    sender: 'admin',
    senderName: 'Anime Home Store (GoPay Gateway)',
    message: `PEMBAYARAN DITERIMA: Transaksi GoPay Merchant #${order.id.slice(-6)} sebesar Rp ${order.totalAmount.toLocaleString('id-ID')} telah BERHASIL diverifikasi lunas. Tim gudang kami sedang memproses packing pesanan.`,
    merchRef: {
      id: order.merchId,
      name: order.merchName,
      imageUrl: order.merchImage,
      price: order.totalAmount,
    },
  });
  return true;
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const rejected = rejectRequest(req);
    if (rejected) return rejected;

    const { id: qrisId } = await context.params;
    const order = findOrderForQris(new URL(req.url).searchParams.get('order_id'), qrisId);
    if (!order) return orderNotFound();

    const paid = await settleOrder(order);
    return NextResponse.json({
      success: true,
      paid,
      status: paid ? 'PAID' : 'PENDING',
      order: paid ? toCustomerOrder(order) : undefined,
    });
  } catch (error: any) {
    console.error('Error verifying payment status:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal memverifikasi status pembayaran' },
      { status: 500 }
    );
  }
}

// Pembeli mengirim bukti transfer. Bukti hanya disimpan; pelunasan diputuskan gateway atau staf.
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const rejected = rejectRequest(req);
    if (rejected) return rejected;

    const { id: qrisId } = await context.params;
    const body = await req.json().catch(() => ({}));
    const order = findOrderForQris(body.orderId, qrisId);
    if (!order) return orderNotFound();

    if (await settleOrder(order)) {
      return NextResponse.json({
        success: true,
        paid: true,
        status: 'PAID',
        order: toCustomerOrder(order),
      });
    }

    const proof = body.paymentProofUrl;
    if (typeof proof !== 'string' || proof.length > MAX_PROOF_LENGTH || !PROOF_PATTERN.test(proof)) {
      return NextResponse.json(
        { success: false, error: 'Silakan unggah screenshot bukti transfer (PNG, JPG, atau WebP, maks. 5 MB).' },
        { status: 400 }
      );
    }

    db.updateOrderStatus(order.id, { paymentProofUrl: proof });

    return NextResponse.json({
      success: true,
      paid: false,
      status: 'PENDING_REVIEW',
      message: 'Bukti transfer diterima. Admin akan memeriksanya sebelum pesanan diproses.',
    });
  } catch (error: any) {
    console.error('Error confirming payment:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal memproses konfirmasi pembayaran' },
      { status: 500 }
    );
  }
}
