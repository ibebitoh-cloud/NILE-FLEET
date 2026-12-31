// One password rule for every place a password is chosen (new account, change
// password, Genset and Transport). Keep the server copy in
// supabase/functions/create-user/index.ts in step with this file.
export const MIN_PASSWORD_LENGTH = 10;
/** Supabase Auth stores bcrypt hashes, which only use the first 72 bytes. */
export const MAX_PASSWORD_BYTES = 72;

export type PasswordIssue = 'length' | 'tooLong' | 'lower' | 'upper' | 'digit' | 'common' | 'personal';

const COMMON = ['password', 'passw0rd', 'qwerty', 'azerty', 'letmein', 'welcome', 'admin', 'nilefleet', '12345', '54321', '11111', '00000', 'abc123', 'iloveyou'];

export function checkPassword(password: string, email = ''): PasswordIssue[] {
  const issues: PasswordIssue[] = [];
  const lower = password.toLowerCase();
  if ([...password].length < MIN_PASSWORD_LENGTH) issues.push('length');
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) issues.push('tooLong');
  if (!/[a-z]/.test(password)) issues.push('lower');
  if (!/[A-Z]/.test(password)) issues.push('upper');
  if (!/[0-9]/.test(password)) issues.push('digit');
  if (COMMON.some(word => lower.includes(word)) || /(.)\1{3,}/.test(lower)) issues.push('common');
  const name = email.split('@')[0].toLowerCase();
  if (name.length >= 4 && lower.includes(name)) issues.push('personal');
  return issues;
}

const TEXT: Record<PasswordIssue, { en: string; ar: string }> = {
  length: { en: `At least ${MIN_PASSWORD_LENGTH} characters`, ar: `${MIN_PASSWORD_LENGTH} أحرف على الأقل` },
  tooLong: { en: 'Shorter than 72 characters', ar: 'أقصر من 72 حرفاً' },
  lower: { en: 'A small letter (a-z)', ar: 'حرف إنجليزي صغير (a-z)' },
  upper: { en: 'A capital letter (A-Z)', ar: 'حرف إنجليزي كبير (A-Z)' },
  digit: { en: 'A number (0-9)', ar: 'رقم (0-9)' },
  common: { en: 'No easy words or patterns like 12345', ar: 'بدون كلمات أو أنماط سهلة مثل 12345' },
  personal: { en: 'Not your email name', ar: 'لا يحتوي على اسم بريدك' },
};
export const issueText = (issue: PasswordIssue, lang: 'en' | 'ar') => TEXT[issue][lang];

/** Random password from the browser's secure generator; always passes checkPassword. */
export function generatePassword(length = 16): string {
  // Look-alike characters (0/O, 1/l/I) are left out so it can be read aloud.
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const limit = 256 - (256 % chars.length);
  for (;;) {
    let out = '';
    while (out.length < length) {
      for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
        if (byte < limit && out.length < length) out += chars[byte % chars.length];
      }
    }
    if (checkPassword(out).length === 0) return out;
  }
}
