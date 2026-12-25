// Regression tests for the Supabase persistence layer.
// A fake @supabase/supabase-js client replaces the real one so we can check:
//   - a missing settings row (or a legacy 'app' key) no longer 500s every endpoint
//   - DELETE really removes rows instead of re-upserting the remaining ones
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');

process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
process.env.SUPABASE_ANON_KEY = 'sb_publishable_test';
process.env.ALLOWED_EMAILS = 'owner@gmail.com';

/* ------------------------------- fake Supabase ------------------------------- */

function seedStore() {
  return {
    // legacy row: migrate.js used to write key 'app', while the API reads 'main'
    smartbill_settings: [{ key: 'app', value: { lateFeePerDay: 7, collectionFee: 9 } }],
    smartbill_customers: [
      { id: 'cus-1', name: 'สมชาย', phone: '', messenger: '', note: '', created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'cus-2', name: 'สมหญิง', phone: '', messenger: '', note: '', created_at: '2026-01-02T00:00:00.000Z' },
    ],
    smartbill_contracts: [
      { id: 'con-1', customer_id: 'cus-1', item: 'Ipad', monthly_amount: 100, total_periods: 2, due_day: 20, down_payment: 0, start_date: '2026-01-20', note: '', closed_at: null, created_at: '2026-01-01T00:00:00.000Z' },
    ],
    smartbill_installments: [
      { contract_id: 'con-1', no: 1, due_date: '2026-01-20', amount: 100, status: 'paid', paid_at: '2026-01-21T00:00:00.000Z', payment_id: 'pay-1' },
      { contract_id: 'con-1', no: 2, due_date: '2026-02-20', amount: 100, status: 'due', paid_at: null, payment_id: null },
    ],
    smartbill_payments: [
      { id: 'pay-1', contract_id: 'con-1', customer_id: 'cus-1', installment_no: 1, amount: 100, late_fee: 0, method: 'cash', receipt_no: 'RCP-1', paid_at: '2026-01-21T00:00:00.000Z', note: '' },
    ],
  };
}

const PRIMARY_KEY = {
  smartbill_settings: 'key',
  smartbill_installments: 'contract_id,no',
};

function makeQuery(store, table) {
  const state = { op: 'select', filters: [], payload: null, conflict: PRIMARY_KEY[table] || 'id', single: false };
  const matches = (row) => state.filters.every(([col, val]) => row[col] === val);
  const run = () => {
    const rows = store[table] || (store[table] = []);
    if (state.op === 'select') {
      const found = rows.filter(matches);
      return { data: state.single ? (found[0] ?? null) : found, error: null };
    }
    if (state.op === 'delete') {
      store[table] = rows.filter((row) => !matches(row));
      return { data: null, error: null };
    }
    const keys = state.conflict.split(',').map((k) => k.trim());
    const items = Array.isArray(state.payload) ? state.payload : [state.payload];
    for (const item of items) {
      const idx = rows.findIndex((row) => keys.every((k) => row[k] === item[k]));
      if (idx >= 0) rows[idx] = { ...rows[idx], ...item };
      else rows.push({ ...item });
    }
    return { data: items, error: null };
  };
  const q = {
    select() { state.op = 'select'; return q; },
    eq(col, val) { state.filters.push([col, val]); return q; },
    maybeSingle() { state.single = true; return q; },
    single() { state.single = true; return q; },
    upsert(payload, opts) { state.op = 'upsert'; state.payload = payload; if (opts && opts.onConflict) state.conflict = opts.onConflict; return q; },
    delete() { state.op = 'delete'; return q; },
    then(resolve, reject) { try { resolve(run()); } catch (e) { reject(e); } },
  };
  return q;
}

const store = seedStore();
const supabasePath = require.resolve('@supabase/supabase-js');
require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: {
    createClient: () => ({
      from: (table) => makeQuery(store, table),
      // the auth client only has to answer "is this token a real session?"
      auth: {
        getUser: async (token) => token === 'fake-supabase-token'
          ? { data: { user: { id: 'user-1', email: 'owner@gmail.com' } }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } },
      },
    }),
  },
};

const handler = require('../api/index.js');

/* --------------------------------- helpers --------------------------------- */

function makeRes() {
  const o = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { o.headers[k] = v; },
    end(d) { o.body = String(d ?? ''); return o; },
  };
  return o;
}

