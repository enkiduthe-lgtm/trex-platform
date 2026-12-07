const portraits=[
 ['Ada','#d9e9de','#c98d70','#49363b','#5a6e62'],
 ['Deniz','#e2ebe5','#bc8062','#433132','#367765'],
 ['Defne','#f3e5d5','#e1aa85','#6e4737','#597755'],
 ['Ege','#dce8ef','#ab725b','#2d302e','#566f5f'],
 ['Atlas','#eadbe3','#d69a78','#714536','#3f667a'],
 ['Duru','#d6ece6','#986451','#2d312f','#5c6f63'],
 ['Ekin','#e2e3f5','#d8a581','#50403c','#44725e'],
 ['İdil','#eae5cf','#b27b5e','#43342e','#5c6d62'],
 ['Toprak','#d9e8df','#a57152','#302c2a','#496780'],
 ['Güneş','#f1dfdb','#e5b694','#985e3e','#5d7264']
] as const;
export const avatarNames=portraits.map(p=>p[0]);
const styles=[
 'M17 31Q12 9 32 9Q52 8 47 32L43 24Q32 24 23 17L21 30Z',
 'M16 28Q14 15 22 15Q23 5 37 10Q48 9 48 27L44 23Q36 18 24 22L20 29Z',
 'M16 32V23Q15 10 31 9Q49 9 48 25V36L43 27V22Q30 23 23 17L20 33Z',
 'M17 27Q11 22 17 17Q15 11 23 12Q29 5 35 10Q43 7 46 15Q52 19 46 27L42 22Q31 24 22 21L20 27Z',
 'M17 28Q17 13 27 12Q38 6 46 14L48 22L43 26L41 19Q31 24 21 21L20 29Z',
 'M15 31Q10 20 18 16Q16 8 26 10Q32 4 38 10Q48 7 49 18Q55 26 47 34L42 24Q31 26 23 20L21 31Z',
 'M16 28Q16 9 32 10Q49 11 47 28L43 22Q40 17 37 16Q29 23 20 23L20 28Z',
 'M15 35Q11 18 22 13Q35 3 46 16L49 34L44 28L41 18Q32 25 22 23L19 35Z',
 'M17 27V20Q18 9 31 10Q45 9 47 19V26L43 23Q32 17 21 23L20 27Z',
 'M16 32Q10 14 27 11Q43 4 49 23L46 34L43 26Q34 23 30 18Q26 24 21 24L20 32Z'
];
export function ProfileAvatar({index,size=34}:{index:number;size?:number}){
 const i=portraits[index]?index:0;
 const [,bg,skin,hair,shirt]=portraits[i];
 return <svg aria-hidden="true" viewBox="0 0 64 64" width={size} height={size} style={{flexShrink:0,borderRadius:'50%'}}>
 <rect width="64" height="64" fill={bg}/>
 <circle cx="32" cy="32" r="28" fill="#fff" opacity=".24"/>
 <circle cx="32" cy="32" r="29" stroke="#fff" strokeWidth="1.5" fill="none" opacity=".72"/>
 <path d={i%2===0?'M2 16C11 23 19 14 19 3':'M59 15C51 17 47 10 50 3'} stroke="#fff" strokeWidth="2" fill="none" opacity=".7"/>
 <path d="M4 66q2-18 20-20h16q18 2 20 20" fill={shirt}/><path d="M26 40v6l6 6 6-6v-7" fill={skin}/>
 <ellipse cx="32" cy="29" rx="13" ry="16" fill={skin}/><path d="M22 32q2-2 5 0m10 0q2-2 5 0" stroke="#7e4841" strokeWidth="2" opacity=".25" fill="none" strokeLinecap="round"/><path d={styles[i]} fill={hair}/>
 <path d="M25 29h1m11 0h1" stroke="#34282b" strokeWidth="2.3" strokeLinecap="round"/>
 <path d="M29 37q3 2 6 0" fill="none" stroke="#80514b" strokeWidth="1.5" strokeLinecap="round"/>
 {(i===1||i===6||i===8)&&<g stroke="#414c45" strokeWidth="1.5" fill="none"><rect x="21" y="25.5" width="9" height="7" rx="3"/><rect x="34" y="25.5" width="9" height="7" rx="3"/><path d="M30 28h4"/></g>}
 <path d="m24 46 8 6-5 5-6-10m19-1-8 6 5 5 6-10" fill="#fff" opacity=".5"/><path d="M32 53v10" stroke="#273e35" opacity=".3"/><circle cx="40" cy="58" r="2" fill={bg} opacity=".88"/></svg>
}