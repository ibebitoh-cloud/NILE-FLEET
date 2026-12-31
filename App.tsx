
import React, { lazy, Suspense, useState, createContext, useContext, useEffect, useMemo, useCallback, useRef } from 'react';
import DaliLoader from './components/DaliLoader';
import Layout from './components/Layout';
import { User, UserRole } from './types';
import { db } from './services/supabaseDb';
import { supabase } from './services/supabaseClient';
import ChangePassword, { OPEN_CHANGE_PASSWORD } from './components/ChangePassword';
import { checkPassword } from './services/passwordPolicy';
import { loginWithPassword, logout as supabaseLogout, getCurrentSessionUser } from './services/authService';
import { discoveryQueue, registerDynamicTranslations, translateUiText } from './translations';
import { translateBusinessEntities, getSafeApiKey } from './services/aiService';

const lazyWithChunkRecovery = <T extends React.ComponentType<any>>(loader: () => Promise<{ default: T }>) =>
  lazy(async () => {
    try {
      return await loader();
    } catch (error) {
      // Cloudflare Pages can briefly serve an older HTML shell whose hashed
      // lazy chunk was removed by a newer deployment. Reload once so the
      // browser gets the current asset manifest instead of leaving the app
      // stuck on "Failed to fetch dynamically imported module".
      const key = 'nilefleet_chunk_recovery';
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        window.location.reload();
        await new Promise<never>(() => {});
      }
      sessionStorage.removeItem(key);
      throw error;
    }
  });

const Login = lazyWithChunkRecovery(() => import('./screens/Login'));
const CompanyHome = lazyWithChunkRecovery(() => import('./screens/CompanyHomeV4'));
const Dashboard = lazyWithChunkRecovery(() => import('./screens/Dashboard'));
const Operations = lazyWithChunkRecovery(() => import('./screens/Operations'));
const StockManagement = lazyWithChunkRecovery(() => import('./screens/StockManagement'));
const Reservations = lazyWithChunkRecovery(() => import('./screens/Reservations'));
const DailyDispatchPlan = lazyWithChunkRecovery(() => import('./screens/DailyDispatchPlan'));
const Customers = lazyWithChunkRecovery(() => import('./screens/Customers'));
const CustomerPrices = lazyWithChunkRecovery(() => import('./screens/CustomerPrices'));
const Financials = lazyWithChunkRecovery(() => import('./screens/Financials'));
const HistoryLog = lazyWithChunkRecovery(() => import('./screens/HistoryLog'));
const Intelligence = lazyWithChunkRecovery(() => import('./screens/Intelligence'));
const Reports = lazyWithChunkRecovery(() => import('./screens/Reports'));
const CustomerPortal = lazyWithChunkRecovery(() => import('./screens/CustomerPortal'));
const MasterView = lazyWithChunkRecovery(() => import('./screens/MasterView'));
const Analytics = lazyWithChunkRecovery(() => import('./screens/Analytics'));
const UserSettings = lazyWithChunkRecovery(() => import('./screens/UserSettings'));
const PortGateControl = lazyWithChunkRecovery(() => import('./screens/PortGateControl'));
const UserMgmt = lazyWithChunkRecovery(() => import('./screens/UserMgmt'));
const CustomerService = lazyWithChunkRecovery(() => import('./screens/CustomerService'));
const BookingInvoices = lazyWithChunkRecovery(() => import('./screens/BookingInvoices'));
const InvoiceMaker = lazyWithChunkRecovery(() => import('./invoice-maker/InvoiceMakerApp'));
const DaliKnowledgeCenter = lazyWithChunkRecovery(() => import('./screens/DaliKnowledgeCenter'));
const Organization = lazyWithChunkRecovery(() => import('./screens/Organization'));
const Notifications = lazyWithChunkRecovery(() => import('./screens/Notifications'));
type Language = 'en' | 'ar';
const getDefaultAllowedScreens = (role: UserRole): string[] => {
  if (role === UserRole.ADMIN) return ['dali-knowledge', 'dashboard', 'analytics', 'master-view', 'port-gate', 'operations', 'booking-invoices', 'invoice-maker', 'financials', 'intelligence', 'reports', 'stock', 'reservations', 'daily-dispatch', 'customers', 'user-mgmt', 'organization', 'customer-prices', 'financials', 'support', 'notifications', 'system-log', 'user-settings'];
  if (role === UserRole.MANAGER) return ['dali-knowledge', 'dashboard', 'master-view', 'operations', 'stock', 'reservations', 'daily-dispatch', 'customers', 'customer-prices', 'booking-invoices', 'invoice-maker', 'financials', 'intelligence', 'reports', 'notifications', 'system-log', 'support', 'user-settings', 'organization'];
  if (role === UserRole.VIEWER) return ['dali-knowledge', 'dashboard', 'master-view', 'reports', 'intelligence', 'notifications', 'support', 'system-log'];
  if (role === UserRole.GATE_OPERATOR) return ['port-gate', 'notifications', 'support', 'user-settings'];
  return ['cust-reservations', 'cust-invoices', 'notifications', 'support', 'user-settings'];
};

