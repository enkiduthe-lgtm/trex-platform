import { forwardSupport } from '../support-proxy';

export const dynamic='force-dynamic';
export function POST(request:Request){return forwardSupport(request,'','POST');}
