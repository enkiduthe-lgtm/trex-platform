import { loginChallengeSettings, verifyLoginChallenge } from './login-challenge';

describe('panel login verification', () => {
  const env = process.env;
  const originalFetch = global.fetch;
  beforeEach(() => {
    process.env = {
      ...env, TURNSTILE_SITE_KEY: 'public-site-key', TURNSTILE_SECRET_KEY: 'test-secret',
      TURNSTILE_LOGIN_HOSTNAMES: 'trextea.com.tr,www.trextea.com.tr',
    };
    global.fetch = jest.fn();
  });
  afterEach(() => { process.env = env; global.fetch = originalFetch; });

  it('rejects missing proof and incomplete configuration before contacting the provider', async () => {
    await expect(verifyLoginChallenge()).rejects.toMatchObject({ status: 400 });
    delete process.env.TURNSTILE_SECRET_KEY;
    await expect(verifyLoginChallenge('proof')).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { success: false, action: 'panel_login', hostname: 'trextea.com.tr' },
    { success: true, action: 'different_action', hostname: 'trextea.com.tr' },
    { success: true, action: 'panel_login', hostname: 'example.test' },
  ])('rejects unsuccessful verification or a mismatched action or hostname', async result => {
    (fetch as jest.Mock).mockResolvedValue(new Response(JSON.stringify(result)));
    await expect(verifyLoginChallenge('proof')).rejects.toMatchObject({ status: 400 });
  });

  it('accepts only verified panel proof and sends it exclusively to Cloudflare', async () => {
    (fetch as jest.Mock).mockResolvedValue(new Response(JSON.stringify({
      success: true, action: 'panel_login', hostname: 'www.trextea.com.tr',
    })));
    await expect(verifyLoginChallenge('proof')).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith('https://challenges.cloudflare.com/turnstile/v0/siteverify', expect.objectContaining({
      body: JSON.stringify({ secret: 'test-secret', response: 'proof' }),
      redirect: 'error',
    }));
  });

  it('keeps development deployable with no settings and fails closed on an upstream outage', async () => {
    expect(loginChallengeSettings({})).toBeNull();
    (fetch as jest.Mock).mockRejectedValue(new Error('offline'));
    await expect(verifyLoginChallenge('proof')).rejects.toMatchObject({ status: 503 });
  });
});
