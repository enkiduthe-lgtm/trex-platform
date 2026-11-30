'use client';

export const panelFeedbackEvent = 'trex:panel-feedback';
export type PanelFeedbackScope = Readonly<{ location: string; revision: number }>;
export type PanelFeedbackMessage = { message: string; kind: 'error' | 'warning'; scope?: PanelFeedbackScope | null };
let location: string | null = null;
let revision = 0;

// Observing navigation also invalidates requests when the user leaves and returns
// to the same screen. Hash-only navigation keeps the current operation visible.
export function capturePanelFeedbackScope(): PanelFeedbackScope | null {
  if (typeof window === 'undefined') return null;
  const current = window.location.pathname + (window.location.search ?? '');
  if (location !== current) { location = current; revision++; }
  return { location: current, revision };
}

export function isCurrentPanelFeedbackScope(scope: PanelFeedbackScope | null | undefined) {
  if (!scope) return true;
  const current = capturePanelFeedbackScope();
  return current?.location === scope.location && current.revision === scope.revision;
}

export function notifyPanelError(message: string, status?: number, scope = capturePanelFeedbackScope()) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (!isCurrentPanelFeedbackScope(scope)) return;
  window.dispatchEvent(new CustomEvent<PanelFeedbackMessage>(panelFeedbackEvent, {
    detail: { message, kind: status === 409 || status === 422 ? 'warning' : 'error', scope },
  }));
}
