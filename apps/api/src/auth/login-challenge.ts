import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';

const action = 'panel_login';
const hostnamePattern = /^[a-z0-9.-]+$/i;

export function loginChallengeSettings(env = process.env) {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim();
  const secret = env.TURNSTILE_SECRET_KEY?.trim();
  const hostnames = (env.TURNSTILE_LOGIN_HOSTNAMES ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
  if (!siteKey && !secret && !hostnames.length) return null;
  if (!siteKey || !secret || !hostnames.length || hostnames.some(host => !hostnamePattern.test(host))) {
    throw new ServiceUnavailableException('Giriş doğrulaması yapılandırılamadı.');
  }
  return { siteKey, secret, hostnames };
}

export async function verifyLoginChallenge(token?: string) {
  const settings = loginChallengeSettings();
  if (!settings) return;
  if (!token || token.length > 2048) {
    throw new BadRequestException('Lütfen insan doğrulamasını tamamlayın.');
  }

  let result: { success?: boolean; action?: string; hostname?: string };
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: settings.secret, response: token }),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) throw new Error('Siteverify request failed');
    result = await response.json();
  } catch {
    throw new ServiceUnavailableException('Giriş doğrulaması geçici olarak kullanılamıyor. Lütfen tekrar deneyin.');
  }
  if (result?.success !== true || result.action !== action || typeof result.hostname !== 'string' ||
      !settings.hostnames.includes(result.hostname.toLowerCase())) {
    throw new BadRequestException('İnsan doğrulaması geçersiz veya süresi dolmuş. Lütfen tekrar doğrulayın.');
  }
}
