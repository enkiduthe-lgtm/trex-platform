import { NextResponse } from 'next/server';
import { forwardSupport } from '../../support-proxy';

export const dynamic='force-dynamic';
export function GET(request:Request){
  if(!request.headers.get('x-support-token'))return NextResponse.json({message:'Canlı destek erişimi doğrulanamadı.'},{status:404,headers:{'Cache-Control':'no-store'}});
  return forwardSupport(request,'/recover','GET');
}
