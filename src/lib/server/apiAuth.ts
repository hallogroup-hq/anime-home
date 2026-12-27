import { NextResponse } from 'next/server';
import { getCurrentUser, type UserRole } from '@/lib/actions/authActions';

/** Peran yang boleh melihat data pelanggan dan mengubah pesanan. */
export const ORDER_STAFF_ROLES: UserRole[] = ['owner', 'admin', 'operator'];

/** Peran yang boleh membaca dan membalas chat pelanggan. */
export const SUPPORT_STAFF_ROLES: UserRole[] = ['owner', 'admin', 'operator', 'moderator'];

export async function hasRole(allowedRoles: UserRole[]): Promise<boolean> {
  const user = await getCurrentUser();
  return Boolean(user && allowedRoles.includes(user.role));
}

/** Mengembalikan response penolakan, atau null jika sesi pemanggil berhak. */
export async function denyUnlessRole(allowedRoles: UserRole[]): Promise<NextResponse | null> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ success: false, error: 'Harus masuk sebagai staf.' }, { status: 401 });
  }
  if (!allowedRoles.includes(user.role)) {
    return NextResponse.json({ success: false, error: 'Akun Anda tidak memiliki izin.' }, { status: 403 });
  }
  return null;
}
