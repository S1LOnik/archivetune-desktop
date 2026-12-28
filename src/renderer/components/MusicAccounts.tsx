import React, { useEffect, useState } from 'react';
import { musicSources, type MusicSource, type MusicStatus } from '../../shared/musicSources';
import { usePlayerStore } from '../store';
import { create } from 'zustand';
import StyledSelect from './StyledSelect';

const useAccounts = create<{ status?: MusicStatus; setStatus: (status: MusicStatus) => void }>(
  set => ({ setStatus: status => set({ status }) }),
);

export function useMusicStatus() {
  const accounts = useAccounts();
  useEffect(() => {
    if (useAccounts.getState().status) return;
    window.electronAPI?.providers.musicStatus().then(status => {
      if (!useAccounts.getState().status) useAccounts.getState().setStatus(status);
    }).catch(() => {});
  }, []);
  return accounts;
}

const countries = 'US GB DE FR CA AU AT BE BR CH CN CZ DK ES FI GR HU ID IE IL IN IT JP KR KZ MX NL NO NZ PL PT RO RU SE SG TR TW UA ZA'.split(' ');
const names = new Intl.DisplayNames(['en'], { type: 'region' });

export default function MusicAccounts() {
  const { status, setStatus } = useMusicStatus();
  const enabled = usePlayerStore(s => s.enabledSources);
  const toggle = usePlayerStore(s => s.toggleSourceEnabled);
  const [tokens, setTokens] = useState<Partial<Record<MusicSource, string>>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  async function save(id: MusicSource, token?: string, country?: string) {
    setSaving(true);
    setError(false);
    try {
      setStatus(await window.electronAPI.providers.configureMusic(id, token, country));
      if (token !== undefined) setTokens(previous => ({ ...previous, [id]: '' }));
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-bold">Accounts &amp; Sources</h3>
      {status && !status.persistent && <p className="text-xs">Secure storage is unavailable. Tokens last until you quit.</p>}
      {error && <p role="alert">Could not save your source settings.</p>}
      <div className="grid gap-3 lg:grid-cols-2">
        {musicSources.map(({ id, label, credential }) => {
          const configured = status?.configured[id];
          const ready = id === 'apple' || configured;
          const token = tokens[id] || '';
          return (
            <fieldset key={id} disabled={saving || !status} className="min-w-0 p-4 glass-pane text-on-surface space-y-3 text-xs">
              <div className="flex items-center flex-wrap gap-2">
                <strong>{label}</strong>
                <span className={`rounded-full py-1 px-2 ${ready ? 'text-primary bg-primary/15' : 'text-tertiary bg-tertiary/15'}`}>
                  {ready ? 'Ready' : 'Token required'}
                </span>
                <label className="ml-auto flex gap-2 items-center">
                  <input type="checkbox" className="accent-primary" checked={enabled[id] !== false} onChange={e => toggle(id, e.target.checked)} />
                  Enabled
                </label>
              </div>
              {id === 'apple' && (
                <label className="flex items-center gap-2">Storefront
                  <StyledSelect className="rounded-lg px-2.5 py-2 bg-surface/60 text-on-surface border border-outline/30 focus-visible:outline-primary cursor-pointer" value={status?.storefront.toUpperCase() || 'US'}
                    onChange={e => void save(id, undefined, e.target.value)}>
                    {countries.map(code => <option key={code} value={code}>{names.of(code)}</option>)}
                  </StyledSelect>
                </label>
              )}
              <div className="flex items-center gap-2">
                <input type="password" autoComplete="off" className="min-w-0 flex-1 p-2 rounded-lg bg-surface/60 text-on-surface border border-outline/30 focus-visible:outline-primary"
                  aria-label={label + ' ' + credential} placeholder={configured ? 'Replace ' + credential : credential}
                  value={token} onChange={e => setTokens({ ...tokens, [id]: e.target.value })} />
                <button type="button" className="rounded-md p-2 text-primary hover:bg-primary/10 disabled:opacity-40" disabled={!token.trim()}
                  onClick={() => void save(id, token)}>Save</button>
                {configured && <button type="button" className="rounded-md p-2 hover:bg-error/10 text-error" onClick={() => void save(id, '')}>Remove</button>}
              </div>
              {id === 'yandex' && <p className="text-on-surface-variant">Direct audio requires YANDEX_MUSIC_SIGNING_SALT in the app environment.</p>}
              {id === 'apple' && <p className="text-on-surface-variant">Public catalog and previews. Music User Token requires an Apple Music developer token.</p>}
            </fieldset>
          );
        })}
      </div>
    </div>
  );
}
