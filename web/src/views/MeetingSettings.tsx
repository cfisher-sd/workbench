import { useState } from 'react';
import { SYSTEM_SOUNDS, type SystemSound } from '../../../shared/calendar.ts';
import type { MeetingSettings as MS, Settings } from '../../../shared/settings.ts';
import { api } from '../api.ts';

/** Settings → Meetings: when warnings come and how they sound. */
export function MeetingSettings({ settings, save }: { settings: Settings; save: (s: Settings) => Promise<void> }) {
  const m = settings.meetings;
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<MS>) => save({ ...settings, meetings: { ...m, ...patch } });
  const minutes = (v: string) => Math.max(1, Math.min(60, Math.round(Number(v)) || 1));
  const act = (p: Promise<unknown>) => p.then(() => setError(null), (e: Error) => setError(e.message));

  return (
    <div className="card">
      <h2>Meeting warnings</h2>
      <p className="muted">
        A banner on every page, a macOS notification and a sound, before each meeting you’ve accepted (your own events count). Not for maybe,
        no reply, declined or all-day events. Sample data never warns.
      </p>
      <div className="form-grid">
        <label htmlFor="first-min">First warning</label>
        <span>
          <input id="first-min" type="number" min={1} max={60} className="num" value={m.firstWarningMinutes} onChange={(e) => set({ firstWarningMinutes: minutes(e.target.value) })} /> minutes
          before
        </span>
        <label htmlFor="final-min">Final warning</label>
        <span>
          <input id="final-min" type="number" min={1} max={60} className="num" value={m.finalWarningMinutes} onChange={(e) => set({ finalWarningMinutes: minutes(e.target.value) })} /> minutes
          before
        </span>
        <span>Notifications</span>
        <label className="check">
          <input type="checkbox" checked={m.notifications} onChange={(e) => set({ notifications: e.target.checked })} />
          macOS notification with each warning
        </label>
        <span>Sound</span>
        <label className="check">
          <input type="checkbox" checked={m.sound} onChange={(e) => set({ sound: e.target.checked })} />
          Play a sound with each warning
        </label>
        <label htmlFor="first-sound">First sound</label>
        <span className="row-actions">
          <SoundPick id="first-sound" value={m.firstSound} onChange={(v) => set({ firstSound: v })} />
          <button type="button" className="btn small" onClick={() => act(api.testSound('first'))}>
            Play
          </button>
        </span>
        <label htmlFor="final-sound">Final sound</label>
        <span className="row-actions">
          <SoundPick id="final-sound" value={m.finalSound} onChange={(v) => set({ finalSound: v })} />
          <button type="button" className="btn small" onClick={() => act(api.testSound('final'))}>
            Play
          </button>
        </span>
        <label htmlFor="volume">Volume</label>
        <input id="volume" type="range" min={0} max={1} step={0.05} value={m.volume} onChange={(e) => set({ volume: Number(e.target.value) })} />
        <span>Quiet hours</span>
        <label className="check">
          <input type="checkbox" checked={m.workHoursOnly} onChange={(e) => set({ workHoursOnly: e.target.checked })} />
          Only sound and notify for meetings that start Mon–Fri, 8 am–7 pm
        </label>
      </div>
      <button type="button" className="btn" onClick={() => act(api.testWarning())}>
        Send a test warning
      </button>
      <p className="muted small">
        The first notification may ask for permission. macOS lists Workbench’s notifications under Script Editor in System Settings → Notifications.
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function SoundPick({ id, value, onChange }: { id: string; value: SystemSound; onChange: (v: SystemSound) => void }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as SystemSound)}>
      {SYSTEM_SOUNDS.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </select>
  );
}
