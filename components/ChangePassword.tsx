import React, { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { changeOwnPassword, ChangePasswordError } from '../services/changePassword';
import { checkPassword, issueText, PasswordIssue } from '../services/passwordPolicy';

/** Screens open the dialog with this event; App owns the dialog itself. */
export const OPEN_CHANGE_PASSWORD = 'nf-change-password';

interface Props {
  client: SupabaseClient;
  email: string;
  lang: 'en' | 'ar';
  /** The user just signed in with a password that is too weak. */
  weak?: boolean;
  onClose: () => void;
}

const RULES: PasswordIssue[] = ['length', 'lower', 'upper', 'digit', 'common', 'personal'];

const ERRORS: Record<ChangePasswordError, { en: string; ar: string }> = {
  WRONG_CURRENT: { en: 'The current password is wrong.', ar: 'كلمة المرور الحالية غير صحيحة.' },
  WEAK: { en: 'The new password is too weak or has appeared in a known leak. Choose another one.', ar: 'كلمة المرور الجديدة ضعيفة أو ظهرت في تسريب معروف. اختر كلمة أخرى.' },
  SAME: { en: 'The new password must be different from the current one.', ar: 'يجب أن تختلف كلمة المرور الجديدة عن الحالية.' },
  RATE_LIMIT: { en: 'Too many attempts. Wait a few minutes and try again.', ar: 'محاولات كثيرة. انتظر بضع دقائق ثم حاول مرة أخرى.' },
  NO_SESSION: { en: 'Your session has ended. Sign in again.', ar: 'انتهت جلستك. سجّل الدخول مرة أخرى.' },
  FAILED: { en: 'The password was not changed.', ar: 'لم يتم تغيير كلمة المرور.' },
};

const ChangePassword: React.FC<Props> = ({ client, email, lang, weak, onClose }) => {
  const isAr = lang === 'ar';
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<null | { othersSignedOut: boolean }>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const issues = checkPassword(next, email);
  const mismatch = repeat.length > 0 && repeat !== next;
  const ready = current && next && !issues.length && repeat === next && !busy;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true); setError('');
    try {
      const res = await changeOwnPassword(client, current, next);
      if (res.ok === true) setDone({ othersSignedOut: res.othersSignedOut });
      else setError(ERRORS[res.error][lang] + (res.detail ? ` (${res.detail})` : ''));
    } catch {
      setError(ERRORS.FAILED[lang]);
    } finally {
      setBusy(false);
    }
  };

  const field = 'mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900 outline-none focus:border-[#C2A378] focus:ring-2 focus:ring-[#C2A378]/25';
  const label = 'block text-xs font-bold text-slate-600';
  const type = show ? 'text' : 'password';

  return (
    <div className="fixed inset-0 z-[600] flex items-center justify-center overflow-y-auto bg-black/70 p-4 backdrop-blur-sm" dir={isAr ? 'rtl' : 'ltr'}>
      <div role="dialog" aria-modal="true" aria-labelledby="nf-pw-title" className="my-auto w-full max-w-md rounded-3xl p-6 text-start shadow-2xl sm:p-8" style={{ background: '#ffffff', color: '#0f172a' }}>
        {/* The app themes restyle disabled buttons; keep Save readable in all of them. */}
        <style>{'button.nf-pw-save{background:#17324d!important;color:#fff!important}button.nf-pw-save:disabled{background:#e2e8f0!important;color:#64748b!important;opacity:1!important}'}</style>
        <h2 id="nf-pw-title" className="text-xl font-black" style={{ color: '#17324d' }}>{isAr ? 'تغيير كلمة المرور' : 'Change password'}</h2>
        {done ? (
          <>
            <p role="status" className="mt-3 text-sm leading-6 text-slate-600">
              {isAr ? 'تم تغيير كلمة المرور.' : 'Your password was changed.'}{' '}
              {done.othersSignedOut
                ? (isAr ? 'سيُطلب تسجيل الدخول مجدداً على أي جهاز آخر.' : 'Any other device will have to sign in again.')
                : (isAr ? 'تعذر تسجيل الخروج من الأجهزة الأخرى.' : 'Other devices could not be signed out.')}
            </p>
            <button type="button" autoFocus onClick={onClose} className="mt-6 w-full rounded-xl bg-[#17324d] py-3.5 text-sm font-black text-white">{isAr ? 'تم' : 'Done'}</button>
          </>
        ) : (
          <form onSubmit={submit} className="mt-3">
            {weak && <p className="mb-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-bold leading-5 text-amber-900">
              {isAr ? 'كلمة مرورك الحالية سهلة التخمين. يرجى اختيار كلمة أقوى الآن.' : 'Your current password is easy to guess. Please choose a stronger one now.'}
            </p>}
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <label className={label}>{isAr ? 'كلمة المرور الحالية' : 'Current password'}
              <input autoFocus required type={type} autoComplete="current-password" dir="ltr" className={field} value={current} onChange={e => setCurrent(e.target.value)} /></label>
            <label className={`${label} mt-4`}>{isAr ? 'كلمة المرور الجديدة' : 'New password'}
              <input required type={type} autoComplete="new-password" dir="ltr" aria-describedby="nf-pw-rules" className={field} value={next} onChange={e => setNext(e.target.value)} /></label>
            <ul id="nf-pw-rules" className="mt-3 grid grid-cols-1 gap-x-3 gap-y-1 text-[11px] font-semibold sm:grid-cols-2">
              {(issues.includes('tooLong') ? [...RULES, 'tooLong' as const] : RULES).map(rule => {
                const ok = next.length > 0 && !issues.includes(rule);
                return <li key={rule} className={ok ? 'text-emerald-700' : 'text-slate-500'}><span aria-hidden="true">{ok ? '✓' : '○'}</span> {issueText(rule, lang)}</li>;
              })}
            </ul>
            <label className={`${label} mt-4`}>{isAr ? 'أعد كتابة كلمة المرور الجديدة' : 'Repeat new password'}
              <input required type={type} autoComplete="new-password" dir="ltr" aria-invalid={mismatch} className={field} value={repeat} onChange={e => setRepeat(e.target.value)} /></label>
            {mismatch && <p className="mt-2 text-xs font-bold text-red-700">{isAr ? 'كلمتا المرور غير متطابقتين.' : 'The two passwords do not match.'}</p>}
            <label className="mt-4 flex items-center gap-2 text-xs font-bold text-slate-600"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} />{isAr ? 'إظهار كلمات المرور' : 'Show passwords'}</label>
            {error && <p role="alert" className="mt-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-xs font-bold text-red-800">{error}</p>}
            <div className="mt-6 flex gap-3">
              <button type="button" onClick={onClose} disabled={busy} className="flex-1 rounded-xl border border-slate-300 py-3.5 text-sm font-black text-slate-700 disabled:opacity-50">{weak ? (isAr ? 'لاحقاً' : 'Later') : (isAr ? 'إلغاء' : 'Cancel')}</button>
              <button type="submit" disabled={!ready} className="nf-pw-save flex-1 rounded-xl py-3.5 text-sm font-black">{busy ? (isAr ? 'جارٍ الحفظ…' : 'Saving…') : (isAr ? 'حفظ' : 'Save')}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default ChangePassword;
