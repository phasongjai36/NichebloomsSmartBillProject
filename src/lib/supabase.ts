import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { clearToken, setToken } from './api';

// The browser only ever needs the project URL and the publishable (anon) key.
// They are served by /api/public/auth-config so one build works both on Vercel
// and locally without baking keys into the bundle. VITE_* vars still win when
// they are present at build time.
export type SupabaseConfig = { url: string; anonKey: string };

let clientPromise: Promise<SupabaseClient> | null = null;

async function loadConfig(): Promise<SupabaseConfig> {
  const envUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const envKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (envUrl && envKey) return { url: envUrl, anonKey: envKey };

  const res = await fetch('/api/public/auth-config', { headers: { Accept: 'application/json' } });
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.url || !body?.anonKey) {
    throw new Error(body?.error || 'ยังไม่ได้ตั้งค่า Supabase สำหรับการเข้าสู่ระบบ');
  }
  return { url: body.url, anonKey: body.anonKey };
}

export function getSupabase(): Promise<SupabaseClient> {
  if (!clientPromise) {
    clientPromise = loadConfig()
      .then(({ url, anonKey }) =>
        createClient(url, anonKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            flowType: 'pkce',
          },
        })
      )
      .catch((err) => {
        // let a later attempt retry the config fetch
        clientPromise = null;
        throw err;
      });
  }
  return clientPromise;
}

/** Mirror the Supabase session into the API token used by src/lib/api.ts. */
export function syncSessionToken(session: Session | null): void {
  if (session?.access_token) setToken(session.access_token);
  else clearToken();
}

/** Send the browser to Google. Supabase redirects back to the app root. */
export async function signInWithGoogle(): Promise<void> {
  const supabase = await getSupabase();
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${window.location.origin}/`,
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw error;
}

export async function signOutOfSupabase(): Promise<void> {
  const supabase = await getSupabase();
  await supabase.auth.signOut();
}