async function call(method, path, body, token, rawBody) {
  const r = Readable.from(rawBody !== undefined ? [rawBody] : body === undefined ? [] : [JSON.stringify(body)]);
  r.method = method;
  r.url = path;
  r.headers = token ? { authorization: `Bearer ${token}` } : {};
  const res = makeRes();
  await handler(r, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

async function signIn() {
  // Google sign-in happens in the browser; the API only sees the resulting token.
  return 'fake-supabase-token';
}

/* ---------------------------------- tests ---------------------------------- */

test('public settings endpoint serves the payee without a session', async () => {
  const r = await call('GET', '/api/public/settings');
  assert.equal(r.status, 200);
  // Public pages may show the payee name, but must never receive the PromptPay identifier.
  assert.deepEqual(Object.keys(r.body), ['promptpayName']);
  assert.equal(r.body.promptpayName, 'ชื่อผู้รับเงิน');
  assert.equal(JSON.stringify(r.body).includes('0812345678'), false);
});

test('legacy settings row is read and migrated to key main', async () => {
  const token = await signIn();
  const r = await call('GET', '/api/settings', undefined, token);
  assert.equal(r.status, 200);
  // no 'main' row: defaults fill the gaps, and the legacy 'app' row keeps the real fees
  assert.equal(r.body.promptpayId, '', 'missing PromptPay configuration must not fall back to a sample identifier');
  assert.equal(r.body.lateFeePerDay, 7);
  assert.equal(r.body.collectionFee, 9);

  // the read also renames the row, replacing the manual `update ... set key='main'`
  const main = store.smartbill_settings.find((s) => s.key === 'main');
  assert.ok(main, 'legacy row must have been copied to key "main"');
  assert.equal(main.value.lateFeePerDay, 7);
  assert.equal(store.smartbill_settings.some((s) => s.key === 'app'), false, 'old row must be gone');

  const overview = await call('GET', '/api/overview', undefined, token);
  assert.equal(overview.status, 200);
});

test('saving settings writes the row the API reads (key = main)', async () => {
  const token = await signIn();
  const r = await call('PUT', '/api/settings', { lateFeePerDay: 25 }, token);
  assert.equal(r.status, 200);
  const row = store.smartbill_settings.find((s) => s.key === 'main');
  assert.ok(row, 'settings row with key "main" must exist');
  assert.equal(row.value.lateFeePerDay, 25);
});

test('deleting a payment removes the row and flips the installment back to due', async () => {
  const token = await signIn();
  const r = await call('DELETE', '/api/payments/pay-1', undefined, token);
  assert.equal(r.status, 200);
  assert.equal(store.smartbill_payments.length, 0, 'payment row must be gone from storage');
  const inst = store.smartbill_installments.find((i) => i.no === 1);
  assert.equal(inst.status, 'due');
  assert.equal(inst.payment_id, null);
});

test('customer with contract history cannot be deleted and the row survives', async () => {
  const token = await signIn();
  const r = await call('DELETE', '/api/customers/cus-1', undefined, token);
  assert.equal(r.status, 400);
  assert.ok(store.smartbill_customers.some((c) => c.id === 'cus-1'));
});

test('customer without contracts is deleted from storage for real', async () => {
  const token = await signIn();
  const r = await call('DELETE', '/api/customers/cus-2', undefined, token);
  assert.equal(r.status, 200);
  assert.equal(store.smartbill_customers.some((c) => c.id === 'cus-2'), false, 'deleted row must not come back');
});

test('malformed JSON body is rejected with 400', async () => {
  const token = await signIn();
  const r = await call('POST', '/api/customers', undefined, token, '{"name":');
  assert.equal(r.status, 400);
});

test('invalid installment amount/dueDate is rejected instead of stored as null', async () => {
  const token = await signIn();
  const badAmount = await call('PUT', '/api/installments/con-1/2', { amount: 'abc' }, token);
  assert.equal(badAmount.status, 400);
  const badDate = await call('PUT', '/api/installments/con-1/2', { dueDate: '2026-02-30' }, token);
  assert.equal(badDate.status, 400);
  const inst = store.smartbill_installments.find((i) => i.no === 2);
  assert.equal(inst.amount, 100);
  assert.equal(inst.due_date, '2026-02-20');
});
