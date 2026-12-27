import { NextRequest, NextResponse } from 'next/server';
import { requestDynamicQRIS, GOPAY_MERCHANT_INFO } from '@/lib/services/paymentGateway';
import { db } from '@/lib/services/store';
import { checkRateLimit, getClientIp, isAllowedOrigin } from '@/lib/server/rateLimit';

export async function POST(req: NextRequest) {
  try {
    // 1. Origin verification (anti-CSRF)
    if (!isAllowedOrigin(req)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden cross-site request' },
        { status: 403 }
      );
    }

    // 2. Rate limiting (max 15 requests/minute per client IP)
    const ip = getClientIp(req);
    const rl = checkRateLimit(`qris_create_${ip}`, 15, 60000);
    if (!rl.allowed) {
      return NextResponse.json(
        { 
          success: false, 
          error: `Terlalu banyak permintaan pembayaran. Silakan coba lagi dalam ${rl.resetSeconds} detik.` 
        },
        { 
          status: 429,
          headers: {
            'Retry-After': String(rl.resetSeconds),
            'X-RateLimit-Limit': String(rl.limit),
            'X-RateLimit-Remaining': '0',
          }
        }
      );
    }

    const body = await req.json().catch(() => ({}));
    const order = typeof body.orderId === 'string' ? db.getOrderById(body.orderId) : undefined;
    if (!order) {
      return NextResponse.json(
        { success: false, error: 'Pesanan tidak ditemukan. Silakan ulangi pemesanan.' },
        { status: 404 }
      );
    }
    if (order.paymentStatus === 'paid') {
      return NextResponse.json(
        { success: false, error: 'Pesanan ini sudah lunas.' },
        { status: 409 }
      );
    }

    // 3. Nominal selalu diambil dari pesanan, bukan dari klien
    const qrisResult = await requestDynamicQRIS(order.totalAmount, {
      orderId: order.id,
      customerName: order.customerName,
    });

    if (!qrisResult.success) {
      return NextResponse.json(
        { success: false, error: qrisResult.message || 'Gagal membuat QRIS pembayaran' },
        { status: 500 }
      );
    }

    db.attachQrisToOrder(order.id, {
      qrisId: qrisResult.qris_id,
      trxId: qrisResult.trx_id,
      amount: qrisResult.amount,
    });

    return NextResponse.json({
      success: true,
      data: {
        qris_id: qrisResult.qris_id,
        trx_id: qrisResult.trx_id,
        qris_code: qrisResult.qris_code,
        qris_image_url: qrisResult.qris_image_url,
        amount: qrisResult.amount,
        merchant_name: GOPAY_MERCHANT_INFO.merchantName,
        gopay_merchant_id: GOPAY_MERCHANT_INFO.gopayMerchantId,
        nmid: GOPAY_MERCHANT_INFO.nmid,
        city: GOPAY_MERCHANT_INFO.city,
        postal_code: GOPAY_MERCHANT_INFO.postalCode,
        expires_at: qrisResult.expires_at,
      },
    });
  } catch (error: any) {
    console.error('Error creating QRIS:', error);
    return NextResponse.json(
      { success: false, error: 'Terjadi kesalahan sistem saat membuat QRIS' },
      { status: 500 }
    );
  }
}