const getUserMemoryKey = (userId: string) => `nilefleet_user_memory_${userId}`;

const getRememberedScreen = (u: User): string | null => {
  try {
    const raw = localStorage.getItem(getUserMemoryKey(u.id));
    if (!raw) return null;
    const memory = JSON.parse(raw);
    const screen = typeof memory?.lastScreen === 'string' ? memory.lastScreen : null;
    if (!screen) return null;
    const allowed = new Set(
      Array.isArray(u.allowedScreens) ? u.allowedScreens : getDefaultAllowedScreens(u.role)
    );
    if (u.role === UserRole.ADMIN || u.role === UserRole.MANAGER) allowed.add('financials');
    if (u.role === UserRole.CUSTOMER) return ['cust-reservations', 'cust-invoices', 'notifications', 'support'].includes(screen) ? screen : null;
    return allowed.has(screen) ? screen : null;
  } catch {
    return null;
  }
};

const rememberUserScreen = (u: User, screen: string) => {
  try {
    const key = getUserMemoryKey(u.id);
    const current = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...current, lastScreen: screen }));
  } catch {}
};

export type ThemeMode = 'day' | 'night' | 'steel' | 'ocean' | 'graphite' | 'light';

interface LanguageContextType {
  lang: Language;
  setLang: (l: Language) => void;
}
export const LanguageContext = createContext<LanguageContextType>({ lang: 'en', setLang: () => {} });

interface ThemeContextType {
  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  scale: number;
  setScale: (s: number) => void;
  isMuted: boolean;
  setIsMuted: (m: boolean) => void;
  isDark: boolean;
  updateCustomTheme: (colors: {
    bg: string;
    text: string;
    textSec: string;
    card: string;
    accent: string;
    border: string;
    input: string;
    isDark: boolean;
    rowBg?: string;
    railBg?: string;
  }) => void;
}
export const ThemeContext = createContext<ThemeContextType>({ 
  theme: 'day', 
  setTheme: () => {},
  scale: 0.85,
  setScale: () => {},
  isMuted: false,
  setIsMuted: () => {},
  isDark: false,
  updateCustomTheme: () => {}
});

