// Vercel serverless function — NicheBlooms Smart Bill Hub (raw Node.js, no Express)
const { createClient } = require('@supabase/supabase-js');
const QRCode = require('qrcode');
const crypto = require('crypto');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = supabaseUrl && supabaseServiceRoleKey ? createClient(supabaseUrl, supabaseServiceRoleKey) : null;

function cryptoId() { return crypto.randomUUID(); }
function defaultSettings() { return { promptpayId: process.env.PROMPTPAY_ID || '', promptpayName: process.env.PROMPTPAY_NAME || 'ชื่อผู้รับเงิน', lateFeePerDay: 50, collectionFee: 100 }; }
function todayIso(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
function addDays(iso, days) { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0,10); }
// Real calendar date in YYYY-MM-DD: Date.parse alone rolls 2026-02-30 over to March 2nd.
function isIsoDate(value) { const s=String(value); if(!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d=new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0,10)===s; }
function classifyPromptPayId(id) { const digits = String(id||'').replace(/\D/g,''); if (digits.length===10 && digits.startsWith('0')) return 'mobile'; if (digits.length===13) return 'citizen'; if (digits.length===15) return 'wallet'; return null; }
function describePromptPayProblem(id) { const digits = String(id||'').replace(/\D/g,''); return `เลขพร้อมเพย์ "${id}" ใช้ไม่ได้ (${digits.length} หลัก)`; }
function formatPromptPayDisplay(id) { const d = String(id||'').replace(/\D/g,''); if (d.length===10) return `${d.slice(0,3)}-${d.slice(3,6)}-${d.slice(6)}`; return id; }
function f(id, value) { return id + String(value.length).padStart(2,'0') + value; }
function serialize(xs) { return xs.filter(x=>!!x).join(''); }
function crc16(payload) { let crc=0xffff; for(let i=0;i<payload.length;i++){crc^=payload.charCodeAt(i)<<8;for(let j=0;j<8;j++){crc=crc&0x8000?((crc<<1)^0x1021)&0xffff:(crc<<1)&0xffff;}} return crc.toString(16).toUpperCase().padStart(4,'0'); }
function generatePromptPayPayload(promptPayId, amount) {
  const target = classifyPromptPayId(promptPayId);
  if (!target) throw new Error(describePromptPayProblem(promptPayId));
  const targetType = target==='wallet'?'03':target==='citizen'?'02':'01';
  const AID='A000000677010111';
  const numbers = String(promptPayId).replace(/\D/g,'');
  const formatted = numbers.length>=13 ? numbers : ('0000000000000'+numbers.replace(/^0/,'66')).slice(-13);
  const merchantInfo = serialize([f('00',AID), f(targetType,formatted)]);
  const data = serialize([f('00','01'), f('01',amount>0?'12':'11'), f('29',merchantInfo), f('58','TH'), f('53','764'), amount>0?f('54',amount.toFixed(2)):'']);
  const dataToCrc = data+'6304';
  return data+'6304'+crc16(dataToCrc);
}
function overdueDays(row, today=todayIso()) {
  if (!row || row.status==='paid' || !row.dueDate || row.dueDate>=today) return 0;
  const due = Date.parse(`${row.dueDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  return Math.max(0, Math.round((now - due) / 86400000));
}
function computeCharges(row, s, today=todayIso()) {
  const od = overdueDays(row,today);
  const lateFee = od>0 ? od*s.lateFeePerDay : 0;
  const collectionFee = od>0 ? s.collectionFee : 0;
  return { lateFee, collectionFee, totalDue: row.amount+lateFee+collectionFee };
}
function buildSchedule(startDate, dueDay, totalPeriods, monthlyAmount) {
  const rows=[]; const base=new Date(`${startDate}T00:00:00Z`);
  for(let no=1;no<=totalPeriods;no++){
    const month=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()+(no-1),1));
    const lastDay=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();
    const day=Math.min(dueDay,lastDay);
    rows.push({no, dueDate:`${month.getUTCFullYear()}-${String(month.getUTCMonth()+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`, amount:monthlyAmount, status:'due', paidAt:null, paymentId:null});
  }
  return rows;
}
async function loadDb() {
  if (!supabase) throw new Error('Supabase service role is not configured');
  const [custRes, contRes, instRes, payRes, settRes, legacyRes] = await Promise.all([
    supabase.from('smartbill_customers').select('*'),
    supabase.from('smartbill_contracts').select('*'),
    supabase.from('smartbill_installments').select('*'),
    supabase.from('smartbill_payments').select('*'),
    supabase.from('smartbill_settings').select('*').eq('key','main').maybeSingle(),
    // Legacy projects stored settings under 'app' (old migrate.js). Read it so the
    // live site keeps the real PromptPay instead of falling back to the defaults.
    supabase.from('smartbill_settings').select('*').eq('key','app').maybeSingle(),
  ]);
  const results = [
    ['customers', custRes],
    ['contracts', contRes],
    ['installments', instRes],
    ['payments', payRes],
    ['settings', settRes],
  ];
  for (const [name, result] of results) {
    if (result.error) throw new Error(`Supabase ${name}: ${result.error.message}`);
  }
  const customers=(custRes.data||[]).map(r=>({id:r.id,name:r.name,phone:r.phone||'',messenger:r.messenger||'',note:r.note||'',createdAt:r.created_at}));
  const contracts=(contRes.data||[]).map(r=>({id:r.id,customerId:r.customer_id,item:r.item,monthlyAmount:Number(r.monthly_amount),totalPeriods:r.total_periods,dueDay:r.due_day,downPayment:Number(r.down_payment)||0,startDate:r.start_date,note:r.note||'',closedAt:r.closed_at,createdAt:r.created_at,installments:[]}));
  for(const c of contracts){
    c.installments=(instRes.data||[]).filter(i=>i.contract_id===c.id).sort((a,b)=>a.no-b.no).map(i=>({no:i.no,dueDate:i.due_date,amount:Number(i.amount),status:i.status,paidAt:i.paid_at,paymentId:i.payment_id}));
  }
  const payments=(payRes.data||[]).map(r=>({id:r.id,contractId:r.contract_id,customerId:r.customer_id,installmentNo:r.installment_no,amount:Number(r.amount),lateFee:Number(r.late_fee)||0,method:r.method,receiptNo:r.receipt_no,paidAt:r.paid_at,note:r.note||''}));
  const stored=(settRes.data && settRes.data.value) || (legacyRes.data && legacyRes.data.value) || {};
  // One-time self-healing migration: projects created by the old migrate.js keep settings
  // under key 'app'. Copy that row to 'main' and drop it, so nobody has to run
  // `update smartbill_settings set key='main' where key='app'` by hand.
  if (!settRes.data && legacyRes.data) {
    const moved = await supabase.from('smartbill_settings').upsert({key:'main', value: legacyRes.data.value || {}});
    if (!moved.error) await supabase.from('smartbill_settings').delete().eq('key','app');
  }
  const settings={...defaultSettings(), ...stored};
  return {customers,contracts,payments,settings};
}
async function saveDb(db) {
  // Every write is checked: a failed upsert must not report success to the client.
  const must=async(promise,name)=>{ const r=await promise; if(r.error) throw new Error(`Supabase ${name}: ${r.error.message}`); return r; };
  // Settings first so a fresh project gets its row even if a later write fails.
  await must(supabase.from('smartbill_settings').upsert({key:'main',value:db.settings}),'settings');
  for(const c of db.customers){ await must(supabase.from('smartbill_customers').upsert({id:c.id,name:c.name,phone:c.phone||'',messenger:c.messenger||'',note:c.note||'',created_at:c.createdAt}),'customers'); }
  for(const c of db.contracts){
    await must(supabase.from('smartbill_contracts').upsert({id:c.id,customer_id:c.customerId,item:c.item,monthly_amount:c.monthlyAmount,total_periods:c.totalPeriods,due_day:c.dueDay,down_payment:c.downPayment||0,start_date:c.startDate,note:c.note||'',closed_at:c.closedAt,created_at:c.createdAt}),'contracts');
    for(const inst of c.installments){ await must(supabase.from('smartbill_installments').upsert({contract_id:c.id,no:inst.no,due_date:inst.dueDate,amount:inst.amount,status:inst.status,paid_at:inst.paidAt,payment_id:inst.paymentId},{onConflict:'contract_id,no'}),'installments'); }
  }
  for(const p of db.payments){ await must(supabase.from('smartbill_payments').upsert({id:p.id,contract_id:p.contractId,customer_id:p.customerId,installment_no:p.installmentNo,amount:p.amount,late_fee:p.lateFee||0,method:p.method,receipt_no:p.receiptNo,paid_at:p.paidAt,note:p.note||''}),'payments'); }
}
function buildBillMessage(bill, settings) {
  const msgLines = [
    '🌿 NICHE BLOOMS — แจ้งยอดค่างวด',
    `เลขที่: ${bill.receiptNo}`,
    `สำหรับ: คุณ${bill.customer.name}`,
    '',
    ...bill.items.map((it) =>
      `• ${it.item} (งวดที่ ${it.period}/${it.totalPeriods}) = ฿${it.monthly.toLocaleString('th-TH')}` +
      (it.overdueDays > 0 ? `\n   เกินกำหนด ${it.overdueDays} วัน — ค่าปรับ ฿${it.lateFee.toLocaleString('th-TH')} + ค่าติดตาม ฿${it.collectionFee.toLocaleString('th-TH')}` : '')
    ),
    '',
    `ยอดรวมที่ต้องชำระ: ฿${bill.total.toLocaleString('th-TH')}`,
    `พร้อมเพย์: ${settings.promptpayName} (${formatPromptPayDisplay(settings.promptpayId)})`,
    'ชำระแล้วส่งสลิปมาแจ้งได้เลยนะคะ 🌸 ขอบคุณค่ะ',
  ];
  return msgLines.join('\n');
}

function customerWithSummary(db,c){
  const contracts=db.contracts.filter(x=>x.customerId===c.id&&!x.closedAt);
  const today=todayIso(); let dueCount=0,overdueCount=0,dueTotal=0;
  for(const ct of contracts){ for(const inst of ct.installments){ if(inst.status==='paid'||inst.dueDate>today) continue; const ch=computeCharges(inst,db.settings); dueCount++; dueTotal+=ch.totalDue; if(overdueDays(inst,today)>0) overdueCount++; } }
  return {...c,dueCount,overdueCount,dueTotal,activeContracts:contracts.length};
}
function httpError(status,message){ const e=new Error(message); e.status=status; return e; }
function parseBody(req){
  return new Promise((resolve,reject)=>{
    const MAX_BODY=1_000_000; let body=''; let size=0;
    req.on('data',chunk=>{ size+=chunk.length; if(size>MAX_BODY){ req.destroy(); return reject(httpError(413,'ข้อมูลที่ส่งใหญ่เกินไป')); } body+=chunk; });
    req.on('end',()=>{ if(!body) return resolve({}); try{ resolve(JSON.parse(body)); }catch(e){ reject(httpError(400,'รูปแบบ JSON ไม่ถูกต้อง')); } });
    req.on('error',reject);
  });
}
function sendJson(res,status,data){ res.statusCode=status; res.setHeader('Content-Type','application/json; charset=utf-8'); res.end(JSON.stringify(data)); }
function generateToken(){ return crypto.randomBytes(32).toString('hex'); }

// The browser config may only carry a *publishable* key. A deployment that wires
// the service role (or an sb_secret_ key) into SUPABASE_ANON_KEY / SUPABASE_KEY by
// mistake must not leak it, so the key is checked by shape — legacy anon keys are
// JWTs with role "anon", new ones start with sb_publishable_.
function isPublishableKey(key) {
  const value = String(key || '');
  if (!value) return false;
  if (value.startsWith('sb_publishable_')) return true;
  if (value.startsWith('sb_secret_')) return false;
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return payload?.role === 'anon';
  } catch {
    return false;
  }
}

function publicSupabaseKey() {
  return [process.env.SUPABASE_ANON_KEY, process.env.SUPABASE_KEY].find(isPublishableKey) || null;
}

const authSupabaseKey = publicSupabaseKey();
const authSupabase = supabaseUrl && authSupabaseKey
  ? createClient(supabaseUrl, authSupabaseKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;

// Only these Google accounts may use the dashboard. An empty list lets nobody in —
// publishing the Google app must never be enough on its own.
function allowedEmails() {
  return String(process.env.ALLOWED_EMAILS || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
}

// Verifying a token costs a Supabase round trip; remember the answer for a minute
// so a burst of dashboard requests does not call /auth/v1/user every time.
const TOKEN_CACHE_TTL_MS = 60 * 1000;
const TOKEN_CACHE_MAX = 50;
const tokenCache = new Map();

function rememberVerification(token, result) {
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.clear();
  tokenCache.set(token, { result, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
}

// 'ok'          — a real session from an allow-listed account
// 'invalid'     — no token, expired token, or a token Supabase does not know
// 'not_allowed' — a real session, but the account is not on ALLOWED_EMAILS
async function verifySupabaseToken(token) {
  const cached = tokenCache.get(token);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  if (!authSupabase) return 'invalid';
  let result = 'invalid';
  try {
    const { data, error } = await authSupabase.auth.getUser(token);
    const email = String(data?.user?.email || '').toLowerCase();
    if (!error && email) {
      const allow = allowedEmails();
      if (!allow.length) {
        // fail closed, but make the misconfiguration visible in the server log
        console.warn('[auth] ALLOWED_EMAILS is empty — every sign-in is rejected');
        result = 'invalid';
      } else {
        result = allow.includes(email) ? 'ok' : 'not_allowed';
      }
    }
  } catch {
    result = 'invalid';
  }
  rememberVerification(token, result);
  return result;
}

async function checkAuth(req) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return 'invalid';
  return verifySupabaseToken(token);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  const method = req.method;
  // Auth gate: only /api (health), the public payee card and the OAuth client
  // config are open; everything else needs a valid Supabase session.
  const isPublic = path === '/api' || path === '/api/public/settings' || path === '/api/public/auth-config' || path === '/api/public/db-status';
  if (!isPublic) {
    const auth = await checkAuth(req);
    if (auth === 'not_allowed') {
      return sendJson(res, 403, { error: 'บัญชีนี้ไม่ได้รับอนุญาตให้เข้าใช้งาน' });
    }
    if (auth !== 'ok') {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
  }
  try {
    if (path==='/api' && method==='GET') return sendJson(res,200,{status:'ok',app:'NicheBlooms Smart Bill'});
    // Public client config for Supabase Google OAuth. Only the project URL and the
    // publishable (anon) key leave the server — never the service role key.
    if (path==='/api/public/auth-config' && method==='GET') {
      const projectUrl = supabaseUrl;
      const anonKey = publicSupabaseKey();
      if (!projectUrl || !anonKey) return sendJson(res,501,{error:'ยังไม่ได้ตั้งค่า Supabase สำหรับการเข้าสู่ระบบ (SUPABASE_URL / SUPABASE_ANON_KEY)'});
      return sendJson(res,200,{url:projectUrl,anonKey});
    }
    // Deploy/health check: says which Supabase project this deployment points at and
    // whether it is empty. Exposes counts only (no customer data) so a deployment that
    // accidentally points at a blank database is easy to spot.
    if (path==='/api/public/db-status' && method==='GET') {
      if(!supabase) return sendJson(res,503,{error:'ยังไม่ได้ตั้งค่า Supabase (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)'});
      const [custRes,contRes]=await Promise.all([
        supabase.from('smartbill_customers').select('id',{count:'exact',head:true}),
        supabase.from('smartbill_contracts').select('id',{count:'exact',head:true}),
      ]);
      if(custRes.error||contRes.error){
        return sendJson(res,500,{error:`Supabase ${custRes.error?'customers':'contracts'}: ${(custRes.error||contRes.error).message}`});
      }
      let projectRef=''; try{ projectRef=new URL(supabaseUrl).hostname.split('.')[0]; }catch{}
      const customers=custRes.count??0, contracts=contRes.count??0;
      // Fewer than 2 customers usually means a wrong/blank Supabase project.
      const minCustomers=2;
      return sendJson(res,200,{projectRef,customers,contracts,minCustomers,empty:customers===0||contracts===0||customers<minCustomers,checkedAt:new Date().toISOString()});
    }
    // Static pages (admin-generator, receipts) cannot hold a session token, so they read
    // the payee from here instead of hardcoding a PromptPay number. Two fields only:
    // the same values the receipts already print on screen.
    if (path==='/api/public/settings' && method==='GET') {
      const db=await loadDb();
      return sendJson(res,200,{promptpayName:db.settings.promptpayName});
    }
    if (path==='/api/overview' && method==='GET') {
      const db=await loadDb(); const today=todayIso(); const thisMonth=today.slice(0,7);
      const overdue=[],upcoming=[];
      for(const c of db.contracts){ if(c.closedAt) continue; const customer=db.customers.find(x=>x.id===c.customerId);
        for(const inst of c.installments){ if(inst.status==='paid') continue; const ch=computeCharges(inst,db.settings); const entry={contract:c,installment:inst,overdueDays:overdueDays(inst),totalDue:ch.totalDue,customerName:customer?.name||'?'}; if(inst.dueDate<today) overdue.push(entry); else if(inst.dueDate<=addDays(today,7)) upcoming.push(entry); } }
      overdue.sort((a,b)=>b.overdueDays-a.overdueDays); upcoming.sort((a,b)=>a.installment.dueDate.localeCompare(b.installment.dueDate));
      const collectedThisMonth=db.payments.filter(p=>p.paidAt&&p.paidAt.slice(0,7)===thisMonth).reduce((s,p)=>s+p.amount+p.lateFee,0);
      const overdueTotal=overdue.reduce((s,q)=>s+q.totalDue,0);
      const trend=[]; const base=new Date(`${todayIso()}T00:00:00Z`);
      for(let i=5;i>=0;i--){ const d=new Date(Date.UTC(base.getUTCFullYear(),base.getUTCMonth()-i,1)); const key=`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}`; trend.push({month:d.toLocaleDateString('th-TH',{month:'short',timeZone:'Asia/Bangkok'}),amount:db.payments.filter(p=>p.paidAt&&p.paidAt.slice(0,7)===key).reduce((s,p)=>s+p.amount+p.lateFee,0)}); }
      const q2r=q=>({contractId:q.contract.id,customerId:q.contract.customerId,customerName:q.customerName,item:q.contract.item,period:q.installment.no,totalPeriods:q.contract.totalPeriods,dueDate:q.installment.dueDate,amount:q.installment.amount,overdueDays:q.overdueDays,totalDue:q.totalDue});
      return sendJson(res,200,{today,stats:{collectedThisMonth,overdueTotal,overdueCount:overdue.length,upcomingCount:upcoming.length,activeCustomers:new Set(db.contracts.filter(c=>!c.closedAt).map(c=>c.customerId)).size,activeContracts:db.contracts.filter(c=>!c.closedAt).length},overdue:overdue.slice(0,20).map(q2r),upcoming:upcoming.slice(0,20).map(q2r),trend});
    }
    if (path==='/api/customers' && method==='GET') { const db=await loadDb(); return sendJson(res,200,db.customers.map(c=>customerWithSummary(db,c))); }
    if (path==='/api/customers' && method==='POST') {
      const body=await parseBody(req); const db=await loadDb();
      if(!String(body.name||'').trim()) return sendJson(res,400,{error:'กรอกชื่อลูกค้า'});
      const c={id:cryptoId(),name:String(body.name).trim(),phone:body.phone||'',messenger:body.messenger||'',note:body.note||'',createdAt:new Date().toISOString()};
      db.customers.push(c); await saveDb(db); return sendJson(res,200,customerWithSummary(db,c));
    }
    if (path.match(/^\/api\/customers\/[^/]+$/) && method==='GET') {
      const id=path.split('/')[3]; const db=await loadDb(); const c=db.customers.find(x=>x.id===id);
      if(!c) return sendJson(res,404,{error:'ไม่พบลูกค้า'});
      const contracts=db.contracts.filter(x=>x.customerId===c.id); const payments=db.payments.filter(p=>p.customerId===c.id).sort((a,b)=>(b.paidAt||'').localeCompare(a.paidAt||''));
      return sendJson(res,200,{...customerWithSummary(db,c),contracts,payments});
    }
    if (path.match(/^\/api\/customers\/[^/]+$/) && method==='PUT') {
      const id=path.split('/')[3]; const body=await parseBody(req); const db=await loadDb(); const c=db.customers.find(x=>x.id===id);
      if(!c) return sendJson(res,404,{error:'ไม่พบลูกค้า'});
      if(body.name!==undefined){ const n=String(body.name).trim(); if(!n) return sendJson(res,400,{error:'กรอกชื่อลูกค้า'}); c.name=n; }
      if(body.phone!==undefined) c.phone=body.phone; if(body.messenger!==undefined) c.messenger=body.messenger; if(body.note!==undefined) c.note=body.note;
      await saveDb(db); return sendJson(res,200,customerWithSummary(db,c));
    }
    if (path.match(/^\/api\/customers\/[^/]+$/) && method==='DELETE') {
      const id=path.split('/')[3]; const db=await loadDb();
      // Keep financial history: a customer row cannot be deleted while contracts still point at it.
      if(db.contracts.some(c=>c.customerId===id)) return sendJson(res,400,{error:'ลบไม่ได้ — ลูกค้ามีประวัติสัญญา/การชำระอยู่'});
      db.customers=db.customers.filter(x=>x.id!==id);
      const del=await supabase.from('smartbill_customers').delete().eq('id',id);
      if(del.error) throw new Error(`Supabase customers: ${del.error.message}`);
      return sendJson(res,200,{ok:true});
    }
    if (path==='/api/contracts' && method==='POST') {
      const body=await parseBody(req); const db=await loadDb();
      if(!db.customers.some(c=>c.id===body.customerId)) return sendJson(res,400,{error:'เลือกลูกค้าก่อน'});
      const monthly=Number(body.monthlyAmount), periods=Number(body.totalPeriods), day=Number(body.dueDay);
      if(!(monthly>0)||!(periods>=1&&periods<=60)||!(day>=1&&day<=31)) return sendJson(res,400,{error:'ข้อมูลสัญญาไม่ถูกต้อง'});
      const start=String(body.startDate||todayIso());
      if(!isIsoDate(start)) return sendJson(res,400,{error:'วันที่เริ่มสัญญาไม่ถูกต้อง (YYYY-MM-DD)'});
      const downPayment=Number(body.downPayment)||0;
      if(downPayment<0) return sendJson(res,400,{error:'เงินดาวน์ติดลบไม่ได้'});
      const contract={id:cryptoId(),customerId:body.customerId,item:String(body.item||'').trim()||'ไม่ระบุ',monthlyAmount:monthly,totalPeriods:periods,dueDay:day,downPayment,startDate:start,note:body.note||'',closedAt:null,createdAt:new Date().toISOString(),installments:buildSchedule(start,day,periods,monthly)};
      db.contracts.push(contract); await saveDb(db); return sendJson(res,200,contract);
    }
    if (path.match(/^\/api\/contracts\/[^/]+\/close$/) && method==='PUT') {
      const id=path.split('/')[3]; const db=await loadDb(); const c=db.contracts.find(x=>x.id===id);
      if(!c) return sendJson(res,404,{error:'ไม่พบสัญญา'}); c.closedAt=new Date().toISOString(); await saveDb(db); return sendJson(res,200,{ok:true});
    }
    if (path.match(/^\/api\/contracts\/[^/]+\/reopen$/) && method==='PUT') {
      const id=path.split('/')[3]; const db=await loadDb(); const c=db.contracts.find(x=>x.id===id);
      if(!c) return sendJson(res,404,{error:'ไม่พบสัญญา'}); c.closedAt=null; await saveDb(db); return sendJson(res,200,{ok:true});
    }
    if (path.match(/^\/api\/installments\/[^/]+\/\d+$/) && method==='PUT') {
      const parts=path.split('/'); const contractId=parts[3], no=Number(parts[4]); const body=await parseBody(req); const db=await loadDb();
      const c=db.contracts.find(x=>x.id===contractId); if(!c) return sendJson(res,404,{error:'ไม่พบสัญญา'});
      const inst=c.installments.find(i=>i.no===no); if(!inst) return sendJson(res,404,{error:'ไม่พบงวด'});
      if(inst.status==='paid') return sendJson(res,400,{error:'งวดนี้ชำระแล้ว'});
      if(body.dueDate!==undefined){ const due=String(body.dueDate); if(!isIsoDate(due)) return sendJson(res,400,{error:'รูปแบบวันครบกำหนดไม่ถูกต้อง (YYYY-MM-DD)'}); inst.dueDate=due; }
      if(body.amount!==undefined){ const amt=Number(body.amount); if(!Number.isFinite(amt)||amt<=0) return sendJson(res,400,{error:'ยอดงวดต้องมากกว่า 0'}); inst.amount=amt; }
      await saveDb(db); return sendJson(res,200,inst);
    }
    if (path==='/api/payments' && method==='POST') {
      const body=await parseBody(req);
      // Only the contract and the installment being paid are read and written.
      // Going through loadDb/saveDb here rewrote every row of the database one
      // request at a time, so each save got slower as the data grew.
      const contractId=String(body.contractId||'');
      const contRes=await supabase.from('smartbill_contracts').select('id,customer_id').eq('id',contractId).maybeSingle();
      if (contRes.error) throw new Error(`Supabase contracts: ${contRes.error.message}`);
      const c=contRes.data; if(!c) return sendJson(res,404,{error:'ไม่พบสัญญา'});
      const no=Number(body.installmentNo); let inst=null;
      if (Number.isInteger(no)) {
        const instRes=await supabase.from('smartbill_installments').select('*').eq('contract_id',contractId).eq('no',no).maybeSingle();
        if (instRes.error) throw new Error(`Supabase installments: ${instRes.error.message}`);
        inst=instRes.data;
      }
      if(!inst) return sendJson(res,404,{error:'ไม่พบงวด'});
      if(inst.status==='paid') return sendJson(res,400,{error:'งวดนี้ถูกบันทึกชำระแล้ว'});
      const amt=Number(body.amount), fee=Number(body.lateFee)||0; if(!(amt>0)) return sendJson(res,400,{error:'ยอดเงินต้องมากกว่า 0'});
      const m=String(body.method||'cash'); if(!['cash','transfer','promptpay','other'].includes(m)) return sendJson(res,400,{error:'วิธีชำระไม่ถูกต้อง'});
      const payment={id:cryptoId(),contractId:c.id,customerId:c.customer_id,installmentNo:inst.no,amount:amt,lateFee:fee,method:m,receiptNo:`RCP-${todayIso().replace(/-/g,'')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,paidAt:new Date().toISOString(),note:body.note||''};
      const ins=await supabase.from('smartbill_payments').insert({id:payment.id,contract_id:payment.contractId,customer_id:payment.customerId,installment_no:payment.installmentNo,amount:payment.amount,late_fee:payment.lateFee,method:payment.method,receipt_no:payment.receiptNo,paid_at:payment.paidAt,note:payment.note});
      if (ins.error) throw new Error(`Supabase payments: ${ins.error.message}`);
      // The installment is marked paid only while it is still due, so two quick
      // clicks cannot record the same installment twice.
      const upd=await supabase.from('smartbill_installments').update({status:'paid',paid_at:payment.paidAt,payment_id:payment.id}).eq('contract_id',contractId).eq('no',inst.no).eq('status','due').select('no');
      if (upd.error || !upd.data?.length) {
        await supabase.from('smartbill_payments').delete().eq('id',payment.id);
        if (upd.error) throw new Error(`Supabase installments: ${upd.error.message}`);
        return sendJson(res,400,{error:'งวดนี้ถูกบันทึกชำระแล้ว'});
      }
      return sendJson(res,200,payment);
    }
    if (path.match(/^\/api\/payments\/[^/]+$/) && method==='DELETE') {
      const id=path.split('/')[3]; const db=await loadDb(); const p=db.payments.find(x=>x.id===id);
      if(!p) return sendJson(res,404,{error:'ไม่พบรายการชำระ'});
      // Delete the payment row first: leaving it behind makes the money count twice.
      const del=await supabase.from('smartbill_payments').delete().eq('id',id);
      if(del.error) throw new Error(`Supabase payments: ${del.error.message}`);
      const c=db.contracts.find(x=>x.id===p.contractId); const inst=c?.installments.find(i=>i.no===p.installmentNo);
      if(inst&&inst.paymentId===p.id){ inst.status='due'; inst.paidAt=null; inst.paymentId=null; }
      db.payments=db.payments.filter(x=>x.id!==p.id); await saveDb(db); return sendJson(res,200,{ok:true});
    }
    if (path==='/api/payments' && method==='GET') {
      const db=await loadDb(); const customerId=url.searchParams.get('customerId'); const month=url.searchParams.get('month');
      let rows=[...db.payments].sort((a,b)=>(b.paidAt||'').localeCompare(a.paidAt||''));
      if(customerId) rows=rows.filter(p=>p.customerId===customerId); if(month) rows=rows.filter(p=>p.paidAt&&p.paidAt.slice(0,7)===month);
      return sendJson(res,200,rows.map(p=>({...p,customerName:db.customers.find(c=>c.id===p.customerId)?.name||'?',item:db.contracts.find(c=>c.id===p.contractId)?.item||'?'})));
    }
    if (path==='/api/bills/preview' && method==='POST') {
      const body=await parseBody(req); const db=await loadDb(); const c=db.contracts.find(x=>x.id===body.contractId);
      if(!c) return sendJson(res,404,{error:'ไม่พบสัญญา'});
      const customer=db.customers.find(x=>x.id===c.customerId); if(!customer) return sendJson(res,404,{error:'ไม่พบลูกค้า'});
      const nos=Array.isArray(body.installmentNos)?body.installmentNos:[Number(body.installmentNos)];
      const rows=nos.map(no=>{const inst=c.installments.find(i=>i.no===Number(no)); return inst?{contract:c,installment:inst}:null;}).filter(Boolean);
      if(!rows.length) return sendJson(res,400,{error:'เลือกงวดอย่างน้อย 1 งวด'});
      const total=rows.reduce((s,{installment})=>s+computeCharges(installment,db.settings).totalDue,0);
      const items=rows.map(({contract,installment})=>({contractId:contract.id,item:contract.item,period:installment.no,totalPeriods:contract.totalPeriods,monthly:installment.amount,overdueDays:overdueDays(installment),lateFee:computeCharges(installment,db.settings).lateFee,collectionFee:computeCharges(installment,db.settings).collectionFee,totalDue:computeCharges(installment,db.settings).totalDue}));
      let qrPayload=null,qrError=null; const s=db.settings;
      if(!classifyPromptPayId(s.promptpayId)) qrError=describePromptPayProblem(s.promptpayId);
      else { try{ qrPayload=generatePromptPayPayload(s.promptpayId,total); }catch(e){ qrError=e?.message||'สร้าง QR พร้อมเพย์ไม่สำเร็จ'; } }
      const bill={receiptNo:`NB-${todayIso().replace(/-/g,'')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,customer,items,total,promptPayId:s.promptpayId,promptPayDisplay:formatPromptPayDisplay(s.promptpayId),payeeName:s.promptpayName,qrPayload,qrError,issueDate:todayIso()};
      return sendJson(res,200,{bill,messageText:buildBillMessage(bill,s)});
    }
    if (path==='/api/bills/preview-customer' && method==='POST') {
      const body=await parseBody(req); const db=await loadDb(); const customer=db.customers.find(x=>x.id===body.customerId);
      if(!customer) return sendJson(res,404,{error:'ไม่พบลูกค้า'});
      const rows=[]; const today=todayIso();
      for(const contract of db.contracts){ if(contract.customerId!==body.customerId||contract.closedAt) continue; for(const installment of contract.installments){ if(installment.status!=='paid'&&installment.dueDate<=today) rows.push({contract,installment}); } }
      if(!rows.length) return sendJson(res,400,{error:'ลูกค้านี้ไม่มีงวดค้างชำระ'});
      rows.sort((a,b)=>a.installment.dueDate.localeCompare(b.installment.dueDate)||a.contract.item.localeCompare(b.contract.item));
      const total=rows.reduce((s,{installment})=>s+computeCharges(installment,db.settings).totalDue,0);
      const items=rows.map(({contract,installment})=>({contractId:contract.id,item:contract.item,period:installment.no,totalPeriods:contract.totalPeriods,monthly:installment.amount,overdueDays:overdueDays(installment),lateFee:computeCharges(installment,db.settings).lateFee,collectionFee:computeCharges(installment,db.settings).collectionFee,totalDue:computeCharges(installment,db.settings).totalDue}));
      let qrPayload=null,qrError=null; const s=db.settings;
      if(!classifyPromptPayId(s.promptpayId)) qrError=describePromptPayProblem(s.promptpayId);
      else { try{ qrPayload=generatePromptPayPayload(s.promptpayId,total); }catch(e){ qrError=e?.message||'สร้าง QR พร้อมเพย์ไม่สำเร็จ'; } }
      const bill={receiptNo:`NB-${todayIso().replace(/-/g,'')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,customer,items,total,promptPayId:s.promptpayId,promptPayDisplay:formatPromptPayDisplay(s.promptpayId),payeeName:s.promptpayName,qrPayload,qrError,issueDate:todayIso()};
      return sendJson(res,200,{bill,messageText:buildBillMessage(bill,s)});
    }
    if (path==='/api/bills/qr' && method==='POST') {
      const body=await parseBody(req); if(!body.payload) return sendJson(res,400,{error:'payload required'});
      try { const url=await QRCode.toDataURL(String(body.payload),{width:480,margin:1,errorCorrectionLevel:'M'}); return sendJson(res,200,{dataUrl:url}); }
      catch(e){ return sendJson(res,400,{error:e?.message||'QR failed'}); }
    }
    if (path==='/api/settings' && method==='GET') { const db=await loadDb(); return sendJson(res,200,db.settings); }
    if (path==='/api/settings' && method==='PUT') {
      const body=await parseBody(req); const db=await loadDb();
      if(body.promptpayId!==undefined) db.settings.promptpayId=String(body.promptpayId).trim();
      if(body.promptpayName!==undefined) db.settings.promptpayName=String(body.promptpayName).trim();
      if(body.lateFeePerDay!==undefined){ const v=Number(body.lateFeePerDay); if(!Number.isFinite(v)||v<0) return sendJson(res,400,{error:'ค่าปรับต่อวันต้องเป็นตัวเลขไม่ติดลบ'}); db.settings.lateFeePerDay=v; }
      if(body.collectionFee!==undefined){ const v=Number(body.collectionFee); if(!Number.isFinite(v)||v<0) return sendJson(res,400,{error:'ค่าติดตามต้องเป็นตัวเลขไม่ติดลบ'}); db.settings.collectionFee=v; }
      await saveDb(db); return sendJson(res,200,db.settings);
    }
    if (path==='/api/collect' && method==='GET') {
      const db=await loadDb(); const month=String(url.searchParams.get('month')||todayIso().slice(0,7));
      const rows=[];
      for(const contract of db.contracts){ if(contract.closedAt) continue; const customer=db.customers.find(x=>x.id===contract.customerId);
        for(const installment of contract.installments){ if(installment.status==='paid'||!installment.dueDate||installment.dueDate.slice(0,7)!==month) continue;
          const ch=computeCharges(installment,db.settings); rows.push({contractId:contract.id,customerId:contract.customerId,customerName:customer?.name||'?',item:contract.item,period:installment.no,totalPeriods:contract.totalPeriods,dueDay:contract.dueDay,dueDate:installment.dueDate,amount:installment.amount,overdueDays:overdueDays(installment),totalDue:ch.totalDue}); } }
      rows.sort((a,b)=>a.dueDay-b.dueDay||a.customerName.localeCompare(b.customerName)||a.item.localeCompare(b.item));
      return sendJson(res,200,{month,rows});
    }
    return sendJson(res,404,{error:'Not found',path});
  } catch(e) { const status=(e?.status>=400&&e?.status<500)?e.status:500; if(status===500) console.error(e); return sendJson(res,status,{error:e?.message||'Internal error'}); }
}

module.exports = async (req,res) => { await handle(req,res); };
module.exports.todayIso = todayIso;