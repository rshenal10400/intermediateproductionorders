'use strict';
{
const $=i=>document.getElementById(i);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const parseD=s=>{const [y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)};
const addD=(s,n)=>{const d=parseD(s);d.setDate(d.getDate()+n);return iso(d)};
const DOW=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const PRI=['Critical','High','Medium','Low'];
const HEAD=['Production Order No','Work Center','Material','Planned Quantity','Planned Start','Start Time','Planned End','End Time','Priority','Material Family','Version','Type'];
const PLANT={B110:'EWA',B120:'MCB & MCCB',B121:'LED',B130:'Panel board',B140:'Cable',B141:'Aluminium',B150:'PVC',B160:'TV',B240:'Copper rod',D100:'PCEL'};
const ls={get(k,d){try{const v=localStorage.getItem('ipo.'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},set(k,v){try{localStorage.setItem('ipo.'+k,JSON.stringify(v))}catch(e){}}};
function toast(t){const e=$('toast');e.textContent=t;e.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>e.style.display='none',3500)}

// ================= storage: Firebase Firestore, or this browser =================
const DATA_V=12; // raise this when a file in data/ changes, so browsers do not use a cached copy
const COLLS=['config','depts','overrides','plans','rowsets'];
function localStore(){
  const subs={};
  const read=c=>ls.get('db.'+c,{});
  addEventListener('storage',e=>{const c=COLLS.find(c=>e.key==='ipo.db.'+c);if(c&&subs[c])subs[c](read(c))});
  return{kind:'local',
    watch(c,cb){subs[c]=cb;cb(read(c))},
    async set(c,id,data){const m=read(c);m[id]=data;ls.set('db.'+c,m);subs[c]?.(m)},
    async del(c,id){const m=read(c);delete m[id];ls.set('db.'+c,m);subs[c]?.(m)}};
}
function loadScript(src){return new Promise((ok,no)=>{const s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=()=>no(new Error('Could not load '+src));document.head.appendChild(s)})}
async function firebaseStore(cfg){
  const V='10.12.2';
  await loadScript(`https://www.gstatic.com/firebasejs/${V}/firebase-app-compat.js`);
  await loadScript(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore-compat.js`);
  const app=firebase.apps.length?firebase.app():firebase.initializeApp(cfg);
  const fs=app.firestore();
  const pre=(cfg.collectionPrefix||'ipo_');
  return{kind:'firebase',project:cfg.projectId,
    watch(c,cb,err){fs.collection(pre+c).onSnapshot(s=>{const m={};s.forEach(d=>m[d.id]=d.data());cb(m)},e=>err?.(e))},
    set:(c,id,data)=>fs.collection(pre+c).doc(id).set(data),
    del:(c,id)=>fs.collection(pre+c).doc(id).delete()};
}
function fbConfig(){const c=ls.get('fbcfg',null)||window.FIREBASE_CONFIG;return c&&c.projectId&&c.apiKey?c:null}

// ================= state =================
const S={cfg:{shiftStart:'07:30',hours:16,offDays:[0],holidays:[],eff:85},depts:[],ov:{},plans:{},
  rout:{},extra:{},mach:{},machines:null,bom:null,desc:{},type:{},wcs:[],wcName:{},
  plant:ls.get('plant',''),dept:ls.get('dept',''),date:iso(new Date()),ndays:ls.get('ndays',7),rows:[],rowsets:{},dirty:false,sug:[]};
let store=null,deptsFromStore=false;

// ================= scheduling =================
function isOff(ds){const c=S.cfg;return (c.offDays||[]).includes(parseD(ds).getDay())||(c.holidays||[]).includes(ds)}
function hm2m(t){const [h,m]=String(t||'07:30').split(':').map(Number);return h*60+(m||0)}
function m2hm(m){m=Math.floor(m+1e-6);return pad(Math.floor(m/60)%24)+':'+pad(m%60)}
function mpc(wc,mat){ // effective minutes per piece
  const o=S.ov[wc]?.[mat];if(o>0)return o;
  const x=S.extra[wc]?.[mat];if(x>0)return x; // floor rate learned from the 17-Dec orders CSV
  const s=S.rout[mat]?.[wc];return s>0?s/((+S.cfg.eff||100)/100):0;
}
function mpcNoOv(wc,mat){const x=S.extra[wc]?.[mat];if(x>0)return x;const s=S.rout[mat]?.[wc];return s>0?s/((+S.cfg.eff||100)/100):0}
// Rule: a calculated run of more than CAP_OVER days is treated as a wrong routing time and set to CAP_TO days (calendar days,
// moved to the next working day if it lands on an off day). A run rate typed in Setup is trusted and never capped.
const CAP_OVER=30,CAP_TO=7;
function schedule(ds,wc,mat,qty){
  const s=rawSchedule(ds,wc,mat,qty);
  if(S.ov[wc]?.[mat]>0)return s;
  const len=Math.round((parseD(s.end)-parseD(s.first))/864e5)+(hm2m(s.endT)-hm2m(S.cfg.shiftStart))/1440;
  if(len<=CAP_OVER)return s;
  let e=addD(s.first,CAP_TO),g=0;while(isOff(e)&&g++<60)e=addD(e,1);
  return{...s,end:e,endT:S.cfg.shiftStart,cap:true};
}
function rawSchedule(ds,wc,mat,qty){
  const m=mpc(wc,mat),cap=Math.round((+S.cfg.hours||16)*60),st=hm2m(S.cfg.shiftStart);
  let mins=m?qty*m:0,d=ds,g=0;
  while(isOff(d)&&g++<60)d=addD(d,1);
  const first=d;
  for(g=0;g<5000;g++){
    if(!isOff(d)){if(mins<=cap){const t=st+mins;return{first,end:t>=1440?addD(d,1):d,endT:m2hm(t),m}}mins-=cap}
    d=addD(d,1);
  }
  return{first,end:d,endT:S.cfg.shiftStart,m};
}
const yymmdd=ds=>ds.slice(2,4)+ds.slice(5,7)+ds.slice(8,10);
const validL=l=>l.wc&&l.mat&&+l.qty>0;
function sortIdx(lines){return lines.map((l,i)=>({l,i})).filter(x=>validL(x.l)).sort((a,b)=>a.l.wc<b.l.wc?-1:a.l.wc>b.l.wc?1:a.i-b.i)}
function orderRows(ds,lines){
  const seq={};
  return sortIdx(lines).map(({l})=>{seq[l.wc]=(seq[l.wc]||0)+1;const s=schedule(ds,l.wc,l.mat,+l.qty);
    return[`${l.wc}-${yymmdd(ds)}-${String(seq[l.wc]).padStart(3,'0')}`,l.wc,l.mat,String(+l.qty),ds,S.cfg.shiftStart,s.end,s.endT,l.pri||'Critical',l.fam||'N/A',l.ver||'VL01',l.type||'']});
}

// ================= departments =================
// One group per plant + "group" column of the work-centre master. Plants without groups fall back to the responsible person.
function defaultDepts(){
  const g=new Map();
  S.wcs.forEach(w=>{const p=w.plant||'X',n=w.group||w.hod||'Unassigned',k=p+'|'+n;if(!g.has(k))g.set(k,{plant:p,name:n,grouped:!!w.group,wcs:[]});g.get(k).wcs.push(w.id)});
  return[...g.values()].sort((a,b)=>a.plant<b.plant?-1:a.plant>b.plant?1:0).map((d,i)=>({id:((d.grouped?'g_':'d_')+d.plant+'_'+d.name).replace(/[^A-Za-z0-9_-]/g,'').toLowerCase(),plant:d.plant,name:d.name,wcs:[...new Set(d.wcs)],order:i}));
}
const plantOf=d=>d?.plant||S.wcs.find(w=>(d?.wcs||[]).includes(w.id))?.plant||'';
const plantName=p=>p?p+(PLANT[p]?' · '+PLANT[p]:''):'No plant';
const plants=()=>[...new Set(S.depts.map(plantOf))].sort();
const deptLabel=d=>`${plantOf(d)} ${d.name}`.trim();
const deptOf=id=>S.depts.find(d=>d.id===id);
const curDept=()=>deptOf(S.dept)||S.depts[0];
const wcDepts=wc=>S.depts.filter(d=>(d.wcs||[]).includes(wc));
function renderDeptSelect(){
  const ps=plants();
  if(!deptOf(S.dept)){const d=S.depts.find(d=>plantOf(d)===S.plant)||S.depts[0];if(d)S.dept=d.id}
  S.plant=plantOf(curDept());
  $('plant').innerHTML=ps.map(p=>`<option value="${esc(p)}"${p===S.plant?' selected':''}>${esc(plantName(p))}</option>`).join('');
  $('dept').innerHTML=S.depts.filter(d=>plantOf(d)===S.plant).map(d=>`<option value="${esc(d.id)}"${d.id===S.dept?' selected':''}>${esc(d.name)}</option>`).join('');
}
function routedWcInDept(mat,dep=curDept()){const r=S.rout[mat]||{};return(dep?.wcs||[]).find(w=>r[w]!=null||S.ov[w]?.[mat]||S.extra[w]?.[mat])||''}

// ================= plan matrix =================
const pid=(ds,dep)=>ds+'__'+dep;
const days=()=>{const n=+S.ndays||7,o=[];for(let i=0;i<n;i++)o.push(addD(S.date,i));return o};
const newRow=(mat='')=>({mat,wc:'',wcSet:false,pri:'Critical',fam:'N/A',ver:'VL01',type:'',q:{}});
// machines whose work-centre name lists the item, e.g. "CKD-A01-1138/39/2233" makes 299-1138, 299-1139, 299-2233
// CKD machines and the items they make. Default: item codes in the machine names ("CKD-A01-1138/39/2233" = 299-1138, 299-1139, 299-2233),
// plus 299-6233 on 11543V10. Once saved in Setup, the saved list is used instead.
function defaultMachines(){const m={};S.wcs.forEach(w=>{const g=String(w.name||'').match(/^CKD-A\d+-([\d\/]+)\s*$/i);if(!g)return;let prev='';
  m[w.id]=m[w.id]||[];g[1].split('/').filter(Boolean).forEach(p=>{const full=p.length<prev.length?prev.slice(0,prev.length-p.length)+p:p;prev=full;m[w.id].push('299-'+full)})});
  if(m['11543V10']&&!m['11543V10'].includes('299-6233'))m['11543V10'].push('299-6233');return m}
function machineMap(){const src=S.machines||defaultMachines(),m={};Object.entries(src).forEach(([wc,items])=>(items||[]).forEach(it=>(m[it]=m[it]||[]).push(wc)));return m}
function routedWcs(mat,dep=curDept()){ // work centres that make the item: machine named for it, then routing (this department first)
  const ws=dep?.wcs||[],r=S.rout[mat]||{},ov=w=>S.ov[w]?.[mat]||S.extra[w]?.[mat];
  const mach=S.mach[mat]||[],inDept=ws.filter(w=>r[w]!=null||ov(w)),anyWc=Object.keys(r);
  Object.keys(S.ov).concat(Object.keys(S.extra)).forEach(w=>{if(ov(w))anyWc.push(w)});
  const all=[...new Set([...mach.filter(w=>ws.includes(w)),...inDept,...mach,...anyWc])];
  return all;
}
function autoWc(row){if(!row.mat){row.wc='';return}const c=routedWcs(row.mat);if(!row.wcSet||!row.wc)row.wc=c[0]||'';}
const qn=v=>{const n=+String(v??'').replace(/[, ]/g,'');return n>0?n:0};
function loadPlan(){
  const dep=curDept();S.rows=[];if(!dep){renderPlan();return}
  const key=r=>r.mat+'|'+r.wc,map=new Map();
  (S.rowsets[dep.id]?.rows||[]).forEach(r=>{const x={...newRow(r.mat),...r,q:{},wcSet:!!r.wcSet};autoWc(x);if(!map.has(key(x)))map.set(key(x),x)});
  days().forEach(d=>(S.plans[pid(d,dep.id)]?.lines||[]).forEach(l=>{const k=l.mat+'|'+l.wc;let x=map.get(k);
    if(!x){x={...newRow(l.mat),wc:l.wc,wcSet:true,pri:l.pri||'Critical',fam:l.fam||'N/A',ver:l.ver||'VL01',type:l.type||''};map.set(k,x)}
    x.q[d]=(x.q[d]||0)+(+l.qty)}));
  S.rows=[...map.values()];
  for(let i=0;i<3||S.rows.length<8;i++)S.rows.push(newRow());
  S.dirty=false;closeSug();renderPlan();
}
function setDirty(){S.dirty=true;renderStatus()}
function renderStatus(){
  const dep=curDept(),ds=days(),saved=ds.map(d=>S.plans[pid(d,dep?.id)]).filter(Boolean);
  const last=saved.sort((a,b)=>(b.savedAt||0)-(a.savedAt||0))[0],e=$('status');
  e.className=S.dirty?'dirty':'';
  e.textContent=S.dirty?'Unsaved changes':last?`${saved.length} of ${ds.length} days saved · last ${new Date(last.savedAt).toLocaleString()}${last.savedBy?' by '+last.savedBy:''}`:'Nothing saved for these dates yet';
  $('revert').disabled=!S.dirty;
}
// lines for one date, in row order
const linesFor=d=>S.rows.filter(r=>r.mat&&r.wc&&qn(r.q[d])).map(r=>({wc:r.wc,mat:r.mat,qty:qn(r.q[d]),pri:r.pri,fam:r.fam||'N/A',ver:r.ver||'VL01',type:r.type||''}));
function cellInfo(){ // {date:{rowIndex:{no,end,nr}}}
  const out={};days().forEach(d=>{out[d]={};const seq={};
    S.rows.map((r,i)=>({r,i})).filter(x=>x.r.mat&&x.r.wc&&qn(x.r.q[d])).sort((a,b)=>a.r.wc<b.r.wc?-1:a.r.wc>b.r.wc?1:a.i-b.i)
      .forEach(({r,i})=>{seq[r.wc]=(seq[r.wc]||0)+1;const s=schedule(d,r.wc,r.mat,qn(r.q[d]));
        out[d][i]={no:`${r.wc}-${yymmdd(d)}-${String(seq[r.wc]).padStart(3,'0')}`,end:`${s.end} ${s.endT}`,nr:!s.m,cap:!!s.cap}})});
  return out;
}
function wcCell(r,i){
  if(!r.mat)return'';
  const c=routedWcs(r.mat),dep=curDept(),mine=(dep?.wcs||[]).filter(w=>!c.includes(w)),rest=S.wcs.map(w=>w.id).filter((w,k,a)=>a.indexOf(w)===k&&!c.includes(w)&&!mine.includes(w));
  if(r.wc&&!c.includes(r.wc)&&!mine.includes(r.wc)&&!rest.includes(r.wc))rest.unshift(r.wc);
  const o=w=>`<option value="${esc(w)}"${w===r.wc?' selected':''}>${esc(w)}${S.wcName[w]?' · '+esc(S.wcName[w]):''}</option>`;
  const g=(l,a)=>a.length?`<optgroup label="${l}">${a.map(o).join('')}</optgroup>`:'';
  const outside=r.wc&&dep&&!(dep.wcs||[]).includes(r.wc);
  return`<select data-k="wc" data-i="${i}" aria-label="Work centre" title="${esc(S.wcName[r.wc]||'')}${outside?' (not in this group)':''}"${r.wc?'':' style="border-color:var(--red)"'}>${r.wc?'':'<option value="">Pick work centre</option>'}${g('Makes this item (routing)',c)}${g('This group',mine)}${g('All work centres',rest)}</select>${outside?'<div class="small muted">other group</div>':''}`;
}
function rowHtml(r,i,ds=days(),info=cellInfo()){let tot=0;
    const cells=ds.map((d,j)=>{const v=qn(r.q[d]);tot+=v;const c=info[d][i];
      return`<td class="q${isOff(d)?' off':''}${v?' has':''}${c?.nr?' nr':''}" title="${c?esc(c.no+'  ·  ends '+c.end+(c.nr?'  ·  no run rate':'')+(c.cap?`  ·  over ${CAP_OVER} days by routing, set to ${CAP_TO}`:'')):''}"><input data-r="${i}" data-c="${j+1}" inputmode="numeric" value="${v||''}" aria-label="${esc((r.mat||'row '+(i+1))+' '+d)}"></td>`}).join('');
    return`<tr data-i="${i}"><td class="it"><input data-r="${i}" data-c="0" value="${esc(r.mat)}" list="matList" placeholder="item code" autocomplete="off" aria-label="Item code"><div class="ds">${esc(S.desc[r.mat]||'')}</div></td>
      <td class="wc">${wcCell(r,i)}</td>
      <td class="pr"><select data-k="pri" data-i="${i}" aria-label="Priority">${PRI.map(p=>`<option${p===r.pri?' selected':''}>${p}</option>`).join('')}</select></td>
      ${cells}<td class="tot">${tot?tot.toLocaleString():''}</td><td class="x"><button data-del="${i}" aria-label="Delete row">✕</button></td></tr>`}
function renderPlan(){
  const ds=days(),info=cellInfo();
  const head=`<thead><tr><th class="it" style="text-align:start">Item</th><th>Work centre</th><th>Priority</th>${ds.map(d=>`<th class="${isOff(d)?'off':''}">${DOW[parseD(d).getDay()]}<br>${d.slice(5).replace('-','/')}</th>`).join('')}<th>Total</th><th></th></tr></thead>`;
  const body=S.rows.map((r,i)=>rowHtml(r,i,ds,info)).join('');
  const foot=`<tfoot><tr><td class="it" style="text-align:start">Day total</td><td></td><td></td>${ds.map(d=>{const t=S.rows.reduce((a,r)=>a+(r.mat?qn(r.q[d]):0),0);return`<td class="${isOff(d)?'off':''}">${t?t.toLocaleString():''}</td>`}).join('')}<td>${S.rows.reduce((a,r)=>a+(r.mat?ds.reduce((b,d)=>b+qn(r.q[d]),0):0),0).toLocaleString()}</td><td></td></tr></tfoot>`;
  $('mx').innerHTML=head+`<tbody>${body}</tbody>`+foot;
  renderMatList();renderStatus();renderKpis(info);
}
function renderKpis(info=cellInfo()){
  const all=Object.values(info).flatMap(o=>Object.values(o));let last='';all.forEach(c=>{if(c.end>last)last=c.end});
  const items=S.rows.filter(r=>r.mat).length,unr=S.rows.filter(r=>r.mat&&!r.wc).length,nr=all.filter(c=>c.nr).length;
  const tq=S.rows.reduce((a,r)=>a+(r.mat?days().reduce((b,d)=>b+qn(r.q[d]),0):0),0);
  $('kpis').innerHTML=[['Items',items],['Orders',all.length],['Total qty',tq.toLocaleString()],['Latest end',last?last.slice(5).replace('-','/'):'–'],
    [unr?'Items with no work centre':(nr?'Orders without run rate':'Run rates'),unr||nr||'All found',(unr||nr)?'warn':'']]
    .map(([k,n,c])=>`<div class="${c||''}"><span class="small muted">${k}</span><b>${esc(n)}</b></div>`).join('');
}
// light refresh after a quantity edit: titles, classes, totals
let refT=0;function softRefresh(){clearTimeout(refT);refT=setTimeout(()=>{
  const ds=days(),info=cellInfo(),tb=$('mx').tBodies[0];
  [...tb.rows].forEach(tr=>{const i=+tr.dataset.i,r=S.rows[i];let tot=0;
    ds.forEach((d,j)=>{const td=tr.cells[3+j],v=qn(r.q[d]),c=info[d][i];tot+=v;td.classList.toggle('has',!!v);td.classList.toggle('nr',!!c?.nr);td.title=c?c.no+'  ·  ends '+c.end+(c.nr?'  ·  no run rate':'')+(c.cap?`  ·  over ${CAP_OVER} days by routing, set to ${CAP_TO}`:''):''});
    tr.cells[3+ds.length].textContent=tot?tot.toLocaleString():''});
  const f=$('mx').tFoot.rows[0];ds.forEach((d,j)=>{const t=S.rows.reduce((a,r)=>a+(r.mat?qn(r.q[d]):0),0);f.cells[3+j].textContent=t?t.toLocaleString():''});
  f.cells[3+ds.length].textContent=S.rows.reduce((a,r)=>a+(r.mat?ds.reduce((b,d)=>b+qn(r.q[d]),0):0),0).toLocaleString();
  renderKpis(info)},120)}
function renderMatList(){
  let dl=$('matList');if(!dl){dl=document.createElement('datalist');dl.id='matList';document.body.appendChild(dl)}
  const ws=new Set(curDept()?.wcs||[]),out=[];
  for(const [m,r] of Object.entries(S.rout)){for(const w in r)if(ws.has(w)){out.push(m);break}if(out.length>=4000)break}
  dl.innerHTML=out.sort().map(k=>`<option value="${esc(k)}">${esc(S.desc[k]||'')}</option>`).join('');
}
function setItem(i,mat){const r=S.rows[i];mat=mat.trim().toUpperCase();if(r.mat===mat)return false;r.mat=mat;r.wcSet=false;autoWc(r);const j=S.rows.findIndex((x,k)=>k!==i&&x.mat===mat&&mat);if(j>=0)toast(`${mat} is already in row ${j+1}. Both rows will become separate orders.`);return true}
function rowEl(i){return $('mx').tBodies[0].rows[i]}
$('mx').addEventListener('input',e=>{
  const t=e.target;
  if(t.dataset.c==='0'){const i=+t.dataset.r;S.rows[i].mat=t.value.trim().toUpperCase();setDirty();return}
  if(t.dataset.c){const i=+t.dataset.r,d=days()[+t.dataset.c-1];S.rows[i].q[d]=qn(t.value);setDirty();softRefresh();return}
});
$('mx').addEventListener('change',e=>{
  const t=e.target;
  if(t.dataset.c==='0'){const i=+t.dataset.r,v=t.value;S.rows[i].mat='';setItem(i,v);if(S.rows[i].mat&&i===S.rows.length-1)addRow(false);const tr=rowEl(i);tr.querySelector('.ds').textContent=S.desc[S.rows[i].mat]||(S.rows[i].mat?'Unknown item':'');tr.cells[1].innerHTML=wcCell(S.rows[i],i);t.value=S.rows[i].mat;setDirty();softRefresh();return}
  if(t.dataset.k==='wc'){const r=S.rows[+t.dataset.i];r.wc=t.value;r.wcSet=true;setDirty();softRefresh();return}
  if(t.dataset.k==='pri'){S.rows[+t.dataset.i].pri=t.value;setDirty()}
});
$('mx').addEventListener('click',e=>{const b=e.target.closest('[data-del]');if(!b)return;S.rows.splice(+b.dataset.del,1);if(!S.rows.length)S.rows.push(newRow());renderPlan();setDirty()});
// keyboard: Enter / arrows move between cells
$('mx').addEventListener('keydown',e=>{
  const t=e.target;if(!t.dataset||t.dataset.r==null)return;
  const mv={ArrowDown:[1,0],Enter:[1,0],ArrowUp:[-1,0]}[e.key]||((e.key==='ArrowRight'&&t.selectionStart===t.value.length)?[0,1]:(e.key==='ArrowLeft'&&t.selectionStart===0)?[0,-1]:null);
  if(!mv)return;e.preventDefault();if(t.dataset.c==='0')t.dispatchEvent(new Event('change',{bubbles:true}));
  let r=+t.dataset.r+mv[0],c=+t.dataset.c+mv[1];if(r>=S.rows.length)addRow(false);
  $('mx').querySelector(`input[data-r="${Math.max(0,r)}"][data-c="${Math.max(0,Math.min(days().length,c))}"]`)?.focus();
});
// paste a block from Excel into any cell
function splitLines(txt){return txt.replace(/\r/g,'').split('\n').filter((l,i,a)=>l.trim()||i<a.length-1).map(l=>l.includes('\t')?l.split('\t'):l.split(/[,;]/))}
function applyGrid(grid,r0,c0){
  const ds=days();let n=0;
  grid.forEach((cols,i)=>{const ri=r0+i;while(S.rows.length<=ri)S.rows.push(newRow());
    cols.forEach((v,j)=>{const c=c0+j;if(c===0){if(v.trim())setItem(ri,v)}else if(c<=ds.length){S.rows[ri].q[ds[c-1]]=qn(v)}});n++});
  renderPlan();setDirty();return n;
}
$('mx').addEventListener('paste',e=>{
  const t=e.target;if(t.dataset?.r==null)return;const txt=e.clipboardData?.getData('text')||'';
  if(!/[\t\n]/.test(txt.trim()))return;e.preventDefault();
  applyGrid(splitLines(txt),+t.dataset.r,+t.dataset.c);
});
$('pasteAdd').onclick=()=>{
  const g=splitLines($('paste').value).filter(c=>c[0]?.trim());if(!g.length)return;
  let r0=S.rows.length;while(r0>0&&!S.rows[r0-1].mat&&!Object.values(S.rows[r0-1].q).some(qn))r0--;
  const n=applyGrid(g,r0,0);$('pasteMsg').textContent=`${n} row${n===1?'':'s'} added`;$('paste').value='';
};
function addRow(focus=true){
  S.rows.push(newRow());const i=S.rows.length-1,tb=$('mx').tBodies[0];
  if(tb){const tmp=document.createElement('tbody');tmp.innerHTML=rowHtml(S.rows[i],i);tb.appendChild(tmp.firstElementChild)}else renderPlan();
  const inp=$('mx').querySelector(`input[data-r="${i}"][data-c="0"]`);if(!inp)return;
  const tr=inp.closest('tr'),box=$('mxWrap');
  // keep the new row clear of the pinned header and Day total bar
  box.scrollTop=Math.max(0,tr.offsetTop-box.clientHeight/2);
  if(focus){inp.focus({preventScroll:true});tr.classList.add('flash');setTimeout(()=>tr.classList.remove('flash'),1200)}
}
$('add').onclick=$('addTop').onclick=()=>addRow(true);
$('dropEmpty').onclick=()=>{S.rows=S.rows.filter(r=>r.mat);if(!S.rows.length)S.rows.push(newRow());renderPlan();setDirty()};
$('revert').onclick=loadPlan;
async function savePlan(){
  const dep=curDept();if(!dep){toast('Add a group in Setup first');return false}
  document.activeElement?.dispatchEvent?.(new Event('change',{bubbles:true}));
  const bad=S.rows.filter(r=>r.mat&&!r.wc&&days().some(d=>qn(r.q[d])));
  if(bad.length){toast(`Pick a work centre for ${bad.map(r=>r.mat).slice(0,3).join(', ')}${bad.length>3?'…':''} first`);return false}
  const who=$('who').value.trim().slice(0,60),now=Date.now();let ok=true;
  for(const d of days()){const lines=linesFor(d),k=pid(d,dep.id);
    if(lines.length){const doc={date:d,dept:dep.id,lines,savedAt:now,savedBy:who};ok=ok&&await put('plans',k,doc);if(ok)S.plans[k]=doc}
    else if(S.plans[k]){ok=ok&&await drop('plans',k);if(ok)delete S.plans[k]}}
  const rows=S.rows.filter(r=>r.mat).map(r=>({mat:r.mat,wc:r.wc,wcSet:!!r.wcSet,pri:r.pri,fam:r.fam,ver:r.ver,type:r.type}));
  ok=ok&&await put('rowsets',dep.id,{rows,savedAt:now});
  if(ok){S.rowsets[dep.id]={rows};S.dirty=false;renderStatus();toast(`Saved ${deptLabel(dep)}, ${days()[0]} to ${days().at(-1)}`)}
  return ok;
}
$('save').onclick=savePlan;
$('saveDl').onclick=async()=>{
  if(!await savePlan())return;const dep=curDept();
  const rows=days().flatMap(d=>orderRows(d,linesFor(d)));
  if(!rows.length)return toast('No quantities entered for these dates');
  let sel=rows;
  $('pickTitle').textContent=`${deptLabel(dep)}: lines for the CSV`;
  pickList($('pickT'),rows,new Set(),s=>{sel=s;$('pickSum').textContent=`${s.length} of ${rows.length} orders ticked`;$('pickDl').disabled=!s.length});
  $('pickDl').onclick=()=>{downloadCsv(sel,`Production Orders - ${iso(new Date())}.csv`);$('pickDlg').close()};
  $('pickDlg').showModal();
};
$('pickX').onclick=()=>$('pickDlg').close();
let armed=0;
function guard(){if(!S.dirty)return true;if(Date.now()-armed<5000){armed=0;return true}armed=Date.now();toast('Unsaved changes. Save, or repeat within 5 s to discard them.');return false}
$('plant').onchange=e=>{if(!guard())return e.target.value=S.plant;S.plant=e.target.value;ls.set('plant',S.plant);S.dept=S.depts.find(d=>plantOf(d)===S.plant)?.id||'';ls.set('dept',S.dept);renderDeptSelect();loadPlan()};
$('dept').onchange=e=>{if(!guard())return e.target.value=S.dept;S.dept=e.target.value;ls.set('dept',S.dept);loadPlan()};
$('date').onchange=e=>{if(!e.target.value)return;if(!guard())return e.target.value=S.date;S.date=e.target.value;loadPlan()};
$('ndays').onchange=e=>{if(!guard())return e.target.value=S.ndays;S.ndays=+e.target.value;ls.set('ndays',S.ndays);loadPlan()};
function goDay(ds){if(!guard())return;S.date=ds;$('date').value=ds;loadPlan()}
$('prevD').onclick=()=>goDay(addD(S.date,-S.ndays));$('nextD').onclick=()=>goDay(addD(S.date,S.ndays));$('today').onclick=()=>goDay(iso(new Date()));

// ================= suggest from FG plans (BOM explosion) =================
async function ensureBom(){if(S.bom)return S.bom;$('sugSum').textContent='Loading BOM…';S.bom=await (await fetch('data/bom.json?v='+DATA_V)).json();return S.bom}
function closeSug(){$('sugPanel').hidden=true;S.sug=[]}
$('sugClose').onclick=closeSug;
$('sugBtn').onclick=async()=>{
  const dep=curDept();if(!dep)return;$('sugPanel').hidden=false;$('sugT').innerHTML='';
  const bom=await ensureBom(),ws=new Set(dep.wcs||[]),ds=days(),need={},from={};let nsrc=0;
  const routedHere=c=>Object.keys(S.rout[c]||{}).some(w=>ws.has(w))||(dep.wcs||[]).some(w=>S.ov[w]?.[c]||S.extra[w]?.[c]);
  ds.forEach(d=>Object.values(S.plans).filter(p=>p.date===d&&p.dept!==dep.id).forEach(p=>{nsrc++;
    const walk=(item,qty,root,depth)=>{if(depth>12)return;for(const [c,q] of bom[item]||[]){const r=qty*q;
      if(routedHere(c)){need[c]=need[c]||{};need[c][d]=(need[c][d]||0)+r;(from[c]=from[c]||new Set()).add(root)}
      if(bom[c])walk(c,r,root,depth+1)}};
    (p.lines||[]).forEach(l=>walk(l.mat,+l.qty,l.mat,0))}));
  S.sug=Object.entries(need).map(([m,q])=>({mat:m,wc:routedWcs(m,dep)[0]||'',q:Object.fromEntries(Object.entries(q).map(([d,v])=>[d,Math.ceil(v-1e-9)])),from:[...from[m]]}))
    .sort((a,b)=>a.wc<b.wc?-1:a.wc>b.wc?1:a.mat<b.mat?-1:1);
  $('sugSum').textContent=nsrc?`${S.sug.length} components from ${nsrc} saved group-day plans`:'No other group has saved plans for these dates yet';
  $('sugT').innerHTML=`<thead><tr><th><input type="checkbox" class="cb" id="sugAll" checked aria-label="Select all"></th><th>Item</th><th>Work centre</th><th>Description</th>${ds.map(d=>`<th class="num">${d.slice(5).replace('-','/')}</th>`).join('')}<th>Used in</th></tr></thead><tbody>`+
    (S.sug.map((s,i)=>`<tr><td><input type="checkbox" class="cb" data-s="${i}" checked aria-label="Select ${esc(s.mat)}"></td><td><b>${esc(s.mat)}</b></td><td>${esc(s.wc)}</td><td class="small">${esc(S.desc[s.mat]||'')}</td>${ds.map(d=>`<td class="num">${s.q[d]?s.q[d].toLocaleString():''}</td>`).join('')}<td class="small muted">${esc(s.from.slice(0,3).join(', '))}${s.from.length>3?' +'+(s.from.length-3):''}</td></tr>`).join('')||`<tr><td colspan="${5+ds.length}" class="muted">Nothing in those plans is made on this group's work centres.</td></tr>`)+'</tbody>';
  $('sugAll').onchange=e=>document.querySelectorAll('#sugT [data-s]').forEach(c=>c.checked=e.target.checked);
};
$('sugAdd').onclick=()=>{
  const picked=[...document.querySelectorAll('#sugT [data-s]:checked')].map(c=>S.sug[+c.dataset.s]);
  if(!picked.length)return toast('Nothing selected');
  S.rows=S.rows.filter(r=>r.mat||Object.values(r.q).some(qn));
  picked.forEach(s=>{let r=S.rows.find(x=>x.mat===s.mat&&x.wc===s.wc);if(!r){r=newRow(s.mat);r.wc=s.wc;S.rows.push(r)}Object.assign(r.q,s.q)});
  closeSug();renderPlan();setDirty();toast(`${picked.length} items added. Check the quantities against stock, then save.`);
};

// ================= export =================
const exDepts=()=>[...document.querySelectorAll('#exDepts input:checked')].map(i=>i.value);
const exShown=()=>{const p=$('exPlant').value;return S.depts.filter(d=>!p||plantOf(d)===p)};
// the choice is remembered as the groups switched off, so new groups are included by default
function exRemember(){const off=new Set(ls.get('exOff',[])),on=new Set(exDepts());exShown().forEach(d=>on.has(d.id)?off.delete(d.id):off.add(d.id));ls.set('exOff',[...off])}
function renderExport(){
  const off=new Set(ls.get('exOff',[])),cur=ls.get('exPlant','');
  $('exPlant').innerHTML='<option value="">All plants</option>'+plants().map(p=>`<option value="${esc(p)}"${p===cur?' selected':''}>${esc(plantName(p))}</option>`).join('');
  $('exDepts').innerHTML=exShown().map(d=>`<label><input type="checkbox" value="${esc(d.id)}"${off.has(d.id)?'':' checked'}> ${esc(deptLabel(d))}</label>`).join('');
  buildExport();
}
function exportRows(){
  const f=$('exFrom').value,t=$('exTo').value,deps=new Set(exDepts());if(!f||!t)return[];
  const by={};Object.values(S.plans).forEach(p=>{if(p.date>=f&&p.date<=t&&deps.has(p.dept))(by[p.date]=by[p.date]||[]).push(...(p.lines||[]))});
  return Object.keys(by).sort().flatMap(d=>orderRows(d,by[d]));
}
const csvText=rows=>[HEAD,...rows].map(r=>r.map(v=>/[",\r\n]/.test(v)?'"'+String(v).replace(/"/g,'""')+'"':v).join(',')).join('\r\n')+'\r\n';
// Tick list of order lines. Everything starts ticked; `off` holds the lines the user unticked. Order numbers do not change when lines are unticked.
const lineKey=r=>[r[0],r[2],r[3]].join('|');
function pickList(table,rows,off,changed){
  const upd=()=>{const n=rows.filter(r=>!off.has(lineKey(r))).length,all=table.querySelector('[data-all]');if(all){all.checked=n===rows.length&&n>0;all.indeterminate=n>0&&n<rows.length}changed(rows.filter(r=>!off.has(lineKey(r))))};
  table.innerHTML=`<thead><tr><th><input type="checkbox" class="cb" data-all aria-label="Tick all lines"></th>${HEAD.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>`+rows.map((r,i)=>`<tr${off.has(lineKey(r))?' class="unp"':''}><td><input type="checkbox" class="cb" data-l="${i}"${off.has(lineKey(r))?'':' checked'} aria-label="Include ${esc(r[0])}"></td>${r.map((c,j)=>`<td class="${j===3?'num':''}">${esc(c)}</td>`).join('')}</tr>`).join('')+'</tbody>';
  const set=(c,i)=>{const k=lineKey(rows[i]);c.checked?off.delete(k):off.add(k);c.closest('tr').classList.toggle('unp',!c.checked)};
  table.onchange=e=>{const t=e.target;if(t.dataset.all!=null)table.querySelectorAll('[data-l]').forEach(c=>{c.checked=t.checked;set(c,+c.dataset.l)});else if(t.dataset.l!=null)set(t,+t.dataset.l);upd()};
  upd();
}
const exLineOff=new Set();
function buildExport(){
  const f=$('exFrom').value,t=$('exTo').value,days=[];
  if(f&&t&&f<=t)for(let d=f;d<=t&&days.length<62;d=addD(d,1))days.push(d);
  const deps=S.depts.filter(d=>exDepts().includes(d.id));
  $('cov').innerHTML=`<tr><th style="text-align:start">Group</th>${days.map(d=>`<th>${DOW[parseD(d).getDay()].slice(0,2)}<br>${d.slice(8)}</th>`).join('')}</tr>`+
    deps.map(dp=>`<tr><th style="text-align:start;white-space:normal">${esc(deptLabel(dp))}</th>${days.map(d=>{const p=S.plans[pid(d,dp.id)];return p?`<td class="y">${(p.lines||[]).length}</td>`:'<td class="muted">·</td>'}).join('')}</tr>`).join('');
  const rows=exportRows();
  pickList($('prev'),rows,exLineOff,sel=>{
    S.exRows=sel;const nr=sel.filter(r=>!mpc(r[1],r[2])).length,cp=sel.filter(r=>schedule(r[4],r[1],r[2],+r[3]).cap).length;
    $('exSum').textContent=rows.length?`${sel.length} of ${rows.length} orders ticked · ${new Set(sel.map(r=>r[1])).size} work centres${nr?` · ${nr} without a run rate (end = start)`:''}${cp?` · ${cp} over ${CAP_OVER} days by routing, set to ${CAP_TO}`:''}`:'No saved orders in this range';
    $('exDl').disabled=$('exCopy').disabled=!sel.length;
  });
}
$('exDepts').addEventListener('change',()=>{exRemember();buildExport()});
const exAll=v=>{document.querySelectorAll('#exDepts input').forEach(c=>c.checked=v);exRemember();buildExport()};
$('exAllD').onclick=()=>exAll(true);
$('exNoD').onclick=()=>exAll(false);
$('exPlant').onchange=e=>{ls.set('exPlant',e.target.value);renderExport()};
const setRange=(a,b)=>{$('exFrom').value=a;$('exTo').value=b;ls.set('exRange',[a,b]);buildExport()};
$('exFrom').onchange=$('exTo').onchange=()=>setRange($('exFrom').value,$('exTo').value);
$('exToday').onclick=()=>{const t=iso(new Date());setRange(t,t)};
$('exWeek').onclick=()=>{const t=iso(new Date());setRange(t,addD(t,6))};
function downloadCsv(rows,name){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csvText(rows)],{type:'text/csv'}));a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000)}
$('exDl').onclick=()=>{const f=$('exFrom').value,t=$('exTo').value,name=`Production Orders - ${iso(new Date())}.csv`;downloadCsv(S.exRows||[],name);$('exMsg').textContent='Downloaded '+name};
$('exCopy').onclick=async()=>{try{await navigator.clipboard.writeText(csvText(S.exRows||[]));$('exMsg').textContent='CSV copied'}catch(e){$('exMsg').textContent='Copy was blocked by the browser'}};

// ================= setup =================
function renderSetup(){
  const c=S.cfg;$('cStart').value=c.shiftStart;$('cHours').value=c.hours;$('cEff').value=c.eff;$('cHol').value=(c.holidays||[]).join(', ');
  $('cOff').innerHTML=DOW.map((d,i)=>`<label><input type="checkbox" value="${i}"${(c.offDays||[]).includes(i)?' checked':''}> ${d}</label>`).join('');
  const fc=fbConfig();$('fbState').innerHTML=store?.kind==='firebase'?`<b>Connected</b> to Firebase project ${esc(store.project)}. Plans are shared.`:`<b class="nr">Not connected.</b> Plans are saved in this browser only.`;
  $('fbCfg').value=ls.get('fbcfg',null)?JSON.stringify(ls.get('fbcfg')):'';
  $('fbClear').disabled=!ls.get('fbcfg',null);$('fbPush').disabled=store?.kind!=='firebase';
  renderDeptTable(S.depts);renderRateWc();renderMachines();
}
function ckdMachineIds(){return S.wcs.filter(w=>/^11543V/i.test(w.id)||/^CKD-A\d+/i.test(w.name||'')).map(w=>w.id).filter((w,i,a)=>a.indexOf(w)===i).sort()}
function renderMachines(){const src=S.machines||defaultMachines();
  $('machT').tBodies[0].innerHTML=ckdMachineIds().map(w=>`<tr data-w="${esc(w)}"><td><b>${esc(w)}</b><div class="small muted">${esc(S.wcName[w]||'')}</div></td><td><input data-k="items" value="${esc((src[w]||[]).join(', '))}" aria-label="Items made on ${esc(w)}" style="width:100%"></td></tr>`).join('');
  $('machState').textContent=S.machines?'Using the saved list.':'Not saved yet: showing the defaults read from the machine names.'}
$('mSave').onclick=async()=>{const map={};[...$('machT').tBodies[0].rows].forEach(tr=>{const v=tr.querySelector('input').value.split(/[,\s]+/).map(x=>x.trim().toUpperCase()).filter(Boolean);if(v.length)map[tr.dataset.w]=[...new Set(v)]});
  if(await put('config','machines',{map,savedAt:Date.now()})){S.machines=map;S.mach=machineMap();renderMachines();toast('CKD machine list saved');renderAll()}};
$('mReset').onclick=()=>{const keep=S.machines;S.machines=null;renderMachines();S.machines=keep;$('machState').textContent='Defaults loaded. Press Save to use them.'};
$('cSave').onclick=async()=>{
  const cfg={shiftStart:$('cStart').value||'07:30',hours:Math.min(24,Math.max(1,+$('cHours').value||16)),eff:Math.min(200,Math.max(10,+$('cEff').value||85)),
    offDays:[...document.querySelectorAll('#cOff input:checked')].map(i=>+i.value),holidays:$('cHol').value.split(/[,\s]+/).filter(x=>/^\d{4}-\d\d-\d\d$/.test(x))};
  if(await put('config','main',cfg)){S.cfg=cfg;toast('Calendar saved');renderAll()}
};
function parseFb(t){t=t.trim();const m=t.match(/\{[\s\S]*\}/);if(!m)return null;let s=m[0];
  try{return JSON.parse(s)}catch(e){}
  try{s=s.replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g,'$1"$2":').replace(/'/g,'"').replace(/,\s*}/g,'}');return JSON.parse(s)}catch(e){return null}}
$('fbSave').onclick=()=>{const c=parseFb($('fbCfg').value);if(!c?.projectId||!c?.apiKey)return toast('That does not look like a Firebase config (needs apiKey and projectId)');ls.set('fbcfg',c);location.reload()};
$('fbClear').onclick=()=>{localStorage.removeItem('ipo.fbcfg');location.reload()};
// Copies this browser's old plans to Firebase. Plans saved under a department that no longer exists go to the group owning each work centre.
// Anything already saved in Firebase is left as it is.
$('fbPush').onclick=async()=>{
  const L=c=>ls.get('db.'+c,{}),out={config:{},overrides:L('overrides'),plans:{},rowsets:{}},have={config:{},overrides:S.ov,plans:S.plans,rowsets:S.rowsets};let lost=0,n=0,skip=0;
  const home=(dept,wc)=>deptOf(dept)?dept:wcDepts(wc)[0]?.id;
  for(const [id,d] of Object.entries(L('config')))if(id==='main'||id==='machines')out.config[id]=d;
  if(S.machines)have.config.machines=1;if(S.cfgSaved)have.config.main=1;
  for(const p of Object.values(L('plans')))for(const l of p.lines||[]){const dep=home(p.dept,l.wc);if(!dep){lost++;continue}const k=pid(p.date,dep);(out.plans[k]=out.plans[k]||{date:p.date,dept:dep,lines:[],savedAt:p.savedAt||Date.now(),savedBy:p.savedBy||''}).lines.push(l)}
  for(const [id,r] of Object.entries(L('rowsets')))for(const x of r.rows||[]){const dep=home(id,x.wc);if(dep)(out.rowsets[dep]=out.rowsets[dep]||{rows:[],savedAt:Date.now()}).rows.push(x)}
  for(const [c,m] of Object.entries(out))for(const [id,d] of Object.entries(m)){if(have[c][id]){skip++;continue}if(!await put(c,id,d))return;n++}
  toast((n?`${n} records copied to Firebase`:'Nothing new to copy')+(skip?`, ${skip} already there and left unchanged`:'')+(lost?`, ${lost} lines skipped: work centre not in any group`:''));
};
let deptDraft=[];
function renderDeptTable(src){deptDraft=src.map(d=>({...d,wcs:[...(d.wcs||[])]}));
  $('deptT').tBodies[0].innerHTML=deptDraft.map((d,i)=>`<tr data-i="${i}"><td><input data-k="plant" value="${esc(plantOf(d))}" aria-label="Plant" style="width:80px"></td><td><input data-k="name" value="${esc(d.name)}" aria-label="Group name" style="width:100%"></td><td><input data-k="wcs" value="${esc(d.wcs.join(', '))}" aria-label="Work centres" style="width:100%"></td><td><button class="del" data-dd="${i}" aria-label="Remove group">✕</button></td></tr>`).join('')}
$('deptT').addEventListener('input',e=>{const d=deptDraft[+e.target.closest('tr').dataset.i];if(e.target.dataset.k==='name')d.name=e.target.value;else if(e.target.dataset.k==='plant')d.plant=e.target.value.trim().toUpperCase();else d.wcs=e.target.value.split(/[,\s]+/).map(s=>s.trim().toUpperCase()).filter(Boolean)});
$('deptT').addEventListener('click',e=>{const b=e.target.closest('[data-dd]');if(!b)return;deptDraft.splice(+b.dataset.dd,1);renderDeptTable(deptDraft)});
$('dAdd').onclick=()=>{deptDraft.push({id:'d'+Date.now().toString(36),plant:S.plant,name:'New group',wcs:[]});renderDeptTable(deptDraft)};
$('dReset').onclick=()=>renderDeptTable(defaultDepts());
$('dSave').onclick=async()=>{
  const keep=deptDraft.filter(d=>d.name.trim()),gone=deptsFromStore?S.depts.filter(d=>!keep.find(k=>k.id===d.id)):[];
  let ok=true;
  for(const [i,d] of keep.entries())ok=ok&&await put('depts',d.id,{plant:plantOf(d),name:d.name.trim(),wcs:d.wcs,order:i});
  for(const d of gone)ok=ok&&await drop('depts',d.id);
  if(ok){toast('Groups saved')}
};
let ovDraft={};
function allWcs(){const s=new Set();S.depts.forEach(d=>(d.wcs||[]).forEach(w=>s.add(w)));return[...s].sort()}
function renderRateWc(){const v=$('rWc').value||curDept()?.wcs?.[0]||allWcs()[0]||'';$('rWc').innerHTML=allWcs().map(w=>`<option value="${esc(w)}">${esc(w)}${S.wcName[w]?' · '+esc(S.wcName[w]):''}</option>`).join('');$('rWc').value=v;ovDraft=structuredClone(S.ov[v]||{});renderRateTable()}
function renderRateTable(){
  const w=$('rWc').value,f=$('rFind').value.trim().toLowerCase();
  const mats=new Set(Object.keys(ovDraft));for(const [m,r] of Object.entries(S.rout))if(r[w]!=null)mats.add(m);Object.keys(S.extra[w]||{}).forEach(m=>mats.add(m));
  const typed=$('rFind').value.trim().toUpperCase();if(/^[0-9A-Z]{2,}-[0-9A-Z]+/.test(typed))mats.add(typed);
  const list=[...mats].filter(m=>!f||m.toLowerCase().includes(f)||(S.desc[m]||'').toLowerCase().includes(f)).sort();
  $('rCount').textContent=`${list.length} materials routed at ${w}${list.length>200?' · showing the first 200, use Find to narrow':''}`;
  $('rateT').tBodies[0].innerHTML=list.slice(0,200).map(m=>{const s=S.rout[m]?.[w];const e=mpc(w,m);
    return`<tr data-m="${esc(m)}"><td><b>${esc(m)}</b></td><td class="small">${esc(S.desc[m]||'')}</td><td class="num">${s!=null?s:'–'}</td><td class="num"><input data-k="ov" type="number" min="0" step="any" value="${esc(ovDraft[m]??'')}" placeholder="${e?+e.toFixed(3):'none'}" aria-label="Override minutes per piece" style="width:110px"></td><td class="num" data-c="ph">${e?(60/e).toFixed(1):'<span class="nr">none</span>'}</td></tr>`}).join('')||'<tr><td colspan="5" class="muted">No materials.</td></tr>';
}
$('rWc').onchange=()=>{ovDraft=structuredClone(S.ov[$('rWc').value]||{});renderRateTable()};$('rFind').oninput=renderRateTable;
$('rateT').addEventListener('input',e=>{const tr=e.target.closest('tr'),m=tr.dataset.m,v=+e.target.value;if(v>0)ovDraft[m]=v;else delete ovDraft[m];
  const w=$('rWc').value,eff=v>0?v:mpcNoOv(w,m);tr.querySelector('[data-c=ph]').textContent=eff?(60/eff).toFixed(1):'none'});
$('rSave').onclick=async()=>{const w=$('rWc').value;if(!w)return;if(await put('overrides',w,{items:ovDraft})){S.ov[w]=structuredClone(ovDraft);toast('Overrides saved for '+w);renderAll()}};
function parseCsv(t){const out=[];let row=[],f='',q=false;for(let i=0;i<t.length;i++){const c=t[i];if(q){if(c==='"'){if(t[i+1]==='"'){f+='"';i++}else q=false}else f+=c}else if(c==='"')q=true;else if(c===','){row.push(f);f=''}else if(c==='\n'){row.push(f.replace(/\r$/,''));out.push(row);row=[];f=''}else f+=c}if(f||row.length){row.push(f);out.push(row)}return out.filter(r=>r.some(x=>x.trim()))}
$('ordFile').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;const rows=parseCsv(await file.text()),h=(rows.shift()||[]).map(x=>x.trim().toLowerCase());
  const ix=n=>h.indexOf(n.toLowerCase()),I={wc:ix('Work Center'),m:ix('Material'),q:ix('Planned Quantity'),sd:ix('Planned Start'),p:ix('Priority'),f:ix('Material Family'),v:ix('Version'),t:ix('Type')};
  if([I.wc,I.m,I.q,I.sd].some(x=>x<0)){$('ordMsg').textContent='The file needs Work Center, Material, Planned Quantity and Planned Start columns.';return}
  const plans={},unknown=new Set();
  rows.forEach(r=>{const wc=(r[I.wc]||'').trim().toUpperCase(),m=(r[I.m]||'').trim(),q=+r[I.q],sd=(r[I.sd]||'').trim();if(!wc||!m||!(q>0)||!/^\d{4}-\d\d-\d\d$/.test(sd))return;
    const dep=wcDepts(wc)[0];if(!dep){unknown.add(wc);return}
    const k=pid(sd,dep.id);(plans[k]=plans[k]||{date:sd,dept:dep.id,lines:[]}).lines.push({wc,mat:m,qty:q,pri:(I.p>=0&&r[I.p])||'Critical',fam:(I.f>=0&&r[I.f])||'N/A',ver:(I.v>=0&&r[I.v])||'VL01',type:(I.t>=0&&r[I.t])||''})});
  let n=0;const who=$('who').value.trim().slice(0,60)||'CSV import';
  for(const [k,p] of Object.entries(plans)){if(!await put('plans',k,{...p,savedAt:Date.now(),savedBy:who}))break;n++}
  $('ordMsg').textContent=`Saved ${n} group-day plans.`+(unknown.size?` Work centres not in any group (skipped): ${[...unknown].join(', ')}.`:'');
  e.target.value='';
};

// ================= store helpers =================
async function put(c,id,data){try{await store.set(c,id,data);return true}catch(e){toast('Not saved: '+(e?.message||e));return false}}
async function drop(c,id){try{await store.del(c,id);return true}catch(e){toast('Not deleted: '+(e?.message||e));return false}}
function renderAll(){renderDeptSelect();if(!S.dirty)loadPlan();else renderPlan();if(!$('vExport').hidden)renderExport();if(!$('vSetup').hidden)renderSetup()}

// ================= tabs & init =================
function show(v){document.querySelectorAll('nav button').forEach(x=>x.setAttribute('aria-selected',x.dataset.v===v));
  ['plan','export','setup'].forEach(k=>$('v'+k[0].toUpperCase()+k.slice(1)).hidden=k!==v);
  if(v==='export')renderExport();if(v==='setup')renderSetup();history.replaceState(null,'','#'+v)}
document.querySelectorAll('nav button').forEach(b=>b.onclick=()=>show(b.dataset.v));
document.querySelectorAll('[data-goto]').forEach(b=>b.onclick=()=>show(b.dataset.goto));
$('who').value=ls.get('who','');$('who').oninput=e=>ls.set('who',e.target.value);
$('date').value=S.date;$('ndays').value=String(S.ndays);
{const r=ls.get('exRange',null);$('exFrom').value=r?.[0]||S.date;$('exTo').value=r?.[1]||S.date}
addEventListener('beforeunload',e=>{if(S.dirty){e.preventDefault();e.returnValue=''}});

(async()=>{
  try{
    const [w,r,x,m]=await Promise.all(['workcentres','routings','extra_rates','materials'].map(f=>fetch(`data/${f}.json?v=${DATA_V}`).then(r=>{if(!r.ok)throw new Error(f+'.json '+r.status);return r.json()})));
    S.wcs=w;w.forEach(c=>S.wcName[c.id]=c.name);S.mach=machineMap();S.rout=r;S.extra=x;S.desc=m.desc||{};S.type=m.type||{};
  }catch(e){$('conn').textContent='Master data failed to load: '+e.message;return}
  S.depts=defaultDepts();
  const fc=fbConfig();
  if(fc){try{store=await firebaseStore(fc)}catch(e){toast('Firebase failed: '+e.message+'. Using this browser only.');store=null}}
  if(!store)store=localStore();
  $('conn').textContent=store.kind==='firebase'?'● Shared (Firebase)':'● This browser only';
  $('conn').className=store.kind==='firebase'?'':'local';
  $('localBanner').hidden=store.kind==='firebase';
  const err=e=>{toast('Firebase: '+(e.message||e)+'. Check Firestore rules.');$('conn').textContent='Firebase error'};
  store.watch('config',m=>{S.cfgSaved=!!m.main;if(m.main)S.cfg={...S.cfg,...m.main};S.machines=m.machines?.map||null;S.mach=machineMap();if(!$('vSetup').hidden)renderMachines();renderAll()},err);
  store.watch('depts',m=>{const l=Object.entries(m).map(([id,d])=>({id,...d})).sort((a,b)=>(a.order??0)-(b.order??0));deptsFromStore=l.length>0;S.depts=l.length?l:defaultDepts();renderAll()},err);
  store.watch('overrides',m=>{const o={};for(const [w,d] of Object.entries(m))o[w]=d.items||{};S.ov=o;S.dirty?softRefresh():renderAll()},err);
  store.watch('plans',m=>{S.plans=m;S.dirty?renderStatus():renderAll();if(!$('vExport').hidden)buildExport()},err);
  store.watch('rowsets',m=>{S.rowsets=m;if(!S.dirty)renderAll()},err);
  const v=location.hash.slice(1);if(['export','setup'].includes(v))show(v);
})();
}
