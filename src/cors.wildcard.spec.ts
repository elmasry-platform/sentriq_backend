import { configuredOrigins, configuredWildcardBases, isAllowedOrigin, matchesWildcardOrigin } from './cors';

const CANONICAL = 'https://sentriq-staging-ui.pages.dev';
const DEPLOYMENT = 'https://b4c71d73.sentriq-staging-ui.pages.dev';
const env = { CORS_ALLOWED_ORIGINS: `${CANONICAL},https://*.sentriq-staging-ui.pages.dev`, APP_ENV: 'staging' } as NodeJS.ProcessEnv;

describe('a per-deployment Pages host reaches the API', () => {
  it('allows the canonical origin exactly as before', () => {
    expect(isAllowedOrigin(CANONICAL, env)).toBe(true);
  });

  it('allows a single-label per-deployment host of the listed base', () => {
    expect(isAllowedOrigin(DEPLOYMENT, env)).toBe(true);
    expect(isAllowedOrigin('https://0a1b2c3d.sentriq-staging-ui.pages.dev', env)).toBe(true);
  });

  it('reads the wildcard as a base, and keeps the exact list separate', () => {
    expect(configuredWildcardBases(env)).toEqual(['sentriq-staging-ui.pages.dev']);
    expect(configuredOrigins(env)).toEqual([CANONICAL]);
  });

  it('refuses what a wildcard must never cover', () => {
    for (const origin of [
      'https://sentriq-staging-ui.pages.dev', // the bare base is not a subdomain
      'https://a.b.sentriq-staging-ui.pages.dev', // deeper than one label
      'https://sentriq-staging-ui.pages.dev.evil.example', // look-alike suffix
      'https://evil-sentriq-staging-ui.pages.dev', // different label of a different base? no: different base entirely
      'http://b4c71d73.sentriq-staging-ui.pages.dev', // not https
      'https://b4c71d73.sentriq-staging-ui.pages.dev:8443', // a port
      'https://other.pages.dev',
      'https://sentriq-landing.pages.dev',
      'null',
      undefined,
    ]) {
      expect(isAllowedOrigin(origin as string | undefined, env)).toBe(false);
    }
  });

  it('a wildcard-only list still blocks every other origin', () => {
    const wildcardOnly = { CORS_ALLOWED_ORIGINS: 'https://*.sentriq-staging-ui.pages.dev', APP_ENV: 'staging' } as NodeJS.ProcessEnv;
    expect(isAllowedOrigin(DEPLOYMENT, wildcardOnly)).toBe(true);
    expect(isAllowedOrigin(CANONICAL, wildcardOnly)).toBe(false);
    expect(isAllowedOrigin('https://sentriq-landing.pages.dev', wildcardOnly)).toBe(false);
  });

  it('staging with no list still fails closed, wildcard or not', () => {
    const empty = { APP_ENV: 'staging' } as NodeJS.ProcessEnv;
    expect(isAllowedOrigin(DEPLOYMENT, empty)).toBe(false);
    expect(isAllowedOrigin(CANONICAL, empty)).toBe(false);
    expect(configuredWildcardBases(empty)).toEqual([]);
  });

  it('an exact list without a wildcard behaves exactly as it did', () => {
    const exactOnly = { CORS_ALLOWED_ORIGINS: CANONICAL, APP_ENV: 'staging' } as NodeJS.ProcessEnv;
    expect(isAllowedOrigin(CANONICAL, exactOnly)).toBe(true);
    expect(isAllowedOrigin(DEPLOYMENT, exactOnly)).toBe(false);
    expect(matchesWildcardOrigin(DEPLOYMENT, [])).toBe(false);
  });
});
