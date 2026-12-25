const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('stream');

process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
process.env.SUPABASE_ANON_KEY = 'sb_publishable_test';
process.env.ALLOWED_EMAILS = 'owner@gmail.com';

// @supabase/supabase-js is replaced by an in-memory stand-in for the smartbill
// tables. Every call is recorded so a test can see exactly which rows were
// read or written.
let state;
let calls;

function reset() {
  calls = [];
  state = {
    smartbill_contracts: [{ id: 'c1', customer_id: 'u1' }, { id: 'c2', customer_id: 'u2' }],
    smartbill_installments: [
      { contract_id: 'c1', no: 1, due_date: '2026-11-20', amount: 500, status: 'paid', paid_at: '2026-11-20T10:00:00.000Z', payment_id: 'old' },
      { contract_id: 'c1', no: 2, due_date: '2026-12-20', amount: 500, status: 'due', paid_at: null, payment_id: null },
      { contract_id: 'c2', no: 1, due_date: '2026-12-20', amount: 700, status: 'due', paid_at: null, payment_id: null },
    ],
    smartbill_payments: [{ id: 'old', contract_id: 'c1', customer_id: 'u1', installment_no: 1, amount: 500, late_fee: 0, method: 'cash' }],
    smartbill_customers: [],
    smartbill_settings: [],
    fail: null,
    afterInsert: null,
  };
}

function from(table) {
  const filters = [];
  let values = null;
  let op = 'select';
  const matching = () => state[table].filter((row) => filters.every(([col, val]) => row[col] === val));
  const finish = () => {
    calls.push({ table, op, filters });
    if (state.fail === `${table}:${op}`) {
      state.fail = null;
      return { data: null, error: { message: 'boom' } };
    }
    if (op === 'insert') {
      state[table].push({ ...values });
      if (state.afterInsert) state.afterInsert();
      return { data: null, error: null };
    }
    if (op === 'update') {
      const rows = matching();
      for (const row of rows) Object.assign(row, values);
      return { data: rows.map((row) => ({ no: row.no })), error: null };
    }
    if (op === 'delete') {
      state[table] = state[table].filter((row) => !matching().includes(row));
      return { data: null, error: null };
    }
    return { data: matching(), error: null };
  };
  const q = {
    select() { return op === 'update' ? Promise.resolve(finish()) : q; },
    eq(col, val) { filters.push([col, val]); return q; },
    maybeSingle() {
      const r = finish();
      return Promise.resolve(r.error ? r : { data: r.data[0] ?? null, error: null });
    },
    insert(row) { op = 'insert'; values = row; return Promise.resolve(finish()); },
    update(row) { op = 'update'; values = row; return q; },
    delete() { op = 'delete'; return q; },
    then(resolve, reject) { return Promise.resolve(finish()).then(resolve, reject); },
  };
  return q;
}

const supabasePath = require.resolve('@supabase/supabase-js');
require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: {
    createClient: () => ({
      from,
      auth: {
        getUser: async (token) => (token === 'valid-token'
          ? { data: { user: { id: 'user-1', email: 'owner@gmail.com' } }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } }),
      },
    }),
  },
};

const handler = require('../api/index.js');

async function pay(body, token = 'valid-token') {
  const r = Readable.from([JSON.stringify(body)]);
  r.method = 'POST';
  r.url = '/api/payments';
  r.headers = token ? { authorization: `Bearer ${token}` } : {};
  const s = { statusCode: 200, setHeader() {}, end(d) { s.body = String(d ?? ''); } };
  await handler(r, s);
  return { status: s.statusCode, body: s.body ? JSON.parse(s.body) : null };
}

const writes = () => calls.filter((c) => c.op !== 'select');
const installment = (contract, no) => state.smartbill_installments.find((i) => i.contract_id === contract && i.no === no);

test('recording a payment writes only the payment and its own installment', async () => {
  reset();
  const r = await pay({ contractId: 'c1', installmentNo: 2, amount: 500, lateFee: 50, method: 'transfer', note: 'มัดจำ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.installmentNo, 2);
  assert.equal(r.body.customerId, 'u1');
  assert.match(r.body.receiptNo, /^RCP-\d{8}-[0-9A-F]{4}$/);

  assert.equal(state.smartbill_payments.length, 2);
  const row = state.smartbill_payments[1];
  assert.equal(row.id, r.body.id);
  assert.equal(row.contract_id, 'c1');
  assert.equal(row.customer_id, 'u1');
  assert.equal(row.installment_no, 2);
  assert.equal(row.amount, 500);
  assert.equal(row.late_fee, 50);
  assert.equal(row.method, 'transfer');
  assert.equal(row.receipt_no, r.body.receiptNo);
  assert.equal(row.paid_at, r.body.paidAt);
  assert.equal(row.note, 'มัดจำ');

  const paid = installment('c1', 2);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paid_at, r.body.paidAt);
  assert.equal(paid.payment_id, r.body.id);
  assert.equal(installment('c2', 1).status, 'due');

  assert.deepEqual(writes(), [
    { table: 'smartbill_payments', op: 'insert', filters: [] },
    { table: 'smartbill_installments', op: 'update', filters: [['contract_id', 'c1'], ['no', 2], ['status', 'due']] },
  ]);
});

test('an installment that is already paid is rejected without any write', async () => {
  reset();
  const r = await pay({ contractId: 'c1', installmentNo: 1, amount: 500 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'งวดนี้ถูกบันทึกชำระแล้ว');
  assert.deepEqual(writes(), []);
});

test('an unknown contract or installment is a 404', async () => {
  reset();
  assert.equal((await pay({ contractId: 'nope', installmentNo: 1, amount: 500 })).status, 404);
  assert.equal((await pay({ contractId: 'c1', installmentNo: 9, amount: 500 })).body.error, 'ไม่พบงวด');
  assert.equal((await pay({ contractId: 'c1', amount: 500 })).body.error, 'ไม่พบงวด');
  assert.deepEqual(writes(), []);
});

test('an invalid amount or method is rejected without any write', async () => {
  reset();
  assert.equal((await pay({ contractId: 'c1', installmentNo: 2, amount: 0 })).body.error, 'ยอดเงินต้องมากกว่า 0');
  assert.equal((await pay({ contractId: 'c1', installmentNo: 2, amount: 500, method: 'barter' })).body.error, 'วิธีชำระไม่ถูกต้อง');
  assert.deepEqual(writes(), []);
});

test('a failed installment update removes the payment again', async () => {
  reset();
  state.fail = 'smartbill_installments:update';
  const r = await pay({ contractId: 'c1', installmentNo: 2, amount: 500 });
  assert.equal(r.status, 500);
  assert.equal(state.smartbill_payments.length, 1);
  assert.equal(installment('c1', 2).status, 'due');
});

test('an installment paid in the meantime is not recorded twice', async () => {
  reset();
  state.afterInsert = () => { installment('c1', 2).status = 'paid'; };
  const r = await pay({ contractId: 'c1', installmentNo: 2, amount: 500 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'งวดนี้ถูกบันทึกชำระแล้ว');
  assert.equal(state.smartbill_payments.length, 1);
});

test('recording a payment requires a session', async () => {
  reset();
  assert.equal((await pay({ contractId: 'c1', installmentNo: 2, amount: 500 }, null)).status, 401);
  assert.deepEqual(writes(), []);
});
