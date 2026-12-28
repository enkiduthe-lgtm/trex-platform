'use client';

import {useMemo,useState} from 'react';
import QRCode from '../lib/qr';
import styles from './dealer-team.module.css';

export function InvitationCode({url,label}:{url:string;label?:string}) {
  const shape=useMemo(()=>{
    const qr=new QRCode(0,0); // automatic size, medium error correction
    qr.addData(url);
    qr.make();
    const side=qr.getModuleCount();
    let path='';
    for(let y=0;y<side;y++) for(let x=0;x<side;x++)
      if(qr.isDark(y,x)) path+=`M${x+4} ${y+4}h1v1h-1Z`;
    return {side:side+8,path};
  },[url]);
  return <svg width="180" height="180" role="img" aria-label={label||"Bayi başvurusu için tek kullanımlık karekod"}
    viewBox={`0 0 ${shape.side} ${shape.side}`} shapeRendering="crispEdges">
    <rect width="100%" height="100%" fill="white"/><path d={shape.path} fill="#112e25"/>
  </svg>;
}

export function TeamInvitation({url}:{url:string}) {
  const [notice,setNotice]=useState('');
  return <div className={styles.invite}>
    <InvitationCode url={url}/>
    <div><h3>Başvuru bağlantısı hazır</h3>
      <p>Bağlantıyı şimdi kopyalayın. Tek kişiye gönderin. Bu ekranı kapattıktan sonra yalnız davetin geçerlilik tarihi gösterilir.</p>
      <input aria-label="Davet bağlantısı" value={url} readOnly onFocus={event=>event.target.select()}/>
      <div className={styles.actions}>
        <button type="button" onClick={async()=>{
          try{await navigator.clipboard.writeText(url);setNotice('Bağlantı kopyalandı.');}
          catch{setNotice('Bağlantıyı seçip kopyalayabilirsiniz.');}
        }}>Kopyala</button>
        <a href={'https://wa.me/?text='+encodeURIComponent('TREX Tea bayi ekibime katılmak için başvuru bağlantınız\n'+url)}
          target="_blank" rel="noopener noreferrer">WhatsApp ile paylaş</a>
      </div>
      {notice&&<p role="status">{notice}</p>}
    </div>
  </div>;
}
