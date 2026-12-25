const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('stream');

process.env.SUPABASE_URL = 'https://example.invalid';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role';
process.env.SUPABASE_ANON_KEY = 'sb_publishable_test';
process.env.ALLOWED_EMAILS = 'owner@gmail.com';
process.env.PROMPTPAY_ID = '0812345678';

// @supabase/supabase-js is replaced by a stub: the data client answers with empty
// rows, the auth client recognises a few tokens so the allow list can be checked
// without a network round trip.
const supabasePath = require.resolve('@supabase/supabase-js');
const TOKENS = {
  'valid-token': 'owner@gmail.com',
  'stranger-token': 'stranger@gmail.com',
  'failclosed-token': 'owner@gmail.com',
};

function emptyQuery() {
  const q = {};
  for (const method of ['select', 'eq', 'order', 'limit', 'maybeSingle', 'single', 'upsert', 'delete']) q[method] = () => q;
  q.then = (resolve) => resolve({ data: [], error: null });
  return q;
}

require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: {
    createClient: () => ({
      from: () => emptyQuery(),
      auth: {
        getUser: async (token) => {
          const email = TOKENS[token];
          return email
            ? { data: { user: { id: 'user-1', email } }, error: null }
            : { data: { user: null }, error: { message: 'invalid token' } };
        },
      },
    }),
  },
};

const handler = require('../api/index.js');

function req(method, url, body, headers = {}) {
  const r = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
  r.method = method;
  r.url = url;
  r.headers = headers;
  return r;
}

function res() {
  const o = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) { o.headers[k] = v; },
    end(d) { o.body = String(d ?? ''); return o; },
  };
  return o;
}

async function call(h, method, path, body, token) {
  const r = req(method, path, body, token ? { authorization: `Bearer ${token}` } : {});
  const s = res();
  await h(r, s);
  return { status: s.statusCode, body: s.body ? JSON.parse(s.body) : null, raw: s.body };
}

/** Reload the handler with a temporary environment, then restore the original module. */
async function withEnv(vars, run) {
  const apiPath = require.resolve('../api/index.js');
  const saved = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete require.cache[apiPath];
  const fresh = require('../api/index.js');
  try {
    await run(fresh);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete require.cache[apiPath];
    require('../api/index.js');
  }
}

test('health endpoint stays public', async () => {
  const r = await call(handler, 'GET', '/api');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
});

test('customers require a token', async () => {
  const r = await call(handler, 'GET', '/api/customers');
  assert.equal(r.status, 401);
});

test('a token Supabase does not recognise is rejected', async () => {
  const r = await call(handler, 'GET', '/api/customers', undefined, 'not-a-real-token');
  assert.equal(r.status, 401);
});

test('a valid session from an account outside ALLOWED_EMAILS is rejected with 403', async () => {
  const r = await call(handler, 'GET', '/api/customers', undefined, 'stranger-token');
  assert.equal(r.status, 403);
  assert.match(r.body.error, /ไม่ได้รับอนุญาต/);
});

test('an allow-listed account gets through the gate', async () => {
  const r = await call(handler, 'GET', '/api/customers', undefined, 'valid-token');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, []);
});

test('an empty ALLOWED_EMAILS lets nobody in', async () => {
  await withEnv({ ALLOWED_EMAILS: '' }, async (fresh) => {
    const r = await call(fresh, 'GET', '/api/customers', undefined, 'failclosed-token');
    assert.equal(r.status, 401, 'fail closed without an allow list');
  });
});

test('the password sign-in route is gone', async () => {
  const r = await call(handler, 'POST', '/api/auth/signin', { password: 'anything' });
  assert.equal(r.status, 401, 'the gate rejects it before routing');

  const authed = await call(handler, 'POST', '/api/auth/signin', { password: 'anything' }, 'valid-token');
  assert.equal(authed.status, 404);
});

test('the client tells 401 (expired) and 403 (not allowed) apart', () => {
  const clientSource = fs.readFileSync(path.join(__dirname, '../src/lib/api.ts'), 'utf8');
  assert.match(clientSource, /res\.status === 401/);
  assert.match(clientSource, /res\.status === 403/);
  assert.match(clientSource, /AUTH_DENIED_EVENT/);

  const appSource = fs.readFileSync(path.join(__dirname, '../src/App.tsx'), 'utf8');
  assert.match(appSource, /onAuthDenied/);
  assert.match(appSource, /ไม่ได้รับอนุญาต/);
});

