import { useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { LayoutDashboard, Users, ReceiptText, Settings as SettingsIcon, LogOut, Flower2, CalendarClock } from 'lucide-react';
import { Analytics } from '@vercel/analytics/react';
import { getToken, clearToken, onAuthExpired, onAuthDenied } from './lib/api';
import { getSupabase, signInWithGoogle, signOutOfSupabase, syncSessionToken } from './lib/supabase';
import { cn } from './lib/utils';
import OverviewPage from './pages/OverviewPage';
import CollectPage from './pages/CollectPage';
import CustomersPage from './pages/CustomersPage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import LoginPage from './pages/LoginPage';

type Tab = 'overview' | 'collect' | 'customers' | 'history' | 'settings';

const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: 'overview', label: 'ภาพรวม', icon: LayoutDashboard },
  { id: 'collect', label: 'เรียกเก็บ', icon: CalendarClock },
  { id: 'customers', label: 'ลูกค้า', icon: Users },
  { id: 'history', label: 'ประวัติ', icon: ReceiptText },
  { id: 'settings', label: 'ตั้งค่า', icon: SettingsIcon },
];

// Google returns ?error=... when the user cancels or the provider is misconfigured.
function readOAuthError(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const message = params.get('error_description') || params.get('error');
  if (!message) return null;
  // keep the URL clean so a refresh does not re-show a stale error
  window.history.replaceState({}, '', window.location.pathname + window.location.hash);
  // URLSearchParams already decodes the value; only the "+" used for spaces needs
  // restoring, and a stray "%" must not throw URIError and blank the login screen.
  const readable = message.replace(/\+/g, ' ');
  try {
    return decodeURIComponent(readable);
  } catch {
    return readable;
  }
}

export default function App() {
  const [tab, setTab] = useState<Tab>('overview');
  const [authed, setAuthed] = useState<boolean>(() => !!getToken());
  const [booting, setBooting] = useState(true);
  const [authError, setAuthError] = useState<string | null>(() => readOAuthError());

  // A 401 means the access token is gone or expired: drop the Supabase session too,
  // otherwise the next page load restores it and the user bounces back in.
  useEffect(
    () =>
      onAuthExpired(() => {
        setAuthError('เซสชันหมดอายุหรือไม่ถูกต้อง — กรุณาล็อกอินใหม่');
        setAuthed(false);
        void signOutOfSupabase().catch(() => {});
      }),
    []
  );

  // A 403 means the session is valid but the account is not on the allow list.
  // Say so instead of dropping the user back on a silent login screen.
  useEffect(
    () =>
      onAuthDenied((message) => {
        setAuthError(message || 'บัญชีนี้ไม่ได้รับอนุญาตให้เข้าใช้งาน');
        setAuthed(false);
        void signOutOfSupabase().catch(() => {});
      }),
    []
  );

  // Restore the Supabase session on load (including the OAuth redirect back to
  // the app) and keep the API token in sync with every auth state change.
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    const applySession = (session: Session | null) => {
      if (!active) return;
      syncSessionToken(session);
      setAuthed(!!session?.access_token);
    };

    (async () => {
      try {
        const supabase = await getSupabase();
        const { data } = await supabase.auth.getSession();
        applySession(data.session);
        const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => applySession(session));
        unsubscribe = () => sub.subscription.unsubscribe();
      } catch (err: any) {
        if (active) {
          setAuthError(err?.message || 'เชื่อมต่อระบบยืนยันตัวตนไม่สำเร็จ');
          setAuthed(false);
        }
      } finally {
        if (active) setBooting(false);
      }
    })();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    await signInWithGoogle();
  };

  const handleSignOut = async () => {
    try {
      await signOutOfSupabase();
    } catch {
      /* sign out locally even if the provider call fails */
    } finally {
      clearToken();
      setAuthed(false);
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-ink-900 text-cream-50/40 text-sm">
        กำลังตรวจสอบสถานะการเข้าสู่ระบบ…
      </div>
    );
  }

  if (!authed) {
    return <LoginPage onGoogleSignIn={handleGoogleSignIn} error={authError} />;
  }

  return (
    <div className="min-h-screen flex flex-col">
      {/* top bar */}
      <header className="sticky top-0 z-30 border-b border-ink-700 bg-ink-900/90 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 lg:px-6 h-16 flex items-center gap-4">
          <div className="flex items-center gap-3">
            <img src="/logo.png" alt="NicheBlooms" className="h-11 w-11 object-contain" />
            <div className="leading-tight">
              <div className="font-semibold tracking-tight text-cream-50">NicheBlooms</div>
              <div className="text-[11px] text-cream-50/50 -mt-0.5">Smart Bill · ส่วนตัว</div>
            </div>
          </div>

          <nav className="ml-6 hidden md:flex items-center gap-1">
            {TABS.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  'flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium transition-colors',
                  tab === t.id
                    ? 'bg-gold-400/15 text-gold-300 border border-gold-400/30'
                    : 'text-cream-50/60 hover:text-cream-50 hover:bg-white/5 border border-transparent'
                )}
              >
                <t.icon className="w-4 h-4" />
                {t.label}
              </button>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2">
            <button
              onClick={handleSignOut}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-ink-600 text-cream-50/60 text-sm hover:bg-white/5 hover:text-cream-50"
            >
              <LogOut className="w-4 h-4" /> ออก
            </button>
          </div>
        </div>

        {/* mobile nav */}
        <nav className="md:hidden flex border-t border-ink-700 overflow-x-auto scrollbar-thin">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                'flex-1 min-w-20 flex flex-col items-center gap-1 py-2 text-[11px]',
                tab === t.id ? 'text-gold-300 border-b-2 border-gold-400' : 'text-cream-50/50'
              )}
            >
              <t.icon className="w-4 h-4" />
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 mx-auto w-full max-w-7xl px-4 lg:px-6 py-6 pb-24 md:pb-10">
        {tab === 'overview' && <OverviewPage onNavigate={setTab} />}
        {tab === 'collect' && <CollectPage />}
        {tab === 'customers' && <CustomersPage />}
        {tab === 'history' && <HistoryPage />}
        {tab === 'settings' && <SettingsPage />}
      </main>

      <footer className="border-t border-ink-700 py-4 text-center text-[11px] text-cream-50/30">
        <Flower2 className="inline w-3 h-3 mr-1 text-gold-400/60" />
        ข้อมูลทั้งหมดจัดเก็บใน Supabase และทำงานบน Vercel — NicheBlooms Smart Bill v1
      </footer>
      <Analytics />
    </div>
  );
}
