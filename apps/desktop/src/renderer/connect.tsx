import { useState } from 'react';
import type { FoundServer, Status } from '../api.ts';
import { api, message } from './bridge.ts';

export function Connect({ status }: { status: Extract<Status, { phase: 'connect' }> }) {
  const [url, setUrl] = useState(status.url);
  const [username, setUsername] = useState(status.username ?? '');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [remember, setRemember] = useState(true);
  const [readOnly, setReadOnly] = useState(true);
  /** The JellyMind server that said where Jellyfin is. */
  const [server, setServer] = useState<FoundServer | undefined>(status.server);
  /** Its address, while that is being asked for. */
  const [asking, setAsking] = useState<string>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(status.problem ?? '');
  const options = { url: server?.jellyfin.address ?? url, ...(server ? { server } : {}), readOnly, remember, ...(apiKey ? { apiKey } : {}) };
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
  if (asking !== undefined) {
    return (
      <main className="connect">
        <form className="panel connect-card" onSubmit={(e) => {
          e.preventDefault();
          void attempt(async () => {
            setServer(await api.findServer(asking));
            setAsking(undefined);
            setBusy(false);
          });
        }}>
          <p className="brand"><span className="dot" />JellyMind</p>
          <h1>Use a JellyMind server</h1>
          <label>JellyMind server address<input value={asking} onChange={(e) => setAsking(e.target.value)} placeholder="http://media-box:8765" autoFocus spellCheck={false} required /></label>
          <p className="meta">It says which Jellyfin server to sign in to. Your sign-in is sent to it with each question, and it keeps your ratings, lists, channels and Watch later queue for all your devices. Use only a server you trust.</p>
          {problem && <p className="problem" role="alert">{problem}</p>}
          <button type="submit" className="primary" disabled={busy || !asking.trim()}>{busy ? 'Asking it…' : 'Continue'}</button>
          <button type="button" className="text-button" onClick={() => {
            setAsking(undefined);
            setProblem('');
          }}>Sign in with the address of Jellyfin instead</button>
        </form>
      </main>
    );
  }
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
        {server ? (
          <div className="found" role="group" aria-label="Jellyfin server">
            <p><strong>{server.jellyfin.name}</strong><span className="meta">{server.jellyfin.address}</span></p>
            <p className="meta">Named by the JellyMind server at {new URL(server.url).host}</p>
            <button type="button" className="text-button" disabled={busy} onClick={() => setServer(undefined)}>Use another server</button>
          </div>
        ) : (
          <label>Server address<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://jellyfin.local:8096" autoFocus={!url} spellCheck={false} required /></label>
        )}
        <label>Username<input value={username} onChange={(e) => setUsername(e.target.value)} autoFocus={!!server && !username} autoComplete="off" spellCheck={false} required /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus={(!!url || !!server) && !!username} /></label>
        <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Remember me</span></label>
        <label className="switch">
          <input type="checkbox" role="switch" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          <span><strong>Read-only</strong><span className="meta">{readOnly
            ? `Your library is never changed. Your progress and lists ${server ? 'are kept on your JellyMind server' : 'stay on this device'}.`
            : 'Your progress and lists are saved to your Jellyfin account.'}</span></span>
        </label>
        <details>
          <summary>API key, for playlists</summary>
          <label>API key<input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} /></label>
          <p className="meta">Optional. Jellyfin only lists playlists safely for an API key. An administrator makes one in the Dashboard, under API Keys. You can add it later in Settings.</p>
        </details>
        {problem && <p className="problem" role="alert">{problem}</p>}
        <button type="submit" className="primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <div role="status">
          {code && <p className="quick">Enter this code in Jellyfin under Quick Connect<strong aria-hidden>{code}</strong><span className="unseen">{[...code].join(' ')}</span></p>}
        </div>
        {!code && <button type="button" className="secondary" disabled={busy} onClick={() => void attempt(async () => {
              setCode((await api.quickConnect(options)).code);
              setBusy(false);
            })}>Use Quick Connect</button>}
        {!server && <button type="button" className="text-button" disabled={busy} onClick={() => {
          setProblem('');
          setAsking('');
        }}>Use a JellyMind server</button>}
        {status.again && <button type="button" className="text-button" onClick={() => void api.retry()}>Try the last connection again</button>}
        {remember && <p className="meta">{status.forgets ? 'This computer has no keyring to keep a sign-in safe, so you will be signed out when JellyMind closes.' : 'Your password is not kept. The sign-in is encrypted with a key that this device keeps for you.'}</p>}
      </form>
    </main>
  );
}