test('auth-config serves the publishable key and never a secret', async () => {
  const r = await call(handler, 'GET', '/api/public/auth-config');
  assert.equal(r.status, 200);
  assert.equal(r.body.url, 'https://example.invalid');
  assert.equal(r.body.anonKey, 'sb_publishable_test');
  assert.equal(r.raw.includes(process.env.SUPABASE_SERVICE_ROLE_KEY), false);
});

test('auth-config refuses to serve a service role key', async () => {
  await withEnv({ SUPABASE_ANON_KEY: undefined, SUPABASE_KEY: 'sb_secret_do_not_leak' }, async (fresh) => {
    const r = await call(fresh, 'GET', '/api/public/auth-config');
    assert.equal(r.status, 501);
    assert.equal(r.raw.includes('sb_secret_do_not_leak'), false);
  });
});

test('legacy anon JWTs are still accepted as publishable keys', async () => {
  const legacy = [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ role: 'anon', iss: 'supabase' })).toString('base64url'),
    'signature',
  ].join('.');
  await withEnv({ SUPABASE_ANON_KEY: legacy, SUPABASE_KEY: undefined }, async (fresh) => {
    const r = await call(fresh, 'GET', '/api/public/auth-config');
    assert.equal(r.status, 200);
    assert.equal(r.body.anonKey, legacy);
  });

  const serviceJwt = [
    Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url'),
    Buffer.from(JSON.stringify({ role: 'service_role', iss: 'supabase' })).toString('base64url'),
    'signature',
  ].join('.');
  await withEnv({ SUPABASE_ANON_KEY: serviceJwt, SUPABASE_KEY: undefined }, async (fresh) => {
    const r = await call(fresh, 'GET', '/api/public/auth-config');
    assert.equal(r.status, 501);
  });
});

test('today uses Asia/Bangkok calendar date', () => {
  assert.equal(handler.todayIso(new Date('2026-12-10T19:00:00Z')), '2026-12-11');
  assert.equal(handler.todayIso(new Date('2026-12-10T16:59:59Z')), '2026-12-10');
});

test('Supabase schema enables RLS without disabling it', () => {
  for (const file of ['supabase_schema.sql', 'supabase_smartbill_schema.sql', 'supabase_enable_rls.sql']) {
    const sql = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(sql, /enable row level security/i, file);
    assert.doesNotMatch(sql, /disable row level security/i, file);
  }
});

test('unused backup/restore routes and client methods are removed', async () => {
  const apiSource = fs.readFileSync(path.join(__dirname, '../api/index.js'), 'utf8');
  assert.equal(apiSource.includes('/api/backup'), false);
  assert.equal(apiSource.includes('/api/restore'), false);

  const clientSource = fs.readFileSync(path.join(__dirname, '../src/lib/api.ts'), 'utf8');
  assert.equal(clientSource.includes('/api/backup'), false);
  assert.equal(clientSource.includes('/api/restore'), false);

  for (const route of ['/api/backup', '/api/restore']) {
    const withToken = await call(handler, 'POST', route, {}, 'valid-token');
    assert.equal(withToken.status, 404, `${route} should be removed with a token`);
  }
  const noToken = await call(handler, 'POST', '/api/backup', {});
  assert.equal(noToken.status, 401);
});

test('the API never falls back to an anon key for data access', async () => {
  await withEnv({ SUPABASE_SERVICE_ROLE_KEY: '' }, async (fresh) => {
    const r = await call(fresh, 'GET', '/api/customers', undefined, 'valid-token');
    assert.equal(r.status, 500);
    assert.match(r.raw, /service role/i);
  });
});

test('notify API and UI are removed', async () => {
  const apiSource = fs.readFileSync(path.join(__dirname, '../src/lib/api.ts'), 'utf8');
  assert.equal(apiSource.includes('notifyCustomer'), false);
  assert.equal(fs.existsSync(path.join(__dirname, '../api/notify.js')), false);

  const r = await call(handler, 'POST', '/api/notify', { customerId: 'missing' }, 'valid-token');
  assert.equal(r.status, 404);
});

test('webhook and notify are removed and auth-gated', async () => {
  for (const route of ['/api/webhook', '/api/notify']) {
    const withToken = await call(handler, 'POST', route, { customerId: 'missing' }, 'valid-token');
    assert.equal(withToken.status, 404, `${route} should be removed with a token`);
  }

  const noTokenWebhook = await call(handler, 'POST', '/api/webhook', {});
  assert.equal(noTokenWebhook.status, 401);
  const noTokenNotify = await call(handler, 'POST', '/api/notify', { customerId: 'missing' });
  assert.equal(noTokenNotify.status, 401);
});
