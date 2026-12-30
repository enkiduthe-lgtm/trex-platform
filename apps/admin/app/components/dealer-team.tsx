'use client';

import { PanelSymbol, teamSymbol } from "./panel-symbol";
import {useCallback,useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import {apiInView} from '../lib/api';
import {TeamInvitation} from './team-invitation';
import {TeamOffers} from './team-offers';
import {TeamOrderCheck} from './team-order-check';
import {DealerChat,useDealerInbox,type ChatState} from './dealer-chat';
import {TeamStore} from './team-store';
import {TeamStatement} from './team-statement';
import {TeamPreview} from './team-preview';
import {dateTime,stateLabel,type TeamData,type TeamRequest} from './team-model';
import s from './dealer-team.module.css';

const sections={members:'Bayi ağı',chat:'Mesajlar',invite:'Davetler',shares:'Ürün payları',store:'Mağazam',statement:'Aylık paylarım',preview:'Prim denemesi'};
type Section=keyof typeof sections;

export function DealerTeam({director=false,manager=false,showShares=true,inbox,canChat=true}:{director?:boolean;manager?:boolean;showShares?:boolean;inbox?:ChatState;canChat?:boolean}) {
  const localChat=useDealerInbox(!inbox&&canChat,true);
  const chat=inbox??localChat;
  const base=director?'/admin/dealer-network':'/dealer-portal/network';
  const [data,setData]=useState<TeamData>();
  const [section,setSection]=useState<Section>('members');
  const [link,setLink]=useState<{id:string;url:string}>();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [filter,setFilter]=useState('ALL');
  const [search,setSearch]=useState('');
  const [busy,setBusy]=useState(false);
  const generation=useRef(0),lock=useRef(false);
  const feedback=useRef<HTMLDivElement>(null);

  const load=useCallback(async()=>{
    const n=++generation.current;
    const current=()=>generation.current===n;
    setBusy(true);setError('');
    try {
      const result=await apiInView<TeamData>(current,base);
      if(!current()) return;
      setData(result);
      setLink(previous=>previous&&result.invites.some(v=>v.id===previous.id)?previous:undefined);
    } catch(e) {
      if(current()){setData(undefined);setError(e instanceof Error?e.message:'Bayi ağı yüklenemedi.');}
    } finally{if(current())setBusy(false);}
  },[base]);
  useEffect(()=>{ void load();return ()=>{generation.current++;}; },[load]);

  const run:TeamRequest=async<T,>(path:string,method:'POST'|'PATCH',body:unknown,success:string)=>{
    if(busy||lock.current) return;
    const n=generation.current;
    const current=()=>n===generation.current;
    lock.current=true;setBusy(true);setError('');setMessage('');
    try {
      const value=await apiInView<T>(current,path.startsWith('/admin/')?path:base+path,{method,body:JSON.stringify(body)});
      if(!current())return;
      setMessage(success);
      await load();
      return value;
    }catch(e){
      if(current())setError(e instanceof Error?e.message:'İşlem kaydedilemedi.');
    }finally{
      lock.current=false;
      if(current())setBusy(false);
      requestAnimationFrame(()=>feedback.current?.focus());
    }
  };
  const people=data?.members.filter(m=>m.id!==data.ownerId)??[];
  const pending=data?.terms.filter(t=>t.state==='OFFERED'&&(director||t.incoming)).length??0;
  const byId=new Map(data?.members.map(m=>[m.id,m]));
  const waiting=new Set(['PENDING','RECEIVED','REVIEWING','DOCUMENTS_REQUESTED']);
  const matching=people.filter(m=>{
    const selected=filter==='ALL'||filter===m.status||(filter==='DIRECT'&&m.direct)||(filter==='WAITING'&&waiting.has(m.status));
    const parent=m.parent_id?byId.get(m.parent_id):undefined;
    return selected&&[m.company_name,m.code,parent?.company_name,parent?.code].join(' ').toLocaleLowerCase('tr-TR').includes(search.trim().toLocaleLowerCase('tr-TR'));
  });
  async function invite(){
    const result=await run<{token:string;id:string}>('/invitations','POST',{},'Davet oluşturuldu. Bağlantıyı tek kişiyle paylaşın.');
    if(result)setLink({id:result.id,url:window.location.origin+'/giris?rol=bayi#davet='+result.token});
  }
  return <section className={s.team} aria-label={director?'Bayi ağı':'Ekibim'} aria-busy={busy}>
    <div className={s.intro}>
      <div className={s.row}>
        <div><small>TREX TEA · BAYİ AĞI</small><h2>{director?'Bayi ağı ve ürün payları':'Ekibim'}</h2></div>
        <button type="button" className="secondary" disabled={busy} onClick={()=>{setMessage('');void load();}}>Yenile</button>
      </div>
      <p>Pay kabulü ödeme oluşturmaz. Sistem açıkken uygun yeni siparişlerde hakediş için teslimat, tahsilat ve şirket onayı gerekir.</p>
      {data&&<div className={s.stats}>
        <div><small>{director?'Tüm bayiler':'Ekibimde'}</small><b>{people.length}</b></div>
        <div><small>{director?'Ana bayiler':'Doğrudan bağlı'}</small><b>{people.filter(m=>m.direct).length}</b></div>
        <div><small>Aktif bayi</small><b>{people.filter(m=>m.status==='ACTIVE').length}</b></div>
      </div>}
    </div>
    {data&&<div className={s.tabbar} role="group" aria-label="Ekip bölümleri">
      {(Object.keys(sections) as Section[]).filter(k=>(canChat||k!=='chat')&&(!director||(k!=='statement'&&k!=='store'))&&k!==(director?'invite':'preview')&&(!manager||k!=='preview')&&(showShares||k!=='shares')).map(k=>
        <button type="button" key={k} aria-pressed={section===k} disabled={busy} onClick={()=>{setSection(k);setMessage('');setError('');}}><PanelSymbol name={teamSymbol(k)}/>
          {sections[k]}{k==='chat'&&chat.count>0?' ('+chat.count+')':''}{k==='shares'&&pending>0?' ('+pending+')':''}
        </button>)}
    </div>}
    <div ref={feedback} tabIndex={-1} className={s.feedback}>
      {busy&&<p role="status">Bilgiler güncelleniyor…</p>}
      {error&&<p className={s.warning} role="alert">{error}</p>}
      {message&&<p role="status">{message}</p>}
    </div>
    {data&&<>
      {!manager&&!data.canAct&&<p className={s.warning}>Davet oluşturmak veya pay kabul etmek için Yeni Sipariş bölümünden güncel bayilik sözleşmesini onaylayın.</p>}
      {section==='chat'&&canChat&&<DealerChat chat={chat}/>}
      {section==='members'&&<section className={s.card}>
        {!director&&<div className={s.quick} aria-label="Hızlı işlemler">
          <button type="button" disabled={busy} onClick={()=>{setFilter('WAITING');setSearch('')}}>Bekleyen başvurular · {people.filter(m=>waiting.has(m.status)).length}</button>
          <button type="button" disabled={busy} onClick={()=>{setFilter('ALL');setSearch('')}}>Tüm bayiler · {people.length}</button>
          <button type="button" disabled={busy} onClick={()=>{setSection('invite');setError('');setMessage('')}}>Davetleri yönet · {data.invites.length}</button>
        </div>}
        <h3>{director?'Ekip yapısı':'Bana bağlı bayiler'}</h3>
        {people.length>0&&<>
          <div className={s.fields}>
            <label>Bayi veya üst bayi<input type="search" aria-label="Bayi ara" placeholder="Ad veya bayi kodu" value={search} onChange={event=>setSearch(event.target.value)}/></label>
            <label>Göster<select value={filter} onChange={e=>setFilter(e.target.value)}>
              <option value="ALL">Tümü ({people.length})</option>
              <option value="DIRECT">{director?'Ana bayiler':'Doğrudan bağlı'}</option>
              <option value="ACTIVE">Aktif</option>
              <option value="WAITING">Bekleyen başvuru ({people.filter(m=>waiting.has(m.status)).length})</option>
              <option value="SUSPENDED">Askıda ({people.filter(m=>m.status==='SUSPENDED').length})</option>
              {director&&<option value="REJECTED">Reddedildi</option>}
            </select></label>
          </div>
          <div className={s.row}><small role="status">{matching.length} kayıt gösteriliyor</small>
          {director&&<Link href="/bayiler?sekme=basvurular">Başvuruları incele</Link>}</div>
        </>}
        {!matching.length&&<p className={s.muted}>{people.length?'Bu aramaya uygun bayi bulunamadı.':director?'Bayi kaydı bulunmuyor.':'Henüz ekibinizde bayi yok. Davetler bölümünden tek kullanımlık bağlantı oluşturabilirsiniz.'}</p>}
        {matching.map(m=><article key={m.id} className={s.row} style={{marginInlineStart:Math.min(4,Math.max(0,m.depth-(director?0:1)))*12}}>
          <div>
            <b>{director?<Link href={'/bayiler/'+m.id}>{m.company_name}</Link>:m.company_name}</b>
            <small>{m.code} · {m.root?'Ana bayi':m.direct?'Doğrudan bağlı':(m.depth+(director?1:0))+'. kademe'}
              {m.parent_id&&byId.has(m.parent_id)&&!m.direct?' · Üst bayi '+byId.get(m.parent_id)?.company_name+' ('+byId.get(m.parent_id)?.code+')':''}</small>
          </div>
          <span className={m.status==='ACTIVE'?s.pill:s.hold}>{stateLabel[m.status]??m.status}</span>
          {m.direct&&!director&&waiting.has(m.status)&&<div>
            <small>Alış fiyatı onay anında ana bayiden alınır. Primi Ürün payları bölümünde belirleyin.</small>
            {(['approve','reject'] as const).map(action=>{
              const label=action==='approve'?'Onayla':'Reddet';
              return <button key={action} type="button" disabled={busy||!data.canAct} onClick={()=>{
                if(window.confirm(m.company_name+' · '+m.code+' — '+label+'?'))
                  void run('/applications/'+m.id+'/'+action,'POST',{},action==='approve'?'Alt bayi onaylandı.':'Başvuru reddedildi.');
              }}>{label}</button>
            })}
          </div>}
        </article>)}
        {!director&&!people.length&&<button disabled={busy} type="button" onClick={()=>setSection('invite')}>Davetlere geç</button>}
      </section>}
      {section==='invite'&&!director&&<section className={s.card}>
        <h3><PanelSymbol name="mail"/>Alt bayi daveti</h3>
        <p>Davet 7 gün boyunca tek başvuru için geçerlidir. Başvuruyu Bayi ağı bölümünden siz onaylarsınız. Alt bayiniz de kendi ekibini kurabilir. Yeni üye kaydı prim oluşturmaz.</p>
        <button type="button" disabled={!data.canAct||busy} onClick={()=>void invite()}>Yeni davet oluştur</button>
        {link&&data.invites.some(i=>i.id===link.id)&&<TeamInvitation key={link.id} url={link.url}/>}
        <h3>Açık davetler ({data.invites.length})</h3>
        {data.invites.map(item=><div className={s.row} key={item.id}>
          <div><b>Davet · {item.id.slice(0,6).toUpperCase()}</b><small>Son kullanım {dateTime(item.expires_at)}</small></div>
          <button type="button" disabled={busy} className="secondary" onClick={()=>void run('/invitations/'+item.id+'/revoke','PATCH',{},'Davet iptal edildi.')}>İptal et</button>
        </div>)}
      </section>}
      {section==='shares'&&showShares&&<TeamOffers data={data} busy={busy} run={run}/>}
      {section==='store'&&!director&&<TeamStore/>}
      {section==='statement'&&!director&&<TeamStatement/>}
      {section==='preview'&&director&&!manager&&<><TeamOrderCheck/><TeamPreview data={data}/></>}
    </>}
  </section>;
}
