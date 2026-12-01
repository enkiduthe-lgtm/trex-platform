import { NextResponse } from 'next/server';

function rejectCrossOrigin(request:Request){
  const origin=request.headers.get('origin');
  if(origin&&origin!==new URL(request.url).origin)return NextResponse.json({message:'Bu destek isteği bu siteden gönderilmelidir.'},{status:403,headers:{'Cache-Control':'no-store'}});
  if(request.headers.get('sec-fetch-site')==='cross-site')return NextResponse.json({message:'Bu destek isteği bu siteden gönderilmelidir.'},{status:403,headers:{'Cache-Control':'no-store'}});
  return null;
}

export async function forwardSupport(request:Request,path:string,method:'GET'|'POST'){
  const rejected=rejectCrossOrigin(request);if(rejected)return rejected;
  const configured=process.env.TREX_API_URL??process.env.NEXT_PUBLIC_API_URL;
  const base=configured?.replace(/\/$/,'').replace(/\/v1$/,'');
  if(!base)return NextResponse.json({message:'Canlı destek şu an kullanılamıyor.'},{status:503,headers:{'Cache-Control':'no-store'}});
  const headers=new Headers();
  if(method==='POST'){
    headers.set('Content-Type','application/json');
    const key=request.headers.get('idempotency-key');if(key)headers.set('Idempotency-Key',key);
  }
  const token=request.headers.get('x-support-token');if(token)headers.set('X-Support-Token',token);
  try{
    const response=await fetch(`${base}/v1/public/support-conversations${path}`,{
      method,headers,body:method==='POST'?await request.text():undefined,cache:'no-store',
    });
    return new NextResponse(await response.text(),{status:response.status,headers:{
      'Content-Type':response.headers.get('content-type')??'application/json; charset=utf-8',
      'Cache-Control':'no-store, max-age=0',
    }});
  }catch{
    return NextResponse.json({message:'Canlı destek servisine ulaşılamadı. Bağlantınızı kontrol edip aynı işlemi yeniden deneyin.'},{status:503,headers:{'Cache-Control':'no-store'}});
  }
}
