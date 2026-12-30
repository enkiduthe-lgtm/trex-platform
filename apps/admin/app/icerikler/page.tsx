'use client';
import { PanelSymbol } from "../components/panel-symbol";
import { FormEvent, useEffect, useState } from 'react';
import { AdminNav } from '../components/admin-nav';
import { api } from '../lib/api';
type Page={id:string;slug:string;title:string;status:string;published_at:string|null;version:string};
type Content={body?:string;seo?:{title?:string;description?:string;keywords?:string}};
type Detail={id:string;slug:string;title:string;status:string;version:number;content:Content};
const empty=()=>({title:'',slug:'',body:'',seoTitle:'',seoDescription:'',seoKeywords:''});
export default function ContentPage(){
 const [pages,setPages]=useState<Page[]>([]),[form,setForm]=useState(empty()),[editing,setEditing]=useState<Detail|null>(null),[message,setMessage]=useState('');
 const load=()=>api<Page[]>('/admin/pages').then(setPages).catch(error=>setMessage(error instanceof Error?error.message:'İçerikler yüklenemedi'));
 useEffect(()=>{void load();},[]);
 const content=()=>({body:form.body,seo:{title:form.seoTitle||form.title,description:form.seoDescription,keywords:form.seoKeywords}});
 async function save(e:FormEvent){e.preventDefault();try{if(editing){await api(`/admin/pages/${editing.id}/revisions`,{method:'POST',body:JSON.stringify({content:content()})});setMessage('Yeni içerik sürümü kaydedildi. Yayınlamak için yayınla düğmesini kullanın.');}else{await api('/admin/pages',{method:'POST',body:JSON.stringify({title:form.title,slug:form.slug,content:content()})});setMessage('Taslak içerik oluşturuldu.');}setEditing(null);setForm(empty());void load();}catch(error){setMessage(error instanceof Error?error.message:'Kaydedilemedi');}}
 async function edit(id:string){try{const page=await api<Detail>(`/admin/pages/${id}`);setEditing(page);setForm({title:page.title,slug:page.slug,body:page.content.body??'',seoTitle:page.content.seo?.title??'',seoDescription:page.content.seo?.description??'',seoKeywords:page.content.seo?.keywords??''});window.scrollTo({top:0,behavior:'smooth'});}catch(error){setMessage(error instanceof Error?error.message:'İçerik açılamadı');}}
 async function publish(id:string){try{await api(`/admin/pages/${id}/publish`,{method:'POST'});setMessage('İçerik yayınlandı.');void load();}catch(error){setMessage(error instanceof Error?error.message:'Yayınlanamadı');}}
 return <main><AdminNav/><section><p>CMS / İÇERİKLER</p><h1><PanelSymbol name="file"/>Site içeriği ve SEO</h1><p>Blog, duyuru, SSS, marka hikâyesi ve kampanya sayfalarını taslak olarak hazırlayabilir; her değişikliği sürümleyerek yayınlayabilirsin.</p>{message&&<p role="status">{message}</p>}
 <form className="form-card" onSubmit={save}><h2>{editing?'İçeriği düzenle':'Yeni içerik'}</h2><div className="form-grid"><label>Başlık<input required value={form.title} disabled={Boolean(editing)} onChange={e=>setForm(x=>({...x,title:e.target.value}))}/></label><label>Bağlantı adı (slug)<input required value={form.slug} disabled={Boolean(editing)} placeholder="yeni-kampanya" onChange={e=>setForm(x=>({...x,slug:e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,'-')}))}/></label><label>Meta başlık<input value={form.seoTitle} maxLength={160} onChange={e=>setForm(x=>({...x,seoTitle:e.target.value}))}/></label><label>SEO anahtar kelimeleri<input value={form.seoKeywords} placeholder="bitki çayı, trex tea" onChange={e=>setForm(x=>({...x,seoKeywords:e.target.value}))}/></label><label className="wide">Meta açıklama<textarea value={form.seoDescription} maxLength={320} onChange={e=>setForm(x=>({...x,seoDescription:e.target.value}))}/></label><label className="wide">İçerik<textarea required value={form.body} onChange={e=>setForm(x=>({...x,body:e.target.value}))}/></label></div><button>{editing?'Yeni sürümü kaydet':'Taslak oluştur'}</button>{editing&&<button type="button" onClick={()=>{setEditing(null);setForm(empty())}}>Vazgeç</button>}</form>
 <h2>İçerik listesi</h2><div className="cards">{pages.length?pages.map(page=><article key={page.id}><p>{page.status} · Sürüm {page.version}</p><h2>{page.title}</h2><p>/{page.slug}</p><button type="button" onClick={()=>void edit(page.id)}>Düzenle</button>{page.status!=='PUBLISHED'&&<button type="button" onClick={()=>void publish(page.id)}>Yayınla</button>}</article>):<article><p>Henüz içerik yok.</p></article>}</div>
 </section></main>;
}
