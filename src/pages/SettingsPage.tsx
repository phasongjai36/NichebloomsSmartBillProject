import { useEffect, useState } from 'react';
import { Loader2, Save, DatabaseBackup, CheckCircle2 } from 'lucide-react';
import { api } from '../lib/api';
import { Settings } from '../types';

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { api.settings().then(setS).catch((e) => setError(e.message)); }, []);

  const save = async () => {
    if (!s) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.saveSettings(s);
      setS(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 1600);
    } catch (e: any) {
      setError(e?.message || 'บันทึกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  // backup is handled by the Supabase dashboard

  return (
    <div className="max-w-2xl space-y-5">
      {error && <div className="rounded-xl border border-danger-400/30 bg-danger-400/10 text-danger-400 text-sm px-4 py-3">{error}</div>}

      {/* billing settings */}
      <section className="rounded-2xl border border-ink-700 bg-ink-800 p-5 space-y-4">
        <h2 className="font-semibold text-sm">การเรียกเก็บเงิน</h2>
        {s && (
          <>
            <div className="grid sm:grid-cols-2 gap-3">
              <F label="เลขพร้อมเพย์ (เบอร์มือถือ 10 หลัก)">
                <input value={s.promptpayId} onChange={(e) => setS({ ...s, promptpayId: e.target.value })} className={inputCls} />
              </F>
              <F label="ชื่อผู้รับเงิน">
                <input value={s.promptpayName} onChange={(e) => setS({ ...s, promptpayName: e.target.value })} className={inputCls} />
              </F>
              <F label="ค่าปรับล่าช้า (บาท/วัน)">
                <input type="number" min={0} value={s.lateFeePerDay} onChange={(e) => setS({ ...s, lateFeePerDay: Number(e.target.value) })} className={inputCls} />
              </F>
              <F label="ค่าธรรมเนียมติดตาม (บาท เมื่อเกินกำหนด)">
                <input type="number" min={0} value={s.collectionFee} onChange={(e) => setS({ ...s, collectionFee: Number(e.target.value) })} className={inputCls} />
              </F>
            </div>
            <button onClick={save} disabled={busy}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gold-400 text-ink-900 text-sm font-semibold hover:bg-gold-300 disabled:opacity-40">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle2 className="w-4 h-4" /> : <Save className="w-4 h-4" />}
              {saved ? 'บันทึกแล้ว' : 'บันทึกการตั้งค่า'}
            </button>
          </>
        )}
      </section>

      {/* account */}
      <section className="rounded-2xl border border-ink-700 bg-ink-800 p-5 space-y-3">
        <h2 className="font-semibold text-sm">บัญชีผู้ใช้</h2>
        <p className="text-[12px] text-cream-50/50 leading-relaxed">
          เข้าสู่ระบบด้วย Google ผ่าน Supabase — จัดการหรือเพิกถอนสิทธิ์บัญชีได้ที่ Supabase Authentication
        </p>
      </section>

      {/* backup */}
      <section className="rounded-2xl border border-ink-700 bg-ink-800 p-5 space-y-3">
        <h2 className="font-semibold text-sm flex items-center gap-2"><DatabaseBackup className="w-4 h-4 text-gold-400" /> สำรอง / กู้คืนข้อมูล</h2>
        <p className="text-[12px] text-cream-50/50 leading-relaxed">
          การสำรอง/กู้คืนจากไฟล์ยังไม่รองรับในเวอร์ชันนี้ — สำรองข้อมูลจาก Supabase dashboard หรือฐานข้อมูลที่ระบบใช้งาน
        </p>
      </section>

      <p className="text-[11px] text-cream-50/30 leading-relaxed px-1">
        NicheBlooms Smart Bill · ข้อมูลจัดเก็บใน Supabase หรือไฟล์ local ตามสภาพแวดล้อมที่ทำงาน
      </p>
    </div>
  );
}

const inputCls = 'mt-1 w-full px-3 py-2.5 rounded-xl bg-ink-900 border border-ink-600 text-sm focus:outline-none focus:border-gold-400/60';

function F({ label, children }: any) {
  return <label className="block"><span className="text-xs text-cream-50/55">{label}</span>{children}</label>;
}
