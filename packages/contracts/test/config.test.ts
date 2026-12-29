import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/index.ts';

const base = { JELLYMIND_JELLYFIN_URL: 'http://jf.test:8096/', JELLYMIND_JELLYFIN_USERNAME: 'demo' };
const failure = (env: Record<string, string>) => {
  try {
    loadConfig(env);
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected loadConfig to fail');
};

describe('loadConfig', () => {
  it('is read-only with everything risky off by default', () => {
    expect(loadConfig(base).jellyfin).toMatchObject({
      url: 'http://jf.test:8096', readOnly: true, allowTranscode: false, allowSignIn: false,
    });
  });
  it('turns read-only off only for the exact word false', () => {
    expect(loadConfig({ ...base, JELLYMIND_JELLYFIN_READ_ONLY: 'false' }).jellyfin.readOnly).toBe(false);
    expect(loadConfig({ ...base, JELLYMIND_JELLYFIN_READ_ONLY: '' }).jellyfin.readOnly).toBe(true);
    for (const v of ['0', 'no', 'False']) {
      expect(failure({ ...base, JELLYMIND_JELLYFIN_READ_ONLY: v })).toBeInstanceOf(ConfigError);
    }
  });
  it('drops the password unless sign-in is allowed', () => {
    const env = { ...base, JELLYMIND_JELLYFIN_PASSWORD: 'pw' };
    expect(loadConfig(env).jellyfin.password).toBeUndefined();
    expect(loadConfig({ ...env, JELLYMIND_JELLYFIN_ALLOW_SIGN_IN: 'true' }).jellyfin.password).toBe('pw');
  });
  it('falls back to the username when the user id is not an id', () => {
    const c = loadConfig({ ...base, JELLYMIND_JELLYFIN_USER_ID: 'someone' });
    expect(c.jellyfin.userId).toBeUndefined();
    expect(c.warnings.join()).toContain('JELLYMIND_JELLYFIN_USER_ID');
    expect(c.warnings.join()).not.toContain('someone');
  });
  it('names the bad key but never its value', () => {
    const e = failure({ JELLYMIND_JELLYFIN_URL: 'http://me:hunter2@jf.test' });
    expect(e.message).toContain('JELLYMIND_JELLYFIN_URL');
    expect(e.message).not.toContain('hunter2');
  });
  it('leaves AI out when no server is set', () => {
    expect(loadConfig(base).ai).toBeUndefined();
    expect(loadConfig({ ...base, JELLYMIND_AI_BASE_URL: 'http://ai.test:4000' }).ai).toMatchObject({
      baseUrl: 'http://ai.test:4000', embeddings: undefined,
    });
  });
  it('takes a whole number of requests at once, from one', () => {
    const ai = { ...base, JELLYMIND_AI_BASE_URL: 'http://ai.test:4000' };
    expect(loadConfig(ai).ai?.maxParallel).toBeUndefined();
    expect(loadConfig({ ...ai, JELLYMIND_AI_MAX_PARALLEL: '3' }).ai?.maxParallel).toBe(3);
    for (const v of ['0', '1.5', 'many']) expect(failure({ ...ai, JELLYMIND_AI_MAX_PARALLEL: v }).message).toContain('JELLYMIND_AI_MAX_PARALLEL');
  });

  it('will not offload embeddings to a server that is not set', () => {
    expect(loadConfig(base).embeddingsSource).toBe('auto');
    expect(() => loadConfig({ ...base, JELLYMIND_EMBEDDINGS_SOURCE: 'server' })).toThrow(/JELLYMIND_EMBEDDINGS_SOURCE/);
  });
});
