// Deploy-time guard: fail the build when the site points at an empty Supabase database.
// Run by "npm run build" (and "npm run check:db"). Skips quietly when Supabase env is
// not configured (e.g. a local build without secrets). Set ALLOW_EMPTY_DB=1 to bypass.
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

// Load local env files the same way the app does (ignored when the vars are already set).
try {
  const dotenv = require('dotenv');
  for (const f of ['.env.local', '.env']) {
    const p = path.resolve(process.cwd(), f);
    if (fs.existsSync(p)) dotenv.config({ path: p });
  }
} catch { /* dotenv optional */ }

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_KEY;
const skip = !url || !key;
if (skip) {
  console.log('[check-db] SKIP: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set for this build');
  process.exit(0);
}

let projectRef = '';
try { projectRef = new URL(url).hostname.split('.')[0]; } catch { /* keep empty */ }

// Optional exact-match guard: set EXPECTED_SUPABASE_REF to the real project ref.
const expectedRef = (process.env.EXPECTED_SUPABASE_REF || '').trim();
if (expectedRef && projectRef !== expectedRef) {
  console.error(`[check-db] ผิดโปรเจกต์! เว็บชี้ไป ${projectRef || url} แต่ต้องเป็น ${expectedRef}`);
  console.error('[check-db] ตรวจ SUPABASE_URL ของ deployment นี้');
  process.exit(1);
}
// A database with almost no rows is treated as wrong/empty too (default: fewer than 2 customers).
const minCustomers = Number(process.env.MIN_DB_CUSTOMERS || 2);

(async () => {
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const [cust, cont] = await Promise.all([
    supabase.from('smartbill_customers').select('id', { count: 'exact', head: true }),
    supabase.from('smartbill_contracts').select('id', { count: 'exact', head: true }),
  ]);
  if (cust.error || cont.error) {
    console.error(`[check-db] ERROR: อ่านฐานข้อมูลไม่สำเร็จ (${cust.error ? 'customers' : 'contracts'}: ${(cust.error || cont.error).message})`);
    console.error(`[check-db] project: ${projectRef || url}`);
    process.exit(1);
  }
  const customers = cust.count ?? 0;
  const contracts = cont.count ?? 0;
  const empty = customers === 0 || contracts === 0 || customers < minCustomers;
  if (!empty) {
    console.log(`[check-db] OK: project ${projectRef} — customers=${customers} contracts=${contracts}`);
    return;
  }
  const msg = `[check-db] ฐานข้อมูลว่างหรือไม่ใช่ฐานข้อมูลจริง! project ${projectRef} — customers=${customers} contracts=${contracts} (ต้องมีลูกค้าอย่างน้อย ${minCustomers})`;
  if (process.env.ALLOW_EMPTY_DB === '1') {
    console.warn(`${msg} (ข้ามเพราะ ALLOW_EMPTY_DB=1)`);
    return;
  }
  console.error(msg);
  console.error('[check-db] เว็บนี้อาจชี้ไป Supabase project ผิด — ตรวจ SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ของ deployment นี้');
  console.error('[check-db] ถ้าตั้งใจใช้ฐานข้อมูลว่าง ให้ตั้ง env ALLOW_EMPTY_DB=1');
  process.exit(1);
})().catch((e) => {
  console.error(`[check-db] ERROR: ${e?.message || e}`);
  process.exit(1);
});
