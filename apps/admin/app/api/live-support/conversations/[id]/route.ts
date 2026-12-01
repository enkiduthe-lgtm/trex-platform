import { NextResponse } from 'next/server';
import { forwardSupport } from '../../support-proxy';

export const dynamic='force-dynamic';
type Context={params:Promise<{id:string}>};
async function pathFor(context:Context){
  const {id}=await context.params;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return null;
  return `/${id}`;
}
export async function GET(request:Request,context:Context){
  const path=await pathFor(context);if(!path)return NextResponse.json({message:'Destek konuşması bulunamadı.'},{status:404,headers:{'Cache-Control':'no-store'}});
  return forwardSupport(request,path,'GET');
}
export async function POST(request:Request,context:Context){
  const path=await pathFor(context);if(!path)return NextResponse.json({message:'Destek konuşması bulunamadı.'},{status:404,headers:{'Cache-Control':'no-store'}});
  return forwardSupport(request,`${path}/messages`,'POST');
}
