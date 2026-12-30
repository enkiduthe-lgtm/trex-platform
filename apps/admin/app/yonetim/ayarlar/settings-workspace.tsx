'use client';

import { PanelSymbol } from "../../components/panel-symbol";
import { FormEvent, useEffect, useRef, useState } from 'react';
import { AdminNav } from '../../components/admin-nav';
import { api } from '../../lib/api';
import styles from './settings-workspace.module.css';

type Field = { key: string; label: string; type: 'text' | 'number' | 'boolean' };
type Groups = Record<string, { title: string; fields: Field[] }>;
type Props = { tab: string; groups: Groups; defaults: Record<string, unknown> };
type Receipt = { tab: string; message: string; error: boolean };

function settingsRecord(value: unknown, groups: Groups): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ayar yanıtı doğrulanamadı. Yeniden yükleyin.');
  const record = value as Record<string, unknown>;
  for (const field of Object.values(groups).flatMap(group => group.fields)) {
    if (!(field.key in record)) continue;
    const item = record[field.key];
    if (typeof item !== (field.type === 'text' ? 'string' : field.type) || field.type === 'number' && !Number.isFinite(item)) {
      throw new Error(`${field.label} değeri doğrulanamadı. Ayarlar kaydedilemez; yeniden yükleyin.`);
    }
  }
  return record;
}

export function SettingsWorkspace({ tab, groups, defaults }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [role, setRole] = useState('');
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [saving, setSaving] = useState(false);
  const alive = useRef(false), readLock = useRef(false), writeLock = useRef(false), generation = useRef(0);
  const current = useRef({ tab, role, loading, ready, values });
  current.current = { tab, role, loading, ready, values };
  const group = groups[tab];

  async function load() {
    if (readLock.current || writeLock.current || !alive.current) return;
    readLock.current = true;
    const ticket = ++generation.current;
    current.current.loading = true; current.current.ready = false;
    setLoading(true); setReady(false); setLoadError('');
    const active = () => alive.current && ticket === generation.current;
    try {
      const me = await api<{ user: { role: string } }>('/auth/me');
      if (!active()) return;
      const nextRole = me?.user?.role;
      if (typeof nextRole !== 'string') throw new Error('Hesap yetkisi doğrulanamadı.');
      setRole(nextRole); current.current.role = nextRole;
      if (nextRole !== 'SUPER_ADMIN') return;
      const record = settingsRecord(await api<unknown>('/admin/settings'), groups);
      if (!active()) return;
      const nextValues = { ...defaults, ...record };
      setValues(nextValues); current.current.values = nextValues;
      setReady(true); current.current.ready = true;
    } catch (error) {
      if (active()) setLoadError(error instanceof Error ? error.message : 'Ayarlar yüklenemedi.');
    } finally {
      if (active()) { readLock.current = false; current.current.loading = false; setLoading(false); }
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; generation.current++; readLock.current = false; };
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    const view = current.current;
    if (!alive.current || writeLock.current || readLock.current || view.tab !== tab || view.role !== 'SUPER_ADMIN' || !view.ready || view.loading) return;
    const settings: Record<string, unknown> = {};
    for (const field of group.fields) {
      const value = view.values[field.key];
      if (field.type === 'number') {
        const number = Number(value), rate = field.key === 'manualUsdTry' || field.key === 'manualEurTry';
        if (value === undefined || value === null || String(value).trim() === '' || !Number.isFinite(number) || number < 0 || rate && (number < 0.000001 || number > 1000000)) {
          setReceipt({ tab, message: `${field.label} için ${rate ? 'sıfırdan büyük' : 'geçerli'} bir sayı girin.`, error: true }); return;
        }
        settings[field.key] = number;
      } else settings[field.key] = value;
    }
    writeLock.current = true; setSaving(true); setReceipt(null);
    const ticket = generation.current;
    const active = () => alive.current && ticket === generation.current;
    let saved = false;
    try {
      const result = await api<unknown>('/admin/settings', { method: 'PUT', body: JSON.stringify({ settings }) });
      saved = true;
      if (!active()) return;
      const record = settingsRecord(result, groups);
      for (const [key, value] of Object.entries(settings)) {
        if (record[key] !== value) throw new Error('Kaydedilen değerler sunucu yanıtıyla eşleşmiyor.');
      }
      setValues({ ...defaults, ...record });
      setReceipt({ tab, message: `${group.title} kaydedildi.`, error: false });
    } catch (error) {
      if (!active()) return;
      const explanation = error instanceof Error ? error.message : 'Ayarlar kaydedilemedi.';
      if (saved) {
        current.current.ready = false; setReady(false);
        setLoadError(`Ayarlar kaydedildi, güncel yanıt doğrulanamadı. Tekrar kaydetmeden önce ayarları yeniden yükleyin. ${explanation}`);
      } else setReceipt({ tab, message: explanation, error: true });
    } finally {
      if (active()) { writeLock.current = false; setSaving(false); }
    }
  }

  const message = receipt?.tab === tab ? receipt : null;
  return <main><AdminNav /><section className={styles.workspace}>
    <p>AYARLAR / YÖNETİM</p><h1><PanelSymbol name="tools"/>Ayarlar</h1>
    {loading && <p className={`${styles.notice} ${styles.loading}`} role="status">Ayarlar ve Müdür yetkisi kontrol ediliyor…</p>}
    {loadError && <div className={`${styles.notice} ${styles.error}`} role="alert"><p>{loadError}</p><button type="button" disabled={loading || saving} onClick={() => void load()}>Ayarları Yeniden Yükle</button></div>}
    {!loading && role && role !== 'SUPER_ADMIN' && <p className={`${styles.notice} ${styles.warning}`} role="alert">Bu ayarları yalnızca Müdür görüntüleyebilir ve değiştirebilir.</p>}
    {role === 'SUPER_ADMIN' && ready && <>
      <p>Değişiklikler kalıcı olarak kaydedilir ve işlem kayıtlarına eklenir.</p>
      <nav className="header-subnav" aria-label="Ayarlar alt menüsü"><span>AYARLAR</span><div>{Object.entries(groups).map(([key, item]) => <a key={key} className={tab === key ? 'active' : ''} href={`/yonetim/ayarlar?tab=${key}`}>{item.title}</a>)}</div></nav>
      {message && <div className={`${styles.notice} ${message.error ? styles.error : styles.success}`} role={message.error ? 'alert' : 'status'}>{message.message}</div>}
      <form className={`form-card ${styles.card}`} onSubmit={save}><h2>{group.title}</h2>
        <fieldset disabled={loading || saving} className={styles.fieldsGroup}><div className={styles.fields}>{group.fields.map(field => <label key={field.key} className={styles.field}>{field.label}{field.type === 'boolean'
          ? <input type="checkbox" checked={Boolean(values[field.key])} onChange={event => setValues(data => ({ ...data, [field.key]: event.target.checked }))} />
          : <input type={field.type} step={field.type === 'number' ? 'any' : undefined} min={field.type === 'number' ? 0 : undefined} value={String(values[field.key] ?? '')} onChange={event => setValues(data => ({ ...data, [field.key]: event.target.value }))} />}</label>)}</div>
          <div className={styles.actions}><button disabled={loading || saving}>{saving ? 'Kaydediliyor…' : 'Ayarları kaydet'}</button></div>
        </fieldset>
      </form>
    </>}
  </section></main>;
}
