'use client';

import Script from 'next/script';
import { useEffect, useRef, useState } from 'react';

type Turnstile = {
  render(container: HTMLElement, options: {
    sitekey: string;
    action: string;
    language: string;
    size: 'flexible';
    callback: (token: string) => void;
    'expired-callback': () => void;
    'timeout-callback': () => void;
    'unsupported-callback': () => void;
    'error-callback': (code: string) => void;
  }): string;
  remove(id: string): void;
};

export function LoginChallenge({ siteKey, attempt, onToken }: {
  siteKey: string;
  attempt: number;
  onToken: (token: string | null) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const provider = (window as Window & { turnstile?: Turnstile }).turnstile;
    if (!ready || !provider || !container.current) return;
    let active = true;
    const fail = (message: string) => {
      if (!active) return;
      onToken(null);
      setProblem(message);
    };
    setProblem('');
    let id: string;
    try {
      id = provider.render(container.current, {
        sitekey: siteKey,
        action: 'panel_login',
        language: 'tr',
        size: 'flexible',
        callback: token => { if (active) { onToken(token); setProblem(''); } },
        'expired-callback': () => fail('Doğrulamanın süresi doldu. Aşağıdaki düğmeyle yenileyin.'),
        'timeout-callback': () => fail('Doğrulama zaman aşımına uğradı. Aşağıdaki düğmeyle yeniden deneyin.'),
        'unsupported-callback': () => fail('Bu tarayıcı insan doğrulamasını desteklemiyor. Bayi giriş bağlantısını güncel bir tarayıcıda açın.'),
        'error-callback': code => fail(`İnsan doğrulaması tamamlanamadı. Aşağıdaki düğmeyle yeniden deneyin.${/^\d{6}$/.test(code) ? ` Destek kodu ${code}.` : ''}`),
      });
    } catch {
      fail('İnsan doğrulaması başlatılamadı. Aşağıdaki düğmeyle yeniden deneyin.');
      return;
    }
    return () => {
      active = false;
      provider.remove(id);
    };
  }, [attempt, onToken, ready, retry, siteKey]);

  return <div aria-label="İnsan doğrulaması">
    <Script
      src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
      onReady={() => setReady(true)}
      onError={() => { onToken(null); setProblem('İnsan doğrulaması yüklenemedi. Sayfayı yenileyip tekrar deneyin.'); }}
    />
    <div ref={container}/>
    {!ready && !problem && <p role="status">İnsan doğrulaması yükleniyor…</p>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {problem && <button type="button" className="secondary" onClick={() => {
      if (ready) setRetry(value => value + 1);
      else window.location.reload();
    }}>Doğrulamayı Yenile</button>}
  </div>;
}
