import { useState } from 'react';
import type { Status } from '../api.ts';
import { api, message } from './bridge.ts';

export function Connect({ status }: { status: Extract<Status, { phase: 'connect' }> }) {
  const [readOnly, setReadOnly] = useState(true);
  const [url, setUrl] = useState(status.url);
  const [username, setUsername] = useState(status.username ?? '');
  const [secret, setSecret] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(status.problem ?? '');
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
          void attempt(() => api.connect(readOnly ? { url, username, readOnly, apiKey: secret } : { url, username, readOnly, password: secret }));
        }}
      >
        <p className="brand"><span className="dot" />JellyMind</p>
        <h1>Connect to Jellyfin</h1>
        <label>Server address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://jellyfin.local:8096" autoFocus={!url} spellCheck={false} required /></label>
        <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} required /></label>
        <label>{readOnly ? 'API key' : 'Password'}<input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} required={readOnly} /></label>
        <label className="switch">
          <input type="checkbox" role="switch" checked={readOnly} onChange={(e) => {
            setReadOnly(e.target.checked);
            setSecret('');
            setCode('');
          }} />
          <span><strong>Read-only</strong><span className="meta">{readOnly
            ? 'Nothing is changed on the server. Your progress and list stay on this device.'
            : 'Your progress and list are saved to your Jellyfin account.'}</span></span>
        </label>
        {problem && <p className="problem" role="alert">{problem}</p>}
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Connecting…' : readOnly ? 'Connect' : 'Sign in'}</button>
        {!readOnly && (code
          ? <p className="quick" role="status">Enter this code in Jellyfin under Quick Connect<strong>{code}</strong></p>
          : <button type="button" className="secondary" disabled={busy} onClick={() => void attempt(async () => {
              setCode((await api.quickConnect(url)).code);
              setBusy(false);
            })}>Use Quick Connect</button>)}
        {status.problem && !status.username && <button type="button" className="text-button" onClick={() => void api.retry()}>Try the last connection again</button>}
      </form>
    </main>
  );
}
