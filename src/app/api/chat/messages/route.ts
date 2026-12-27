import { NextResponse } from 'next/server';
import { db } from '@/lib/services/store';
import { isVisitorSessionId } from '@/lib/chatSession';
import { hasRole, SUPPORT_STAFF_ROLES } from '@/lib/server/apiAuth';
import { checkRateLimit, getClientIp } from '@/lib/server/rateLimit';

export const dynamic = 'force-dynamic';

const accessDenied = () =>
  NextResponse.json({ error: 'Sesi chat tidak valid.' }, { status: 403 });

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sessionId = searchParams.get('sessionId');

  if (!sessionId) {
    return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
  }

  // Sesi pesanan memakai nomor telepon pelanggan, sehingga hanya staf yang boleh membacanya.
  if (!isVisitorSessionId(sessionId) && !(await hasRole(SUPPORT_STAFF_ROLES))) {
    return accessDenied();
  }

  const messages = db.getChatMessages(sessionId);
  return NextResponse.json({ messages });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { sessionId, sender, senderName, message, merchRef } = body;

    if (!sessionId || !message) {
      return NextResponse.json({ error: 'sessionId and message are required' }, { status: 400 });
    }

    const asAdmin = sender === 'admin';
    if (asAdmin) {
      if (!(await hasRole(SUPPORT_STAFF_ROLES))) return accessDenied();
    } else {
      if (!isVisitorSessionId(sessionId)) return accessDenied();
      const rl = checkRateLimit(`chat_send_${getClientIp(request)}`, 20, 60000);
      if (!rl.allowed) {
        return NextResponse.json({ error: 'Terlalu banyak pesan. Coba lagi sebentar.' }, { status: 429 });
      }
    }

    const sanitizedMsg = String(message)
      .replace(/<[^>]*>/g, '')
      .trim()
      .slice(0, 1000);

    if (!sanitizedMsg) {
      return NextResponse.json({ error: 'Pesan tidak boleh kosong' }, { status: 400 });
    }

    const created = db.sendChatMessage({
      sessionId: String(sessionId).slice(0, 100),
      sender: asAdmin ? 'admin' : 'customer',
      // Nama pengunjung tidak diambil dari klien agar tidak bisa menyamar sebagai staf.
      senderName: asAdmin ? String(senderName || 'Anime Home Support').slice(0, 50) : 'Pengunjung',
      message: sanitizedMsg,
      merchRef,
    });

    return NextResponse.json({ success: true, message: created });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
