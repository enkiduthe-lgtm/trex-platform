'use client';

export const panelFeedbackEvent = 'trex:panel-feedback';
export type PanelFeedbackMessage = { message: string; kind: 'error' | 'warning' };

export function notifyPanelError(message: string, status?: number) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent<PanelFeedbackMessage>(panelFeedbackEvent, {
    detail: { message, kind: status === 409 || status === 422 ? 'warning' : 'error' },
  }));
}
