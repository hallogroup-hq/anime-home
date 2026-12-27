import { NextResponse } from 'next/server';
import { db } from '@/lib/services/store';
import { denyUnlessRole, ORDER_STAFF_ROLES } from '@/lib/server/apiAuth';
import { checkRateLimit, getClientIp } from '@/lib/server/rateLimit';
import { toCustomerOrder } from '@/lib/server/orderView';

export const dynamic = 'force-dynamic';

const MAX_QUANTITY = 20;
const PAYMENT_STATUSES = ['paid', 'unpaid'];
const SHIPPING_STATUSES = ['pending', 'processing', 'shipped', 'delivered'];

const clean = (value: unknown, max: number) =>
  String(value ?? '').replace(/<[^>]*>/g, '').trim().slice(0, max);

export async function GET(request: Request) {
  const denied = await denyUnlessRole(ORDER_STAFF_ROLES);
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const orderId = searchParams.get('id');

  if (orderId) {
    const order = db.getOrderById(orderId);
    if (!order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }
    return NextResponse.json({ order });
  }

  const orders = db.getOrders();
  return NextResponse.json({ orders });
}

export async function POST(request: Request) {
  try {
    const rl = checkRateLimit(`order_create_${getClientIp(request)}`, 10, 60000);
    if (!rl.allowed) {
      return NextResponse.json({ error: 'Terlalu banyak pesanan. Coba lagi sebentar.' }, { status: 429 });
    }

    const body = await request.json();
    const customerName = clean(body.customerName, 100);
    const customerContact = clean(body.customerContact, 50);
    const shippingAddress = clean(body.shippingAddress, 500);
    const city = clean(body.city, 100) || 'Indonesia';
    const selectedVariant = clean(body.selectedVariant, 50) || 'Standar';

    if (!body.merchId || !customerName || !customerContact || !shippingAddress) {
      return NextResponse.json({ error: 'Data pemesanan tidak lengkap' }, { status: 400 });
    }

    const quantity = Number(body.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      return NextResponse.json({ error: 'Jumlah pesanan tidak valid' }, { status: 400 });
    }

    const merch = db.getMerchById(String(body.merchId));
    if (!merch) {
      return NextResponse.json({ error: 'Produk tidak ditemukan' }, { status: 404 });
    }

    // Harga, modal, dan status bayar selalu ditentukan server, bukan dari klien.
    const totalAmount = merch.price * quantity;
    const costAmount = (merch.costPrice || Math.round(merch.price * 0.5)) * quantity;

    const newOrder = db.createOrder({
      merchId: merch.id,
      merchName: merch.name,
      merchImage: merch.imageUrl,
      animeTitle: merch.animeTitle || 'Anime Home Merch',
      customerName,
      customerContact,
      shippingAddress,
      city,
      selectedVariant,
      quantity,
      totalAmount,
      costAmount,
      profitAmount: totalAmount - costAmount,
      paymentMethod: 'qris',
      paymentStatus: 'unpaid',
      shippingStatus: 'pending',
      trackingNumber: `AH-DROPSHIP-${Math.floor(100000 + Math.random() * 900000)}`,
    });

    db.sendChatMessage({
      sessionId: `session-${customerContact.replace(/[^0-9]/g, '') || Date.now()}`,
      sender: 'admin',
      senderName: 'Anime Home Store (Billing)',
      message: `Halo kak ${customerName}! Tagihan QRIS GoPay untuk pesanan #${newOrder.id.slice(-6)} ("${merch.name}", Varian: ${selectedVariant}) sebesar Rp ${totalAmount.toLocaleString('id-ID')} telah diterbitkan. Silakan selesaikan pembayaran scan QRIS untuk konfirmasi otomatis.`,
      merchRef: {
        id: merch.id,
        name: merch.name,
        imageUrl: merch.imageUrl,
        price: totalAmount,
      },
    });

    return NextResponse.json({
      success: true,
      message: 'Pesanan berhasil dibuat, menunggu pembayaran QRIS.',
      order: toCustomerOrder(newOrder),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const denied = await denyUnlessRole(ORDER_STAFF_ROLES);
  if (denied) return denied;

  try {
    const body = await request.json();
    const { orderId, paymentStatus, shippingStatus, trackingNumber } = body;

    if (!orderId) {
      return NextResponse.json({ error: 'Order ID is required' }, { status: 400 });
    }
    if (paymentStatus !== undefined && !PAYMENT_STATUSES.includes(paymentStatus)) {
      return NextResponse.json({ error: 'Status pembayaran tidak valid' }, { status: 400 });
    }
    if (shippingStatus !== undefined && !SHIPPING_STATUSES.includes(shippingStatus)) {
      return NextResponse.json({ error: 'Status pengiriman tidak valid' }, { status: 400 });
    }

    const updated = db.updateOrderStatus(orderId, {
      paymentStatus,
      shippingStatus,
      trackingNumber: trackingNumber === undefined ? undefined : clean(trackingNumber, 100),
      dropshipStatus: paymentStatus === 'paid' ? 'pending_dispatch' : undefined,
    });

    if (!updated) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    return NextResponse.json({ success: true, order: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
