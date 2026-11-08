'use client'
import { useState } from 'react'
import GearSheet from '@/components/gear/GearSheet'
import { Field, dateClass, primaryBtn, errMsg, localNow, localInputToInstant } from '@/components/gear/fields'

interface Props {
  label: string
  onConfirm: (instant: string) => Promise<void>
  onClose: () => void
}

export default function MarkDoneSheet({ label, onConfirm, onClose }: Props) {
  const [when, setWhen] = useState(localNow)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit() {
    setSaving(true); setError(null)
    try { await onConfirm(localInputToInstant(when)); onClose() }
    catch (e) { setError(errMsg(e)) }
    finally { setSaving(false) }
  }

  return (
    <GearSheet title={`${label} done`} onClose={onClose}>
      <p className="text-sm text-slate-500">The count for this reminder restarts from the date and time below — rides before then won't count.</p>
      <Field label="Done at">
        <input type="datetime-local" value={when} max={localNow()} onChange={e => setWhen(e.target.value)} className={dateClass} />
      </Field>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button onClick={submit} disabled={saving || !when} className={primaryBtn}>{saving ? 'Saving…' : 'Confirm'}</button>
    </GearSheet>
  )
}
