'use client';

import { useEffect, useState } from 'react';
import { ChefHat } from 'lucide-react';
import { Card, CardTitle, CardDescription } from '@/components/ui/card';
import { useTenantInfo } from '@/contexts/tenant-context';

/** Settings > Kitchen. Many restaurants have no kitchen screen, so the Kitchen Display can be switched off. */
export function KitchenSettingsCard() {
  const { reload } = useTenantInfo();
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/settings/kitchen')
      .then((res) => (res.ok ? res.json() : Promise.reject(res.status)))
      .then((data: { kdsEnabled: boolean }) => { if (active) { setEnabled(data.kdsEnabled); setLoaded(true); } })
      .catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, []);

  const change = async (next: boolean) => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch('/api/settings/kitchen', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kdsEnabled: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMessage({ ok: false, text: res.status < 500 && typeof data.error === 'string' ? data.error : 'Could not save. Nothing was changed, please try again.' });
        return;
      }
      setEnabled(next);
      setMessage({ ok: true, text: next ? 'Kitchen Display is on.' : 'Kitchen Display is off.' });
      reload(); // the menu and the orders screen read this from the tenant info
    } catch {
      setMessage({ ok: false, text: 'Could not reach the server. Nothing was changed, please try again.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card hover={false}>
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 bg-terra rounded-lg flex items-center justify-center">
          <ChefHat className="w-5 h-5 text-white" aria-hidden="true" />
        </div>
        <div>
          <CardTitle>Kitchen</CardTitle>
          <CardDescription>Choose how orders reach your kitchen.</CardDescription>
        </div>
      </div>

      {loadFailed && (
        <p role="alert" className="mb-4 rounded-lg bg-terra-pale px-4 py-3 text-sm text-terra">Could not load your kitchen settings. Refresh the page to try again.</p>
      )}

      <label className="flex items-start gap-3 text-sm text-ink cursor-pointer">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4 accent-teal-700"
          checked={enabled}
          disabled={!loaded || saving}
          onChange={(e) => change(e.target.checked)}
        />
        <span>
          <span className="font-semibold">Use the Kitchen Display</span>
          <span className="block text-ink-muted mt-0.5">
            Orders appear on a kitchen screen and the kitchen marks them preparing and ready. Switch this off if your kitchen works from
            printed slips or the waiter calls orders out. The Kitchen Display is then hidden, and waiters can mark an order served as soon as it is placed.
          </span>
        </span>
      </label>

      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`mt-4 rounded-lg px-4 py-3 text-sm ${message.ok ? 'bg-sage-pale text-sage-deep' : 'bg-terra-pale text-terra'}`}>{message.text}</p>
      )}
    </Card>
  );
}