const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [welcomeUserName, setWelcomeUserName] = useState('');
  const [showCompanyHome, setShowCompanyHome] = useState(true);
  const [authChecked, setAuthChecked] = useState(false);
  const [appDataReady, setAppDataReady] = useState(false);
  const loggingInRef = useRef(false);
  const [passwordDialog, setPasswordDialog] = useState<null | 'open' | 'weak'>(null);
  useEffect(() => {
    const open = () => setPasswordDialog('open');
    window.addEventListener(OPEN_CHANGE_PASSWORD, open);
    return () => window.removeEventListener(OPEN_CHANGE_PASSWORD, open);
  }, []);
  const closePasswordDialog = useCallback(() => setPasswordDialog(null), []);
  const restoreRememberedScreenRef = useRef(false);
  // Signed-in users can open the public homepage without signing out. Kept in
  // sessionStorage so a refresh (or coming back from #transport) stays there.
  const [viewingHome, setViewingHome] = useState(() => sessionStorage.getItem('nf_view_home') === '1');
  const viewingHomeRef = useRef(viewingHome);
  
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('theme');
    const allowed: ThemeMode[] = ['day', 'night', 'steel', 'ocean', 'graphite', 'light'];
    // White is the house theme (2026-11). Everyone moves to it once; after that
    // a person can still switch to dark with the moon button and it sticks.
    if (localStorage.getItem('nf_white_theme_v1') !== '1') {
      localStorage.setItem('nf_white_theme_v1', '1');
      return 'day';
    }
    return allowed.includes(saved as ThemeMode) ? saved as ThemeMode : 'day';
  });

  const [scale, setScale] = useState<number>(() => {
    const saved = localStorage.getItem('app_scale');
    return saved ? parseFloat(saved) : 0.85;
  });

  const [isMuted, setIsMuted] = useState<boolean>(() => {
    return localStorage.getItem('app_muted') === 'true';
  });

  // Legacy custom-theme storage is intentionally ignored: the application now has exactly two modes.

  const [activeScreen, setActiveScreen] = useState<string>(() => {
    const fromHash = window.location.hash.slice(1).split('?')[0];
    // If there is no hash (e.g. after a logout redirect cleared it), fall back
    // to the last screen the user was on so they land where they left off.
    return fromHash || localStorage.getItem('nf_last_screen') || 'dashboard';
  });
  const [openScreens, setOpenScreens] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem('openScreens') || '[]');
      const current = window.location.hash.slice(1).split('?')[0];
      return Array.from(new Set([...(Array.isArray(saved) ? saved.filter((screen): screen is string => typeof screen === 'string') : []), current || 'dashboard']));
    } catch {
      return [window.location.hash.slice(1).split('?')[0] || 'dashboard'];
    }
  });
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // Mobile performance: keep only the active screen mounted. Hidden desktop tabs can be expensive on phones.
  const [isMobileViewport, setIsMobileViewport] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsMobileViewport(media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, []);
  // All screens read business data from the shared SupabaseDB cache. Bump this
  // version whenever that cache changes so mounted screens (including hidden
  // tabs) re-render from the same current source of truth.
  const [dataVersion, setDataVersion] = useState(0);
  useEffect(() => {
    const refreshAllScreens = () => setDataVersion(v => v + 1);
    window.addEventListener('db-change', refreshAllScreens);
    window.addEventListener('db-undo-success', refreshAllScreens);
    return () => {
      window.removeEventListener('db-change', refreshAllScreens);
      window.removeEventListener('db-undo-success', refreshAllScreens);
    };
  }, []);
  const [lang, setLang] = useState<Language>(() => {
    const saved = localStorage.getItem('app_lang');
    return (saved === 'ar' || saved === 'en') ? saved : 'en';
  });
  const languageContextValue = useMemo(() => ({ lang, setLang }), [lang]);

  useEffect(() => {
    localStorage.setItem('app_lang', lang);
  }, [lang]);

  const isDark = theme === 'night' || theme === 'steel' || theme === 'ocean' || theme === 'graphite';

  const updateCustomTheme = useCallback((_colors: {
    bg: string; text: string; textSec: string; card: string; accent: string;
    border: string; input: string; isDark: boolean; rowBg?: string; railBg?: string;
  }) => {
    // Legacy compatibility API. Custom visual themes are no longer supported.
  }, []);

  const themeContextValue = useMemo(() => ({
    theme, setTheme, scale, setScale, isMuted, setIsMuted, isDark, updateCustomTheme
  }), [theme, scale, isMuted, isDark, updateCustomTheme]);

  useEffect(() => {
    const themeClasses = ['theme-day', 'theme-night', 'theme-steel', 'theme-ocean', 'theme-graphite', 'theme-light'];
    document.body.classList.remove(...themeClasses);
    document.body.classList.add(isDark ? 'theme-night' : 'theme-day', `theme-${theme}`);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
    localStorage.setItem('theme', theme);
  }, [theme, isDark]);

  useEffect(() => {
    document.documentElement.style.setProperty('--app-scale', String(scale));
    localStorage.setItem('app_scale', String(scale));
  }, [scale]);

  // System-wide Arabic typography: preserve shaping, RTL flow, and LTR identifiers.
  useEffect(() => {
    const arabicPattern = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH']);

    const applyArabicTypography = (element: HTMLElement) => {
      if (skipTags.has(element.tagName)) return;
      const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? element.value
        : element.textContent || '';
      const hasArabic = arabicPattern.test(value);
      const wasArabic = element.classList.contains('nf-arabic-text');
      // Only touch the DOM when something changes; rewriting identical
      // attributes on every render forces extra style work on big tables.
      if (hasArabic) {
        const hasLatin = /[A-Za-z]/.test(value);
        if (!wasArabic) element.classList.add('nf-arabic-text');
        if (element.getAttribute('lang') !== 'ar') element.setAttribute('lang', 'ar');
        if (element.getAttribute('dir') !== (hasLatin ? 'auto' : 'rtl')) element.setAttribute('dir', hasLatin ? 'auto' : 'rtl');
      } else if (wasArabic) {
        element.classList.remove('nf-arabic-text');
        element.removeAttribute('lang');
        element.removeAttribute('dir');
      }
    };

    const scan = (root: Node = document.body) => {
      if (!(root instanceof Element) && !(root instanceof Document) && !(root instanceof DocumentFragment)) return;
      if (root instanceof HTMLElement && (root.matches('input, textarea') || root.childElementCount === 0)) applyArabicTypography(root);
      root.querySelectorAll?.('input, textarea, [data-arabic]').forEach(node => {
        if (node instanceof HTMLElement) applyArabicTypography(node);
      });
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const parent = node.parentElement;
        if (!parent || skipTags.has(parent.tagName)) continue;
        if (parent.children.length === 0) applyArabicTypography(parent);
      }
    };

    scan();
    // Collect changes and handle them once per frame instead of on every
    // mutation, so typing or a table re-render doesn't rescan synchronously.
    let pending: MutationRecord[] = [];
    let frame = 0;
    const flush = () => {
      frame = 0;
      const mutations = pending;
      pending = [];
      observer.disconnect();
      for (const mutation of mutations) {
        if (mutation.type === 'characterData' && mutation.target.parentElement) applyArabicTypography(mutation.target.parentElement);
        mutation.addedNodes.forEach(node => {
          if (!node.isConnected) return;
          if (node.nodeType === Node.ELEMENT_NODE) scan(node);
          else if (node.nodeType === Node.TEXT_NODE && node.parentElement) applyArabicTypography(node.parentElement);
        });
      }
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    };
    const observer = new MutationObserver(mutations => {
      pending.push(...mutations);
      if (!frame) frame = requestAnimationFrame(flush);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    const handleInput = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) applyArabicTypography(target);
    };
    document.addEventListener('input', handleInput, true);
    document.addEventListener('change', handleInput, true);
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('input', handleInput, true);
      document.removeEventListener('change', handleInput, true);
    };
  }, [lang]);

  // Authentication is authoritative. localStorage is only a UI cache and is never
  // treated as proof of identity or authorization.
  useEffect(() => {
    let cancelled = false;

    const applySessionUser = async () => {
      const sessionUser = await getCurrentSessionUser().catch(err => {
        console.error('Failed to verify Supabase session:', err);
        return null;
      });
      if (cancelled) return;

      if (sessionUser) {
        setShowCompanyHome(false);
        setUser(sessionUser);
        localStorage.setItem('user', JSON.stringify(sessionUser));

        // Load protected business data only after authentication succeeds.
        await db.loadAll().catch(err => console.error('Failed to load data from Supabase:', err));
        if (!cancelled) setAppDataReady(true);

        if (sessionUser.revoked) {
          await supabaseLogout();
          setUser(null);
          localStorage.removeItem('user');
        } else {
          const rememberedScreen = getRememberedScreen(sessionUser);
          setActiveScreen(
            rememberedScreen ||
            (sessionUser.role === UserRole.GATE_OPERATOR
              ? 'port-gate'
              : sessionUser.role === UserRole.CUSTOMER
                ? 'cust-reservations'
                : 'dashboard')
          );
        }
      } else {
        setUser(null);
        localStorage.removeItem('user');
      }

      if (!cancelled) setAuthChecked(true);
    };

    applySessionUser();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'INITIAL_SESSION') return;
      // While the login screen is verifying/celebrating, don't open the app early.
      if (loggingInRef.current && event !== 'SIGNED_OUT') return;

      window.setTimeout(async () => {
        if (cancelled) return;

        if (event === 'SIGNED_OUT') {
          await db.resetSessionCache();
          setUser(null);
          localStorage.removeItem('user');
          setAuthChecked(true);
          return;
        }

        applySessionUser();
      }, 0);
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  // Deep links use the current screen key in the URL. All screens remain
  // behind the auth gate below, including direct navigation and refreshes.
  useEffect(() => {
    const allScreens = new Set([
      'dali-knowledge', 'dashboard', 'analytics', 'master-view', 'operations', 'port-gate',
      'booking-invoices', 'invoice-maker', 'intelligence', 'reports', 'stock', 'reservations', 'daily-dispatch',
      'customers', 'user-mgmt', 'organization', 'customer-prices', 'support',
      'notifications', 'system-log', 'user-settings', 'cust-reservations',
      'cust-invoices'
    ]);
    const role = user?.role || UserRole.CUSTOMER;
    const roleScreens = getDefaultAllowedScreens(role);
    const homeScreen = roleScreens.includes('dashboard') ? 'dashboard' : roleScreens.includes('port-gate') ? 'port-gate' : 'cust-reservations';
    const permittedScreens = user?.role === UserRole.CUSTOMER
      ? new Set(['cust-reservations', 'cust-invoices', 'notifications', 'support'])
      : new Set(
          (Array.isArray(user?.allowedScreens) ? user.allowedScreens : roleScreens)
            .filter(screen => allScreens.has(screen))
            .concat(
              user?.role === UserRole.ADMIN || user?.role === UserRole.MANAGER
                ? ['financials', 'daily-dispatch']
                : []
            )
        );
    const syncFromUrl = () => {
      const rawHash = window.location.hash.slice(1).split('?')[0];
      // When the hash is empty (cleared during logout / login redirect), try
      // restoring the last screen the user visited instead of forcing them to
      // dashboard — this is the remembered-screen race fix.
      const screen = rawHash || (user ? localStorage.getItem('nf_last_screen') || homeScreen : homeScreen);
      if (!user) return;
      // Homepage anchors (#quote, #operations…) are not app screens.
      if (viewingHomeRef.current) return;
      const rememberedScreen = getRememberedScreen(user);
      const shouldRestoreRemembered = restoreRememberedScreenRef.current;
      const destination = shouldRestoreRemembered && rememberedScreen && permittedScreens.has(rememberedScreen)
        ? rememberedScreen
        : permittedScreens.has(screen)
          ? screen
          : rememberedScreen && permittedScreens.has(rememberedScreen)
            ? rememberedScreen
            : permittedScreens.has(homeScreen)
              ? homeScreen
              : permittedScreens.values().next().value || 'no-access';
      if (shouldRestoreRemembered) restoreRememberedScreenRef.current = false;
      if (destination === 'no-access') {
        if (window.location.hash) window.location.hash = '';
      } else if (rawHash !== destination) {
        window.location.hash = destination;
      }
      localStorage.setItem('nf_last_screen', destination);
      setActiveScreen(destination);
      setOpenScreens(current => {
        const permittedOpen = current.filter(openScreen => permittedScreens.has(openScreen));
        if (destination === 'no-access' || permittedOpen.includes(destination)) return permittedOpen;
        return [...permittedOpen, destination];
      });
    };
    window.addEventListener('hashchange', syncFromUrl);
    if (user) syncFromUrl();
    return () => window.removeEventListener('hashchange', syncFromUrl);
  }, [user]);

  /**
   * AI LINGUISTIC OBSERVER
   * Automatically monitors the UI for untranslated text andConsults Gemini
   */
  useEffect(() => {
    if (lang !== 'ar' || !getSafeApiKey() || user?.role === UserRole.CUSTOMER) return;

    let isProcessing = false;
    const observer = setInterval(async () => {
      if (isProcessing || discoveryQueue.size === 0) return;
      
      isProcessing = true;
      const wordsToTranslate = Array.from(discoveryQueue).slice(0, 10);
      discoveryQueue.clear(); // Clear so we don't double process

      try {
        console.debug("AI Translation Observer: Encountered new entities...", wordsToTranslate);
        const mappings = await translateBusinessEntities(wordsToTranslate);
        if (mappings && Object.keys(mappings).length > 0) {
          registerDynamicTranslations(mappings);
        }
      } catch (err) {
        console.error("Linguistic Node Failed:", err);
      } finally {
        isProcessing = false;
      }
    }, 5000);

    return () => clearInterval(observer);
  }, [lang, user?.role]);

  // GLOBAL UI TRANSLATION FALLBACK.
  // Keep hard-coded labels translated as lazy screens and dialogs are mounted.
  useEffect(() => {
    if (lang !== 'ar') return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let running = false;
    const translationTimers = new Set<ReturnType<typeof setTimeout>>();
    const translatedTexts = new Map<Text, { original: string; translated: string }>();
    const translatedAttributes = new Map<HTMLElement, Map<string, { original: string; translated: string }>>();

    const shouldSkip = (element: HTMLElement | null) => {
      if (!element) return true;
      if (element.closest('script,style,code,pre,[data-no-translate]')) return true;
      return false;
    };

    const translateTextNode = (text: Text) => {
      const parent = text.parentElement;
      if (shouldSkip(parent) || parent?.closest('textarea,input')) return;
      const current = text.nodeValue || '';
      const previous = translatedTexts.get(text);
      if (previous?.translated === current) return;
      const original = current;
      const translated = translateUiText(original, 'ar');
      if (translated !== original) {
        translatedTexts.set(text, { original, translated });
        text.nodeValue = translated;
      } else {
        translatedTexts.delete(text);
      }
    };

    const translateAttributes = (element: HTMLElement) => {
      if (shouldSkip(element)) return;
      const attributes = translatedAttributes.get(element) || new Map<string, { original: string; translated: string }>();
      for (const name of ['placeholder', 'title', 'aria-label']) {
        const current = element.getAttribute(name);
        if (!current) continue;
        const previous = attributes.get(name);
        if (previous?.translated === current) continue;
        const translated = translateUiText(current, 'ar');
        if (translated !== current) {
          attributes.set(name, { original: current, translated });
          element.setAttribute(name, translated);
        } else {
          attributes.delete(name);
        }
      }
      if (attributes.size) translatedAttributes.set(element, attributes);
      else translatedAttributes.delete(element);
    };

    const translateRoot = (root: Node) => {
      if (root instanceof HTMLElement && root.matches('[placeholder],[title],[aria-label]')) translateAttributes(root);
      if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      const translateBatch = () => {
        if (root !== document.body && root instanceof Node && !root.isConnected) return;
        let count = 0;
        while (node && count < 250) {
          if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text);
          else if (node instanceof HTMLElement && node.matches('[placeholder],[title],[aria-label]')) translateAttributes(node);
          node = walker.nextNode();
          count++;
        }
        if (node) {
          const nextTimer = setTimeout(() => {
            translationTimers.delete(nextTimer);
            translateBatch();
          }, 0);
          translationTimers.add(nextTimer);
        }
      };
      translateBatch();
    };

    translateRoot(document.body);

    const observer = new MutationObserver(mutations => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (running) return;
        running = true;
        try {
          for (const mutation of mutations) {
            if (mutation.type === 'characterData') translateTextNode(mutation.target as Text);
            if (mutation.type === 'attributes' && mutation.target instanceof HTMLElement) translateAttributes(mutation.target);
            for (const added of Array.from(mutation.addedNodes)) {
              if (added.nodeType === Node.ELEMENT_NODE) translateRoot(added as Element);
              else if (added.nodeType === Node.TEXT_NODE) translateTextNode(added as Text);
            }
          }
        } finally {
          running = false;
        }
      }, 40);
    });

    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title', 'aria-label'] });
    const refreshLearnedTranslations = () => translateRoot(document.body);
    window.addEventListener('lang-discovered', refreshLearnedTranslations);
    return () => {
      observer.disconnect();
      window.removeEventListener('lang-discovered', refreshLearnedTranslations);
      if (timer) clearTimeout(timer);
      translationTimers.forEach(clearTimeout);
      const textEntries = translatedTexts.entries();
      const attributeEntries = translatedAttributes.entries();
      let textDone = false;
      let attributesDone = false;
      const restoreBatch = () => {
        let count = 0;
        while (!textDone && count < 250) {
          const next = textEntries.next();
          if (next.done) { textDone = true; break; }
          const [text, { original, translated }] = next.value;
          if (text.isConnected && text.nodeValue === translated) text.nodeValue = original;
          count++;
        }
        while (!attributesDone && count < 250) {
          const next = attributeEntries.next();
          if (next.done) { attributesDone = true; break; }
          const [element, attributes] = next.value;
          if (element.isConnected) attributes.forEach(({ original, translated }, name) => {
            if (element.getAttribute(name) === translated) element.setAttribute(name, original);
          });
          count++;
        }
        if (!textDone || !attributesDone) setTimeout(restoreBatch, 0);
      };
      setTimeout(restoreBatch, 0);
    };
  }, [lang]);


  // Sync current user if modified in DB
  useEffect(() => {
    const syncUser = () => {
      if (!user?.id) return;
      const refreshed = db.getUsers().find(u => u.id === user.id);
      if (refreshed) {
        if (refreshed.revoked) {
          alert('Your access permissions have been suspended or revoked by System Administration.');
          handleLogout();
          return;
        }
        setUser({ ...refreshed });
        localStorage.setItem('user', JSON.stringify(refreshed));
      }
    };
    window.addEventListener('db-undo-success', syncUser);
    return () => window.removeEventListener('db-undo-success', syncUser);
  }, [user?.id]);

  // Returns a function that enters the app once the login screen has shown "Access Granted",
  // or null if sign-in failed. The auth listener is paused while sign-in is in progress so
  // the app doesn't open before the success screen.
  const handleLogin = async (email: string, pass: string): Promise<(() => void) | null> => {
    loggingInRef.current = true;
    try {
      const result = await loginWithPassword(email.trim(), pass);
      if (result.user) {
        const u = result.user;
        const weakPassword = checkPassword(pass, u.email).length > 0;
        setWelcomeUserName(u.name || '');
        await db.loadAll().catch(err => console.error('Failed to load data after login:', err));
        return () => {
          loggingInRef.current = false;
          setUser(u);
          setPasswordDialog(weakPassword ? 'weak' : null);
          // The auth listener is paused during sign-in, so mark data ready here;
          // otherwise the app stays on the "loading system data" screen.
          setAppDataReady(true);
          localStorage.setItem('user', JSON.stringify(u));
          const rememberedScreen = getRememberedScreen(u);
          const targetScreen =
            rememberedScreen ||
            (u.role === UserRole.GATE_OPERATOR
              ? 'port-gate'
              : u.role === UserRole.CUSTOMER
                ? 'cust-reservations'
                : 'dashboard');
          restoreRememberedScreenRef.current = Boolean(rememberedScreen);
          setActiveScreen(targetScreen);
          // Keep the URL and remembered screen in agreement. Otherwise the
          // auth/hash synchronization effect can immediately overwrite the
          // remembered screen with the old login URL (usually dashboard).
          if (window.location.hash !== `#${targetScreen}`) {
            window.location.hash = targetScreen;
          }
        };
      }
      loggingInRef.current = false;
      if (result.error === 'REVOKED') {
        alert(lang === 'ar' ? 'تم تعليق هذا الحساب من قبل الإدارة' : 'This account access has been suspended/revoked by system administrator.');
      } else {
        alert(lang === 'ar' ? (result.error || 'فشل المصادقة') : (result.error || 'Authentication failed'));
      }
      return null;
    } catch (err) {
      loggingInRef.current = false;
      console.error('Login error:', err);
      alert(lang === 'ar' ? 'فشل المصادقة' : 'Authentication failed');
      return null;
    }
  };

  const handleLogout = useCallback(async () => {
    await supabaseLogout();
    await db.resetSessionCache();
    setUser(null);
    setPasswordDialog(null);
    setWelcomeUserName('');
    setShowCompanyHome(true);
    viewingHomeRef.current = false;
    setViewingHome(false);
    sessionStorage.removeItem('nf_view_home');
    localStorage.removeItem('user');
    window.location.hash = '';
  }, []);

  const openHomePage = useCallback(() => {
    viewingHomeRef.current = true;
    setViewingHome(true);
    sessionStorage.setItem('nf_view_home', '1');
    window.scrollTo(0, 0);
  }, []);

  const returnToApp = useCallback(() => {
    viewingHomeRef.current = false;
    setViewingHome(false);
    sessionStorage.removeItem('nf_view_home');
    // Re-run the screen sync so the URL points back at the user's screen.
    const screen = localStorage.getItem('nf_last_screen') || '';
    if (screen && window.location.hash !== `#${screen}`) window.location.hash = screen;
    else window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, []);

  const navigateTo = useCallback((screen: string, id?: string) => {
    setHighlightId(id || null);
    if (user) rememberUserScreen(user, screen);
    setActiveScreen(screen);
    setOpenScreens(current => current.includes(screen) ? current : [...current, screen]);
    window.location.hash = screen;
  }, []);

  useEffect(() => {
    sessionStorage.setItem('openScreens', JSON.stringify(openScreens));
  }, [openScreens]);

  if (!authChecked || (user && !appDataReady)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-[#17212b] overflow-hidden">
        <div className="relative text-center">
          <div className="absolute -inset-16 rounded-full bg-[#C2A378]/10 blur-3xl pointer-events-none" />
          <DaliLoader size={72} className="relative mb-7" />
          <p className="text-[11px] font-black uppercase tracking-[0.35em] text-[#C2A378]">NILE FLEET</p>
          <p className="mt-2 text-[9px] font-bold uppercase tracking-[0.28em] text-[#526170]">
            {lang === 'ar' ? (user ? 'جاري تحميل بيانات النظام' : 'جاري التحقق من الجلسة') : (user ? 'LOADING SYSTEM DATA' : 'VERIFYING SESSION')}
          </p>
          <div className="mx-auto mt-4 h-px w-20 overflow-hidden bg-[#17324d]/10">
            <div className="h-full w-1/2 bg-[#C2A378] animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LanguageContext value={languageContextValue}>
        <ThemeContext value={themeContextValue}>
          <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-[#05070a]"><DaliLoader /></div>}>
            {showCompanyHome ? (
              <CompanyHome onGenset={() => setShowCompanyHome(false)} onTransport={() => { window.location.hash = '#transport'; }} />
            ) : (
              <Login onLogin={handleLogin} onBackToHome={() => setShowCompanyHome(true)} welcomeName={welcomeUserName} />
            )}
          </Suspense>
        </ThemeContext>
      </LanguageContext>
    );
  }

  if (viewingHome) {
    return (
      <LanguageContext value={languageContextValue}>
        <ThemeContext value={themeContextValue}>
          <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-[#05070a]"><DaliLoader /></div>}>
            <CompanyHome onGenset={returnToApp} onTransport={() => { window.location.hash = '#transport'; }} />
            <button
              onClick={returnToApp}
              className="fixed bottom-5 start-5 z-[200] flex items-center gap-2 rounded-full border border-[#C2A378]/60 bg-[#05070a]/90 px-5 py-3 text-[10px] font-black uppercase tracking-[0.2em] text-[#e3c99f] shadow-2xl backdrop-blur-md transition hover:-translate-y-0.5 hover:bg-[#C2A378] hover:text-[#05070a]"
            >
              <span>{lang === 'ar' ? '→' : '←'}</span>
              {lang === 'ar' ? 'العودة إلى عملي' : 'Back to my work'}
            </button>
          </Suspense>
        </ThemeContext>
      </LanguageContext>
    );
  }

  const canAccessScreen = (screen: string): boolean => {
    if (screen === 'no-access') return true;
    // Customers stay isolated from all internal staff screens.
    if (user.role === UserRole.CUSTOMER) return ['cust-reservations', 'cust-invoices', 'notifications', 'support'].includes(screen);

    if (Array.isArray(user.allowedScreens)) {
      // Finance is an internal financial-control screen and must remain reachable
      // for Admin/Manager accounts even when an older allowedScreens profile is stale.
      if ((screen === 'financials' || screen === 'daily-dispatch') && (user.role === UserRole.ADMIN || user.role === UserRole.MANAGER)) {
        return true;
      }
      return user.allowedScreens.includes(screen);
    }

    return getDefaultAllowedScreens(user.role).includes(screen);
  };

  const renderScreen = (screen: string) => {
    if (!canAccessScreen(screen)) {
      return <div role="status" className="rounded-2xl border border-amber-300 bg-amber-50 p-6 text-sm font-bold text-amber-900">{lang === 'ar' ? 'ليس لديك صلاحية للوصول إلى هذه الشاشة.' : 'You do not have access to this screen.'}</div>;
    }

    switch (screen) {
      case 'no-access': return <div role="status" className="mx-auto mt-16 max-w-lg rounded-2xl border border-amber-300 bg-amber-50 p-8 text-center text-sm font-bold text-amber-900">{lang === 'ar' ? 'لم يتم تعيين أي شاشات لهذا الحساب. تواصل مع مسؤول النظام.' : 'No screens are assigned to this account. Contact your administrator.'}</div>;
      case 'dali-knowledge': return <DaliKnowledgeCenter />;
      case 'dashboard': return <Dashboard onNavigate={navigateTo} />;
      case 'analytics': return <Analytics />;
      case 'master-view': return <MasterView />;
      case 'port-gate': return <PortGateControl />;
      case 'operations': return <Operations highlightId={highlightId} clearHighlight={() => setHighlightId(null)} />;
      case 'booking-invoices': return <BookingInvoices />;
      case 'invoice-maker': return <InvoiceMaker />;
      case 'financials': return <Financials />;
      case 'intelligence': return <Intelligence />;
      case 'reports': return <Reports />;
      case 'stock': return <StockManagement focus={highlightId} />;
      case 'reservations': return <Reservations />;
      case 'daily-dispatch': return <DailyDispatchPlan />;
      case 'customers': return <Customers />;
      case 'user-mgmt': return <UserMgmt />;
      case 'organization': return <Organization />;
      case 'customer-prices': return <CustomerPrices />;
      case 'support': return <CustomerService />;
      case 'notifications': return <Notifications />;
      case 'system-log': return <HistoryLog />;
      case 'user-settings': return <UserSettings user={user} onUpdate={(updates) => {
        const updated = { ...user, ...updates };
        setUser(updated);
        localStorage.setItem('user', JSON.stringify(updated));
      }} />;
      case 'cust-reservations': return user.role === UserRole.CUSTOMER ? <CustomerPortal user={user} type="reservations" /> : <Reservations />;
      case 'cust-invoices': return <CustomerPortal user={user} type="invoices" />;
      default: return <Dashboard onNavigate={navigateTo} />;
    }
  };

  const setScreenFromLayout = (screen: string) => {
    setHighlightId(null);
    if (user) rememberUserScreen(user, screen);
    setActiveScreen(screen);
    setOpenScreens(current => current.includes(screen) ? current : [...current, screen]);
    window.location.hash = screen;
  };

  const closeScreenTab = (screen: string) => {
    const remaining = openScreens.filter(openScreen => openScreen !== screen);
    const homeScreen = user.role === UserRole.GATE_OPERATOR
      ? 'port-gate'
      : user.role === UserRole.CUSTOMER ? 'cust-reservations' : 'dashboard';
    const nextScreen = remaining.length
      ? remaining[remaining.length - 1]
      : canAccessScreen(homeScreen)
        ? homeScreen
        : 'no-access';
    const nextScreens = remaining.length ? remaining : nextScreen === 'no-access' ? [] : [nextScreen];
    setOpenScreens(nextScreens);
    if (activeScreen === screen) {
      if (user) rememberUserScreen(user, nextScreen);
      setActiveScreen(nextScreen);
      window.location.hash = nextScreen === 'no-access' ? '' : nextScreen;
    }
  };

  return (
    <LanguageContext value={languageContextValue}>
      <ThemeContext value={themeContextValue}>
        <Layout 
          user={user} 
          onLogout={handleLogout} 
          onGoHome={openHomePage}
          activeScreen={activeScreen} 
          setActiveScreen={setScreenFromLayout}
          openScreens={openScreens}
          onCloseScreen={closeScreenTab}
        >
          <Suspense fallback={<DaliLoader fullScreen />}>
            {(isMobileViewport ? [activeScreen] : (openScreens.length ? openScreens : ['no-access'])).map(screen => (
              <div key={screen} hidden={!isMobileViewport && screen !== activeScreen} className="min-h-full min-w-0">
                {renderScreen(screen)}
              </div>
            ))}
          </Suspense>
        </Layout>
        {passwordDialog && <ChangePassword client={supabase} email={user.email} lang={lang} weak={passwordDialog === 'weak'} onClose={closePasswordDialog} />}
      </ThemeContext>
    </LanguageContext>
  );
};

export default App;
