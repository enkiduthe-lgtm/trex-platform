const escapeHtml=(v:string)=>v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export function panelMail(subject:string,body:string){
 const s=subject.toLocaleLowerCase('tr-TR');
 const [icon,label]=s.includes('onaylandı')?['✅','Başvurunuz onaylandı']:s.includes('başvuru')?['📋','Başvuru bildirimi']:s.includes('şifre')?['🔐','Hesap güvenliği']:s.includes('prim')?['📊','Prim bildirimi']:s.includes('sipariş')?['📦','Sipariş bildirimi']:['✉️','Panel bildirimi'];
 return '<div style="background:#edf6f0;padding:24px;font:16px/1.6 Arial;color:#183e30"><div style="background:white;max-width:560px;margin:auto;padding:24px;border-radius:16px;border-top:5px solid #18764c"><img src="https://trextea.com.tr/brand/mail/logo.jpg" alt="TREX Tea" width="80" height="80"><p style="color:#12603c"><span style="font-size:32px">'+icon+'</span> '+label+'</p><h2>'+escapeHtml(subject)+'</h2><p>'+escapeHtml(body).replace(/\r?\n/g,'<br>')+'</p></div></div>';
}
