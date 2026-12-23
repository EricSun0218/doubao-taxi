const glyph={
  mic:'<rect x="8" y="2" width="8" height="13" rx="4"/><path d="M5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6"/>',
  mute:'<path d="m3 3 18 18M8 8v3a4 4 0 0 0 6.8 2.9M9.3 3.1A4 4 0 0 1 16 6v4M5 10v1a7 7 0 0 0 11 5.7M19 10v1l-.3 2M12 18v4M9 22h6"/>',
  stop:'<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  right:'<path d="m9 6 6 6-6 6"/>',
  down:'<path d="m6 9 6 6 6-6"/>',
  check:'<path d="m4 12 5 5L20 6" stroke-width="3"/>',
  close:'<path d="M6 6l12 12M18 6 6 18"/>',
  gear:'<path d="m10.1 2-.7 2.4-2 .9L5 4.4 2.8 8l1.8 1.9-.1 2.8-1.8 2L5 19l2.5-.7 2 1 .7 2.6h4l.6-2.5 2-1.1 2.4.8 2.3-4-1.9-2v-2.6l1.8-2.1-2.2-3.9-2.7.8-1.9-1L14 2z"/><circle cx="12" cy="12" r="3.4"/>',
  chat:'<path d="M5 4h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-6 4v-4H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z"/><path d="M7 9h10m-10 4h6"/>',
  mail:'<rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m3 6 8 6a1.6 1.6 0 0 0 2 0l8-6"/>',
  mailOpen:'<path d="M6 8 2.5 11v8a2 2 0 0 0 2 2h15a2 2 0 0 0 2-2v-8L18 8M2.5 11l9.5 5.5 9.5-5.5M6 13V3h12v10"/><path d="m9.5 8.5 1.7 1.7 3.5-3.7"/>',
  cabin:'<path d="M4 10l1.8-5a2 2 0 0 1 1.9-1.2h8.6A2 2 0 0 1 18.2 5l1.8 5M4 10h16a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2ZM5 14h2m10 0h2M5 18v2M19 18v2"/>',
  lab:'<path d="M8 3h8m-6 0v6l-6.5 9a2 2 0 0 0 1.8 3h13.4a2 2 0 0 0 1.8-3L14 9V3M7 14c5 3 6-3 10 0"/>',
  pin:'<path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/>',
  map:'<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15"/>',
  auto:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/><path d="M4 10h6m4 0h6m-8 4v7"/>',
  forward:'<path d="M12 21V3m-7 7 7-7 7 7"/>',
  leftTurn:'<path d="M18 21v-8a5 5 0 0 0-5-5H4m6-6L4 8l6 6"/>',
  rightTurn:'<path d="M6 21v-8a5 5 0 0 1 5-5h9m-6-6 6 6-6 6"/>',
  location:'<path d="m3 10 18-7-7 18-3-8Z" fill="currentColor"/>',
  play:'<path d="m5 4 14 8-14 8Z" fill="currentColor"/>',
  fast:'<path d="m3 5 9 7-9 7zm9 0 9 7-9 7z" fill="currentColor"/>',
  pause:'<path d="M8 5v14m8-14v14" stroke-width="4"/>',
  plus:'<path d="M5 12h14M12 5v14"/>',
  minus:'<path d="M5 12h14"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  road:'<path d="m7 3-4 18M17 3l4 18M12 4v3m0 4v3m0 4v3"/>',
  wave:'<path d="M3 10v4m4-9v14m5-17v20m5-15v10m4-7v4"/>',
  search:'<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  trash:'<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
  refresh:'<path d="M4 10a8 8 0 1 1 1 7M4 4v6h6"/>',
  flag:'<path d="M5 22V4c5-5 9 3 15-1v11c-6 4-10-4-15 1"/>',
  note:'<path d="M9 18V6l12-3v12M9 10l12-3"/><ellipse cx="5.6" cy="18" rx="3.4" ry="2.5"/><ellipse cx="17.6" cy="15" rx="3.4" ry="2.5"/>',
  shield:'<path d="M12 2c3 2 6 3 9 3v6c0 6-5 9-9 11-4-2-9-5-9-11V5c3 0 6-1 9-3Z"/><path d="m8 12 3 3 5-6"/>',
  help:'<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 3q-1 0-1 2m0 3h.01"/>'
}
export const icon=(id,n=20)=>'<svg aria-hidden="true" width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round">'+(glyph[id]||'')+'</svg>'
export const e=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const $=id=>document.getElementById(id)
export function html(el,s){
  if(el.markup!==s){el.innerHTML=s;el.markup=s}
}
export const button=(action,text,glyph='',cls='',attrs='')=>'<button type="button" class="'+cls+'" data-action="'+action+'" '+attrs+'>'+(glyph?icon(glyph):'')+text+'</button>'
export const formatTime=seconds=> Math.floor(seconds/60)+':'+String(Math.floor(seconds)%60).padStart(2,'0')
export const dist=d=>d>=1000?(d/1000).toFixed(1)+' km':Math.max(0,Math.round(d))+' m'
