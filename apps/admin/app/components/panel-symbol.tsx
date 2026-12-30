const symbols = {
  users: 'M15 21v-2a6 6 0 0 0-12 0v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M17 4a4 4 0 0 1 0 7m1 4q4 1 4 6',
  bank: 'M2 9l10-6 10 6H2Zm3 3v6m5-6v6m4-6v6m5-6v6M2 21h20',
  chat: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Zm2 5h10M7 13h6',
  parcel: 'M3 7l9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5M12 12v10M7.5 4.5l9 5',
  truck: 'M2 17V5h12v12H8M2 17h2m10-9h4l4 5v4h-2m-4 0h-2M8 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm12 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  chart: 'M3 3v18h18M8 16v-5m5 5V5m5 11V8',
  wallet: 'M20 8V5a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h15v11H6a3 3 0 0 1-3-3V6m18 7h-5v3h5',
  award: 'M19 9A7 7 0 1 1 5 9a7 7 0 0 1 14 0ZM8 15l-1 7 5-3 5 3-1-7M9 9l2 2 4-4',
  bag: 'M4 8h16l1 13H3L4 8Zm4 2V6a4 4 0 1 1 8 0v4',
  return: 'M9 5 3 11l6 6M3 11h12a6 6 0 0 1 6 6v2',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6',
  cancel: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9 9l6 6m0-6-6 6',
  store: 'M3 10l2-7h14l2 7a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0ZM5 13v8h14v-8M10 21v-5h4v5',
  tag: 'M3 3h9l10 10-9 9L3 12V3ZM9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  file: 'M5 2h9l5 5v15H5V2Zm9 0v6h5M9 12h6m-6 4h5',
  shield: 'M12 2 3 6v5q0 7 9 11 9-4 9-11V6l-9-4ZM8 12l3 3 5-6',
  bell: 'M4 17h16l-2-3V9a6 6 0 1 0-12 0v5l-2 3Zm6 3q2 3 4 0M12 2v1',
  tools: 'M3 6h5m4 0h9M3 18h10m4 0h4M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm5 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  mail: 'M3 5h18v14H3V5Zm0 0 9 8 9-8',
  refresh: 'M21 10a9 9 0 0 0-15-5L3 9m0-5v5h5m-5 5a9 9 0 0 0 15 5l3-4m0 5v-5h-5',
  download: 'M12 3v12l-5-5m5 5 5-5M4 15v6h16v-6',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
} as const;
type SymbolName = keyof typeof symbols;
const orderStates:Record<string,SymbolName> = {
  PENDING_PAYMENT:'clock', PAID:'check', PROCESSING:'parcel', REGISTERED:'file',
  SHIPPED:'truck', DELIVERED:'check', CARRIER_RETURN:'return', REFUNDED:'wallet', CANCELLED:'cancel', ALL:'bag',
};
const teamViews:Record<string,SymbolName> = {
  members:'users', invite:'mail', chat:'chat', store:'store', shares:'tag', statement:'wallet', preview:'chart',
};
export const orderSymbol=(status:string)=>orderStates[status]??'bag';
export const teamSymbol=(section:string)=>teamViews[section]??'users';

export function PanelSymbol({name}:{name:SymbolName}) {
  return <svg className="panel-symbol" aria-hidden="true" focusable="false" width="18" height="18"
    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={symbols[name]}/>
  </svg>;
}
