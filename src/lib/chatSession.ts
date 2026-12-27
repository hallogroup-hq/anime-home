/**
 * ID sesi chat pengunjung berfungsi sebagai kunci akses ke percakapannya,
 * jadi harus acak penuh dan tidak boleh diturunkan dari nomor telepon atau waktu.
 */
const VISITOR_SESSION_PATTERN = /^session-usr-[0-9a-f]{32}$/;

export function createVisitorSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `session-usr-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function isVisitorSessionId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_SESSION_PATTERN.test(value);
}
