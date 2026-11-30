'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { capturePanelFeedbackScope, isCurrentPanelFeedbackScope, panelFeedbackEvent, type PanelFeedbackMessage } from '../lib/panel-feedback';
import styles from './panel-feedback.module.css';

export function PanelFeedback() {
  const [feedback, setFeedback] = useState<PanelFeedbackMessage | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => { capturePanelFeedbackScope(); setFeedback(null); }, [pathname, search]);

  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<PanelFeedbackMessage>).detail;
      if (typeof detail?.message !== 'string' || !detail.message.trim()) return;
      if (!isCurrentPanelFeedbackScope(detail.scope)) return;
      setFeedback({ message: detail.message, kind: detail.kind === 'warning' ? 'warning' : 'error' });
    };
    window.addEventListener(panelFeedbackEvent, receive);
    return () => window.removeEventListener(panelFeedbackEvent, receive);
  }, []);
  useEffect(() => {
    if (feedback && !dialog.current?.open) dialog.current?.showModal();
    if (!feedback && dialog.current?.open) dialog.current.close();
  }, [feedback]);

  return <dialog ref={dialog} className={`${styles.dialog} ${feedback?.kind === 'warning' ? styles.warning : styles.error}`}
    role="alertdialog" aria-labelledby="panel-feedback-title" aria-describedby="panel-feedback-message"
    onCancel={event => { event.preventDefault(); setFeedback(null); }} onClose={() => setFeedback(null)}>
    <div className={styles.heading}>
      <span className={styles.icon} aria-hidden="true">!</span>
      <h2 id="panel-feedback-title">{feedback?.kind === 'warning' ? 'Kontrol gerekiyor' : 'İşlem tamamlanamadı'}</h2>
    </div>
    <p id="panel-feedback-message" className={styles.message}>{feedback?.message}</p>
    <div className={styles.actions}><button type="button" autoFocus onClick={() => setFeedback(null)}>Tamam, kapat</button></div>
  </dialog>;
}
