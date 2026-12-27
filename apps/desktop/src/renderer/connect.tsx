import { useState } from 'react';
import type { Status } from '../api.ts';
import { api, message } from './bridge.ts';

export function Connect({ status }: { status: Extract<Status, { phase: 'connect' }> }) {
  const [url, setUrl] = useState(status.url);
  const [username, setUsername] = useState(status.username ?? '');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [remember, setRemember] = useState(true);
  const [readOnly, setReadOnly] = useState(true);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(status.problem ?? '');
  const options = { url, readOnly, remember, ...(apiKey ? { apiKey } : {}) };
  const attempt = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setProblem('');
    try {
      await f();
    } catch (e) {
      setProblem(message(e));
      setBusy(false);
    }
  };
  return (
    <main className="connect">
      <form
        className="panel connect-card"
        onSubmit={(e) => {
          e.preventDefault();
          void attempt(() => api.connect({ ...options, username, password }));
        }}
      >
        <p className="brand"><span className="dot" />JellyMind</p>
        <h1>Sign in to Jellyfin</h1>
        <label>Server address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://jellyfin.local:8096" autoFocus={!url} spellCheck={false} required /></label>
        <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} required /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={!!url && !!username} /></label>
        <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Remember me</span></label>
        <label className="switch">
          <input type="checkbox" role="switch" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          <span><strong>Read-only</strong><span className="meta">{readOnly
            ? 'Your library is never changed. Your progress and lists stay on this device.'
            : 'Your progress and lists are saved to your Jellyfin account.'}</span></span>
        </label>
        <details>
          <summary>API key, for playlists</summary>
          <label>API key<input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} /></label>
          <p className="meta">Optional. Jellyfin only lists playlists safely for an API key. An administrator makes one in the Dashboard, under API Keys. You can add it later in Settings.</p>
        </details>
        {problem && <p className="problem" role="alert">{problem}</p>}
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {code
          ? <p className="quick" role="status">Enter this code in Jellyfin under Quick Connect<strong>{code}</strong></p>
          : <button type="button" className="secondary" disabled={busy} onClick={() => void attempt(async () => {
              setCode((await api.quickConnect(options)).code);
              setBusy(false);
            })}>Use Quick Connect</button>}
        {status.again && <button type="button" className="text-button" onClick={() => void api.retry()}>Try the last connection again</button>}
        {remember && <p className="meta">Your password is not kept. The sign-in is encrypted with a key in this device's keychain.</p>}
      </form>
    </main>
  );
}
