require('dotenv').config({ path: '.env.local' });
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

// Credentials come from the environment — never hardcode keys in this file.
// Writes need the service role: RLS is enabled and the anon key has no policies.
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceRoleKey) {
  console.error('ต้องตั้ง SUPABASE_URL และ SUPABASE_SERVICE_ROLE_KEY ก่อนรัน migrate');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey);

// usage: node migrate.js [path/to/db.json]
const db = JSON.parse(fs.readFileSync(process.argv[2] || 'data/db.json', 'utf8'));

function cleanTs(v) {
  if (!v) return null;
  // Fix double-dash typo
  const fixed = v.replace(/--/g, '-');
  const d = new Date(fixed);
  if (isNaN(d.getTime())) return null;
  return d.toISOString();
}

async function migrate() {
  // 1. Customers
  const customers = db.customers.map(c => ({
    id: c.id, name: c.name, phone: c.phone || '', messenger: c.messenger || '',
    note: c.note || '', created_at: cleanTs(c.createdAt)
  }));
  const { error: ce } = await supabase.from('smartbill_customers').upsert(customers);
  if (ce) console.error('Customers error:', ce); else console.log('Customers migrated:', customers.length);

  // 2. Contracts
  const contracts = db.contracts.map(c => ({
    id: c.id, customer_id: c.customerId, item: c.item, monthly_amount: c.monthlyAmount,
    total_periods: c.totalPeriods, due_day: c.dueDay, down_payment: c.downPayment || 0,
    start_date: c.startDate, note: c.note || '', closed_at: cleanTs(c.closedAt),
    created_at: cleanTs(c.createdAt)
  }));
  const { error: cte } = await supabase.from('smartbill_contracts').upsert(contracts);
  if (cte) console.error('Contracts error:', cte); else console.log('Contracts migrated:', contracts.length);

  // 3. Installments
  const installments = [];
  for (const c of db.contracts) {
    for (const inst of (c.installments || [])) {
      installments.push({
        contract_id: c.id, no: inst.no, due_date: inst.dueDate, amount: inst.amount,
        status: inst.status || 'due', paid_at: cleanTs(inst.paidAt),
        payment_id: inst.paymentId || null
      });
    }
  }
  const { error: ie } = await supabase.from('smartbill_installments').upsert(installments, { onConflict: 'contract_id,no' });
  if (ie) console.error('Installments error:', ie); else console.log('Installments migrated:', installments.length);

  // 4. Payments
  // Build contract -> customer lookup
  const contractCustomer = {};
  for (const c of db.contracts) contractCustomer[c.id] = c.customerId;

  const payments = db.payments.map(p => ({
    id: p.id, contract_id: p.contractId,
    customer_id: p.customerId || contractCustomer[p.contractId] || '',
    installment_no: p.installmentNo, amount: p.amount, late_fee: p.lateFee || 0,
    method: p.method || 'cash', receipt_no: p.receiptNo,
    paid_at: cleanTs(p.paidAt), note: p.note || ''
  }));
  const { error: pe } = await supabase.from('smartbill_payments').upsert(payments);
  if (pe) console.error('Payments error:', pe); else console.log('Payments migrated:', payments.length);

  // 5. Settings
  if (db.settings) {
    // key must be 'main' — that is what api/index.js reads.
    const { error: se } = await supabase.from('smartbill_settings').upsert({ key: 'main', value: db.settings });
    if (se) console.error('Settings error:', se); else console.log('Settings migrated');
  }

  console.log('Migration complete!');
}

migrate().catch(console.error);
