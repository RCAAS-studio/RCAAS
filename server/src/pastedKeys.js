/**
 * Keys pasted once into someone else's page (embed codes, booking-engine conversion pixels) are
 * HMACs of a server secret. Rotating that secret would break every one of them, so the old secret
 * can stay in `<NAME>_PREVIOUS`: new keys use the current one, both are accepted.
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const hmacKey = (secret, text) => createHmac('sha256', secret).update(text).digest('base64url').slice(0, 24);

/** Does `key` match `text` under any of `secrets` (falsy ones skipped)? Constant time per secret. */
export function keyMatches(key, text, secrets) {
  const got = Buffer.from(String(key ?? ''));
  return secrets.filter(Boolean).some((s) => {
    const want = Buffer.from(hmacKey(s, text));
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
