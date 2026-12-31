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
const DATA_V=13; // raise this when a file in data/ changes, so browsers do not use a cached copy
const COLLS=['config','depts','overrides','plans'];
function localStore(){
  const subs={};
  const read=c=>ls.get('db.'+c,{});
  addEventListener('storage',e=>{const c=COLLS.find(c=>e.key==='ipo.db.'+c);if(c&&subs[c])subs[c](read(c))});
  return{kind:'local',
    watch(c,cb){subs[c]=cb;cb(read(c))},
    async set(c,id,data){const m=read(c);m[id]=data;ls.set('db.'+c,m);subs[c]?.(m)},
    async del(c,id){const m=read(c);delete m[id];ls.set('db.'+c,m);subs[c]?.(m)},
    async tx(keys,fn){const at=k=>{const i=k.indexOf('/');return[k.slice(0,i),k.slice(i+1)]},cur={};keys.forEach(k=>{const[c,id]=at(k);cur[k]=read(c)[id]||null});const out=fn(cur);
      for(const k in out){const[c,id]=at(k),m=read(c);m[id]=out[k];ls.set('db.'+c,m)}for(const c of new Set(Object.keys(out).map(k=>at(k)[0])))subs[c]?.(read(c));return out}};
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
    del:(c,id)=>fs.collection(pre+c).doc(id).delete(),
    // all documents are read and written as one step; if anyone else changes one of them meanwhile, Firestore runs it again on the new data
    tx:(keys,fn)=>fs.runTransaction(async t=>{const ref=k=>{const i=k.indexOf('/');return fs.collection(pre+k.slice(0,i)).doc(k.slice(i+1))},snap=await Promise.all(keys.map(k=>t.get(ref(k)))),cur={};
      keys.forEach((k,i)=>{cur[k]=snap[i].exists?snap[i].data():null});const out=fn(cur);for(const k in out)t.set(ref(k),out[k]);return out})};
}
function fbConfig(){const c=ls.get('fbcfg',null)||window.FIREBASE_CONFIG;return c&&c.projectId&&c.apiKey?c:null}

// ================= state =================
const S={cfg:{shiftStart:'07:30',hours:16,offDays:[0],holidays:[],eff:85},depts:[],ov:{},plans:{},
  rout:{},extra:{},mach:{},machines:null,bom:null,desc:{},type:{},wcs:[],wcName:{},
  plant:ls.get('plant',''),dept:ls.get('dept',''),date:iso(new Date()),ndays:ls.get('ndays',7),scope:ls.get('scope','plant'),rows:[],edit:null,open:new Set(),seq:{},loaded:false,dirty:false,sug:[]};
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
// Every line belongs to a saved entry (sid) and carries its order sequence number (n), so numbers stay put when entries are added or removed.
// Lines saved before entries existed have neither: they are grouped by the time their plan was saved and numbered in order.
const normLine=(l,p)=>({...l,sid:l.sid||'L'+(p.savedAt||0),at:l.at||p.savedAt||0,by:l.by??p.savedBy??''});
function numbered(ds,swap={}){ // all lines of one date with their numbers; swap = {planId: doc} to use instead of the loaded copy
  const all=[],used={},src={...S.plans,...swap};
  Object.keys(src).sort().forEach(id=>{const p=src[id];if(p&&p.date===ds)(p.lines||[]).forEach(l=>{if(validL(l))all.push({id,dept:p.dept,l:normLine(l,p),n:0})})});
  all.forEach(x=>{const u=used[x.l.wc]=used[x.l.wc]||new Set();if(x.l.n>0&&!u.has(x.l.n)){x.n=x.l.n;u.add(x.n)}});
  all.forEach(x=>{if(x.n)return;const u=used[x.l.wc];let n=1;while(u.has(n))n++;x.n=n;u.add(n)});
  return all;
}
const orderNo=(wc,ds,n)=>`${wc}-${yymmdd(ds)}-${String(n).padStart(3,'0')}`;
function orderRows(ds,items){
  return [...items].sort((a,b)=>a.l.wc<b.l.wc?-1:a.l.wc>b.l.wc?1:a.n-b.n).map(({l,n})=>{const s=schedule(ds,l.wc,l.mat,+l.qty);
    return[orderNo(l.wc,ds,n),l.wc,l.mat,String(+l.qty),ds,S.cfg.shiftStart,s.end,s.endT,l.pri||'Critical',l.fam||'N/A',l.ver||'VL01',l.type||'']});
}
// new numbers for the lines being entered: keep the old number when the line had one on the same work centre, else the next free one
// Control Tower (matpln) numbers its orders the same way from 001, so this app starts at 100 to keep the two files apart.
const FIRST_NO=100;
// `last` = highest number ever given per work centre on that date (all groups, deleted orders included), so a number is never used twice
function assignNumbers(others,lines,last={}){
  const used={},max={...last};const take=(w,n)=>{(used[w]=used[w]||new Set()).add(n);max[w]=Math.max(max[w]||0,n)};
  others.forEach(x=>take(x.l.wc,x.n));
  const out=lines.map(l=>{if(l.n>0&&l.nwc===l.wc&&!used[l.wc]?.has(l.n)){take(l.wc,l.n);return l.n}return 0});
  return out.map((n,i)=>{if(n)return n;const w=lines[i].wc;n=Math.max(max[w]||0,FIRST_NO-1)+1;take(w,n);return n});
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
function loadPlan(){ // a fresh, empty matrix. Saved entries are listed below it.
  S.edit=null;S.rows=[];for(let i=0;i<8;i++)S.rows.push(newRow());
  S.dirty=false;closeSug();renderPlan();
}
function setDirty(){S.dirty=true;renderStatus()}
function renderStatus(){
  const e=$('status'),n=sessions('group').length;
  e.className=S.dirty?'dirty':'';
  e.textContent=(S.edit?`Editing the entry saved ${fmtAt(S.edit.at)}${S.edit.by?' by '+S.edit.by:''}`+(S.dirty?' · unsaved changes':''):S.dirty?'Unsaved entry':n?`New entry · ${n} already saved in this group`:'New entry · nothing saved in this group for these dates yet');
  $('revert').disabled=!S.dirty&&!S.edit;$('save').textContent=S.edit?'Save changes':'Save plan';
}
// lines for one date, in row order
const linesFor=d=>S.rows.map((r,i)=>({r,i})).filter(({r})=>r.mat&&r.wc&&qn(r.q[d])).map(({r,i})=>({i,wc:r.wc,mat:r.mat,qty:qn(r.q[d]),pri:r.pri,fam:r.fam||'N/A',ver:r.ver||'VL01',type:r.type||'',n:r.ns?.[d]?.n||0,nwc:r.ns?.[d]?.wc||''}));
const othersOn=(d,sid,swap,dep=curDept())=>numbered(d,swap).filter(x=>!(sid&&x.dept===dep?.id&&x.l.sid===sid));
function cellInfo(){ // {date:{rowIndex:{no,end,nr}}}
  const out={};days().forEach(d=>{out[d]={};const ls=linesFor(d);if(!ls.length)return;const ns=assignNumbers(othersOn(d,S.edit?.sid),ls,S.seq[d]);
    ls.forEach((l,k)=>{const s=schedule(d,l.wc,l.mat,l.qty);out[d][l.i]={no:orderNo(l.wc,d,ns[k]),end:`${s.end} ${s.endT}`,nr:!s.m,cap:!!s.cap}})});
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
  renderMatList();renderStatus();renderKpis(info);renderSessions();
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
function setItem(i,mat){const r=S.rows[i];mat=mat.trim().toUpperCase();if(r.mat===mat)return false;r.mat=mat;r.wcSet=false;delete r.ns;autoWc(r);const j=S.rows.findIndex((x,k)=>k!==i&&x.mat===mat&&mat);if(j>=0)toast(`${mat} is already in row ${j+1}. Both rows will become separate orders.`);return true}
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
// Writes one entry. Only this entry's lines on `dates` change. The group's plan and the day's number counter (config/seq_<date>, shared by all groups)
// are read and written in one step, so two people saving at the same moment cannot get the same order number or lose each other's entries.
const PLAN_V=2; // the Firestore rules refuse plans without it, which stops pages opened before entries existed from overwriting plans
async function writeEntry(dep,ent,dates,linesOn,replaceAll=false){
  if(!S.loaded){toast('Still loading the saved plans. Try again in a moment.');return false}
  const pk=d=>'plans/'+pid(d,dep.id),sk=d=>'config/seq_'+d;
  let out;try{out=await store.tx(dates.flatMap(d=>[pk(d),sk(d)]),cur=>{const w={};dates.forEach(d=>{
    const id=pid(d,dep.id),swap={[id]:cur[pk(d)]},last=cur[sk(d)]?.last||{},all=numbered(d,swap);
    const others=all.filter(x=>!(x.id===id&&(replaceAll||x.l.sid===ent.sid))),mine=linesOn(d),ns=assignNumbers(others,mine,last);
    const add=mine.map((l,k)=>({wc:l.wc,mat:l.mat,qty:l.qty,pri:l.pri||'Critical',fam:l.fam||'N/A',ver:l.ver||'VL01',type:l.type||'',sid:ent.sid,at:ent.at,by:ent.by,n:ns[k]}));
    const max={...last},up=(wc,n)=>{max[wc]=Math.max(max[wc]||0,n)};all.forEach(x=>up(x.l.wc,x.n));add.forEach(l=>up(l.wc,l.n));
    w[pk(d)]={v:PLAN_V,date:d,dept:dep.id,lines:[...others.filter(x=>x.id===id).map(x=>({...x.l,n:x.n})),...add],savedAt:Date.now(),savedBy:ent.by};
    w[sk(d)]={date:d,last:max}});return w})}catch(e){toast('Not saved: '+(e?.message||e));return false}
  dates.forEach(d=>{S.plans[pid(d,dep.id)]=out[pk(d)];S.seq[d]=out[sk(d)].last});
  return true;
}
const mySids=()=>new Set(ls.get('mine',[]));
// Every save needs a name. A pop-up asks for it only when this browser has none saved. Returns '' if cancelled.
function needName(){
  const have=$('who').value.trim().slice(0,60)||String(ls.get('who','')||'').trim();
  if(have){$('who').value=have;return Promise.resolve(have)}
  return new Promise(done=>{const d=$('nameDlg'),i=$('nameIn');let name='';i.value='';$('nameErr').textContent='';
    $('nameForm').onsubmit=e=>{e.preventDefault();const v=i.value.trim().slice(0,60);if(!v){$('nameErr').textContent='Type your name to save.';i.focus();return}name=v;$('who').value=v;ls.set('who',v);d.close()};
    $('nameX').onclick=()=>d.close();d.onclose=()=>{if(!name)toast('Not saved: a name is needed');done(name)};d.showModal();i.focus()});
}
let saving=false;
async function savePlan(){ // returns the saved entry's id
  const dep=curDept();if(!dep){toast('Add a group in Setup first');return false}
  if(saving)return false;
  document.activeElement?.dispatchEvent?.(new Event('change',{bubbles:true}));
  const ds=days(),hasQ=r=>ds.some(d=>qn(r.q[d]));
  const noItem=S.rows.findIndex(r=>!r.mat&&hasQ(r));if(noItem>=0){toast(`Row ${noItem+1} has a quantity but no item code`);return false}
  const bad=S.rows.filter(r=>r.mat&&!r.wc&&hasQ(r));
  if(bad.length){toast(`Pick a work centre for ${bad.map(r=>r.mat).slice(0,3).join(', ')}${bad.length>3?'…':''} first`);return false}
  if(!S.rows.some(r=>r.mat&&hasQ(r))){toast(S.edit?'No quantities left. Use Delete on the entry below to remove it.':'Enter an item and a quantity first');return false}
  const who=await needName();if(!who)return false;
  const now=Date.now(),old=S.edit;
  const ent=old?{sid:old.sid,at:old.at,by:old.by||who}:{sid:'s'+now.toString(36)+Math.random().toString(36).slice(2,6),at:now,by:who};
  const lines=Object.fromEntries(ds.map(d=>[d,linesFor(d)])),had=new Set(old?sessionLines(old.sid).map(x=>x.d):[]);
  saving=true;$('save').disabled=$('saveDl').disabled=true;$('save').textContent='Saving…';
  const ok=await writeEntry(dep,ent,ds.filter(d=>lines[d].length||had.has(d)),d=>lines[d]);
  saving=false;$('save').disabled=$('saveDl').disabled=false;renderStatus();
  if(!ok)return false;
  if(!old)ls.set('mine',[...mySids(),ent.sid].slice(-500));
  S.open.add(dep.id+'|'+ent.sid);loadPlan();toast(old?'Changes saved':`Saved to ${deptLabel(dep)}. It is listed below.`);
  return{sid:ent.sid,dep};
}
$('save').onclick=savePlan;
function pickEntry(sid,dep){
  const by={};sessionLines(sid,dep).forEach(x=>(by[x.d]=by[x.d]||[]).push(x));
  const rows=Object.keys(by).sort().flatMap(d=>orderRows(d,by[d]));if(!rows.length)return;
  let sel=rows;
  $('pickTitle').textContent=`${deptLabel(dep)}: lines for the CSV`;
  pickList($('pickT'),rows,new Set(),s=>{sel=s;$('pickSum').textContent=`${s.length} of ${rows.length} orders ticked`;$('pickDl').disabled=!s.length});
  $('pickDl').onclick=()=>{downloadCsv(sel,`Production Orders - ${iso(new Date())}.csv`);$('pickDlg').close()};
  $('pickDlg').showModal();
}
$('saveDl').onclick=async()=>{const r=await savePlan();if(r)pickEntry(r.sid,r.dep)};
$('pickX').onclick=()=>$('pickDlg').close();

// ================= saved entries, one dropdown each =================
const fmtAt=t=>t?new Date(t).toLocaleString([], {day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'earlier';
const fmtD=d=>parseD(d).toLocaleDateString([], {day:'numeric',month:'short'});
function sessionLines(sid,dep=curDept()){ // every line of one entry, on all its dates
  const ds=[...new Set(Object.values(S.plans).filter(p=>p.dept===dep?.id&&(p.lines||[]).some(l=>normLine(l,p).sid===sid)).map(p=>p.date))].sort();
  return ds.flatMap(d=>numbered(d).filter(x=>x.dept===dep.id&&x.l.sid===sid).map(x=>({...x,d})));
}
function sessions(scope=S.scope){ // entries with orders on the dates shown, or saved today; newest first. scope: group | plant | all
  const dep=curDept(),seen=new Map(),ds=new Set(days()),today=iso(new Date());if(!dep)return[];
  Object.values(S.plans).forEach(p=>{const d=deptOf(p.dept);if(!d||(scope==='group'?d.id!==dep.id:scope==='plant'&&plantOf(d)!==plantOf(dep)))return;
    (p.lines||[]).forEach(l=>{if(!validL(l))return;const x=normLine(l,p),k=d.id+'|'+x.sid;if(seen.has(k)||!(ds.has(p.date)||(x.at&&iso(new Date(x.at))===today)))return;seen.set(k,{key:k,dep:d,sid:x.sid,at:x.at,by:x.by})})});
  return[...seen.values()].sort((a,b)=>b.at-a.at);
}
let delArm='',delT=0; // the entry whose Delete was pressed once; survives a refresh of the list
function renderSessions(){
  const list=sessions(),mine=mySids();$('sessScope').value=S.scope;
  $('sessList').innerHTML=list.map(s=>{
    const ls=sessionLines(s.sid,s.dep),ds=[...new Set(ls.map(x=>x.d))].sort(),m=new Map();
    ls.forEach(x=>{const k=x.l.mat+'|'+x.l.wc;if(!m.has(k))m.set(k,{mat:x.l.mat,wc:x.l.wc,pri:x.l.pri,q:{},no:[]});m.get(k).no.push(orderNo(x.l.wc,x.d,x.n));const q=m.get(k).q;q[x.d]=(q[x.d]||0)+(+x.l.qty)});
    const tot=ls.reduce((a,x)=>a+(+x.l.qty),0),range=ds.length>1?`${fmtD(ds[0])} to ${fmtD(ds.at(-1))}`:fmtD(ds[0]);
    return`<details class="sess" data-key="${esc(s.key)}"${S.open.has(s.key)?' open':''}><summary><b>${esc(S.scope==='all'?deptLabel(s.dep):s.dep.name)}</b> · ${esc(fmtAt(s.at))} · ${s.by?esc(s.by):'no name'}${mine.has(s.sid)?' (this computer)':''} · for ${esc(range)} · ${ls.length} order${ls.length===1?'':'s'} · ${tot.toLocaleString()} pcs${S.edit?.sid===s.sid&&s.dep===curDept()?' · <b>being edited above</b>':''}</summary>
      <div class="scroll"><table><thead><tr><th>Item</th><th>Description</th><th>Work centre</th><th>Priority</th><th>Order no</th>${ds.map(d=>`<th class="num">${DOW[parseD(d).getDay()]} ${d.slice(5).replace('-','/')}</th>`).join('')}<th class="num">Total</th></tr></thead><tbody>${[...m.values()].map(r=>`<tr><td><b>${esc(r.mat)}</b></td><td class="small">${esc(S.desc[r.mat]||'')}</td><td class="small">${esc(r.wc)}${S.wcName[r.wc]?' · '+esc(S.wcName[r.wc]):''}</td><td class="small">${esc(r.pri||'')}</td><td class="small" style="white-space:nowrap">${r.no.map(esc).join('<br>')}</td>${ds.map(d=>`<td class="num">${r.q[d]?r.q[d].toLocaleString():''}</td>`).join('')}<td class="num"><b>${Object.values(r.q).reduce((a,b)=>a+b,0).toLocaleString()}</b></td></tr>`).join('')}</tbody></table></div>
      <div class="acts"><button data-act="edit">Edit</button><button data-act="csv">Download CSV</button><button data-act="del">${delArm===s.key?'Press again to delete':'Delete'}</button></div></details>`}).join('')||'<p class="small muted" style="margin:0">Nothing saved here for these dates yet.</p>';
}
$('sessScope').onchange=e=>{S.scope=e.target.value;ls.set('scope',S.scope);renderSessions()};
$('sessList').addEventListener('toggle',e=>{const s=e.target.dataset?.key;if(s)e.target.open?S.open.add(s):S.open.delete(s)},true);
const setDept=()=>{ls.set('dept',S.dept);renderDeptSelect();ls.set('plant',S.plant)};
function editEntry(sid,dep){
  const ls=sessionLines(sid,dep);if(!ls.length||!guard())return;
  if(dep.id!==S.dept){S.dept=dep.id;setDept()}
  const ds=ls.map(x=>x.d).sort(),span=Math.round((parseD(ds.at(-1))-parseD(ds[0]))/864e5)+1;
  if(!(ds[0]>=S.date&&ds.at(-1)<=days().at(-1))){S.date=ds[0];$('date').value=S.date;if(span>S.ndays){S.ndays=span<=7?7:span<=14?14:31;$('ndays').value=String(S.ndays)}}
  const rows=[];ls.forEach(x=>{const l=x.l;let r=rows.find(r=>r.mat===l.mat&&r.wc===l.wc&&r.q[x.d]==null);
    if(!r){r={...newRow(l.mat),wc:l.wc,wcSet:true,pri:l.pri||'Critical',fam:l.fam||'N/A',ver:l.ver||'VL01',type:l.type||'',ns:{}};rows.push(r)}
    r.q[x.d]=+l.qty;r.ns[x.d]={n:x.n,wc:l.wc}});
  S.edit={sid,at:ls[0].l.at,by:ls[0].l.by};S.rows=[...rows,newRow(),newRow()];S.dirty=false;closeSug();renderPlan();
  $('mxWrap').closest('.panel').scrollIntoView({behavior:'smooth',block:'start'});
}
$('sessList').addEventListener('click',async e=>{
  const b=e.target.closest('[data-act]');if(!b)return;const key=b.closest('[data-key]').dataset.key,cut=key.indexOf('|'),dep=deptOf(key.slice(0,cut)),sid=key.slice(cut+1),act=b.dataset.act;if(!dep)return;
  if(act==='csv')return pickEntry(sid,dep);
  if(act==='edit')return editEntry(sid,dep);
  if(delArm!==key){delArm=key;clearTimeout(delT);delT=setTimeout(()=>{delArm='';renderSessions()},5000);b.textContent='Press again to delete';return}
  delArm='';clearTimeout(delT);b.textContent='Deleting…';
  b.disabled=true;const dates=[...new Set(sessionLines(sid,dep).map(x=>x.d))];
  if(await writeEntry(dep,{sid,at:0,by:''},dates,()=>[])){S.open.delete(key);if(S.edit?.sid===sid&&dep===curDept())loadPlan();else{renderSessions();renderStatus()}toast('Entry deleted')}else renderSessions();
});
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
  ds.forEach(d=>Object.values(S.plans).filter(p=>p.date===d&&p.dept!==dep.id&&p.lines?.length).forEach(p=>{nsrc++;
    const walk=(item,qty,root,depth)=>{if(depth>12)return;for(const [c,q] of bom[item]||[]){const r=qty*q;
      if(routedHere(c)){need[c]=need[c]||{};need[c][d]=(need[c][d]||0)+r;(from[c]=from[c]||new Set()).add(root)}
      if(bom[c])walk(c,r,root,depth+1)}};
    (p.lines||[]).forEach(l=>walk(l.mat,+l.qty,l.mat,0))}));
  // the matrix starts empty, so take off what this group has already saved for these dates (except the entry being edited)
  ds.forEach(d=>numbered(d).filter(x=>x.dept===dep.id&&x.l.sid!==S.edit?.sid).forEach(x=>{const q=need[x.l.mat];if(q?.[d])q[d]=Math.max(0,Math.ceil(q[d]-1e-9)-(+x.l.qty))}));
  for(const [m,q] of Object.entries(need)){for(const d in q)if(!q[d])delete q[d];if(!Object.keys(q).length)delete need[m]}
  S.sug=Object.entries(need).map(([m,q])=>({mat:m,wc:routedWcs(m,dep)[0]||'',q:Object.fromEntries(Object.entries(q).map(([d,v])=>[d,Math.ceil(v-1e-9)])),from:[...from[m]]}))
    .sort((a,b)=>a.wc<b.wc?-1:a.wc>b.wc?1:a.mat<b.mat?-1:1);
  $('sugSum').textContent=nsrc?`${S.sug.length} components from ${nsrc} saved group-day plans`:'No other group has saved plans for these dates yet';
  $('sugT').innerHTML=`<thead><tr><th><input type="checkbox" class="cb" id="sugAll" checked aria-label="Select all"></th><th>Item</th><th>Work centre</th><th>Description</th>${ds.map(d=>`<th class="num">${d.slice(5).replace('-','/')}</th>`).join('')}<th>Used in</th></tr></thead><tbody>`+
    (S.sug.map((s,i)=>`<tr><td><input type="checkbox" class="cb" data-s="${i}" checked aria-label="Select ${esc(s.mat)}"></td><td><b>${esc(s.mat)}</b></td><td>${esc(s.wc)}</td><td class="small">${esc(S.desc[s.mat]||'')}</td>${ds.map(d=>`<td class="num">${s.q[d]?s.q[d].toLocaleString():''}</td>`).join('')}<td class="small muted">${esc(s.from.slice(0,3).join(', '))}${s.from.length>3?' +'+(s.from.length-3):''}</td></tr>`).join('')||`<tr><td colspan="${5+ds.length}" class="muted">Nothing more to add: those plans need no parts from this group's work centres, or they are already saved.</td></tr>`)+'</tbody>';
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
  const ds=[...new Set(Object.values(S.plans).map(p=>p.date))].filter(d=>d>=f&&d<=t).sort();
  return ds.flatMap(d=>orderRows(d,numbered(d).filter(x=>deps.has(x.dept))));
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
    deps.map(dp=>`<tr><th style="text-align:start;white-space:normal">${esc(deptLabel(dp))}</th>${days.map(d=>{const p=S.plans[pid(d,dp.id)];return p?.lines?.length?`<td class="y">${p.lines.length}</td>`:'<td class="muted">·</td>'}).join('')}</tr>`).join('');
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
// Each becomes its own entry with new order numbers. Anything already in Firebase is left as it is.
$('fbPush').onclick=async()=>{
  const L=c=>ls.get('db.'+c,{}),out={config:{},overrides:L('overrides')},have={config:{},overrides:S.ov},ents=new Map();let lost=0,n=0,skip=0;
  for(const [id,d] of Object.entries(L('config')))if(id==='main'||id==='machines')out.config[id]=d;
  if(S.machines)have.config.machines=1;if(S.cfgSaved)have.config.main=1;
  for(const [c,m] of Object.entries(out))for(const [id,d] of Object.entries(m)){if(have[c][id]){skip++;continue}if(!await put(c,id,d))return;n++}
  for(const p of Object.values(L('plans')))for(const l0 of p.lines||[]){const l=normLine(l0,p),dep=deptOf(p.dept)||wcDepts(l.wc)[0];if(!dep){lost++;continue}
    const k=dep.id+'|'+l.sid;if(!ents.has(k))ents.set(k,{dep,ent:{sid:l.sid,at:l.at,by:l.by},on:{}});const o=ents.get(k).on;(o[p.date]=o[p.date]||[]).push({...l,n:0})}
  for(const {dep,ent,on} of ents.values()){if(sessionLines(ent.sid,dep).length){skip++;continue}if(!await writeEntry(dep,ent,Object.keys(on),d=>on[d]))return;n++}
  toast((n?`${n} saved items copied to Firebase`:'Nothing new to copy')+(skip?`, ${skip} already there`:'')+(lost?`, ${lost} lines skipped: work centre not in any group`:''));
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
  const ix=n=>h.indexOf(n.toLowerCase()),I={wc:ix('Work Center'),m:ix('Material'),q:ix('Planned Quantity'),sd:ix('Planned Start'),p:ix('Priority'),f:ix('Material Family'),v:ix('Version'),t:ix('Type'),no:ix('Production Order No')};
  if([I.wc,I.m,I.q,I.sd].some(x=>x<0)){$('ordMsg').textContent='The file needs Work Center, Material, Planned Quantity and Planned Start columns.';return}
  const plans={},unknown=new Set();
  rows.forEach(r=>{const wc=(r[I.wc]||'').trim().toUpperCase(),m=(r[I.m]||'').trim(),q=+r[I.q],sd=(r[I.sd]||'').trim();if(!wc||!m||!(q>0)||!/^\d{4}-\d\d-\d\d$/.test(sd))return;
    const dep=wcDepts(wc)[0];if(!dep){unknown.add(wc);return}
    const k=pid(sd,dep.id);(plans[k]=plans[k]||{date:sd,dept:dep.id,lines:[]}).lines.push({wc,nwc:wc,n:+((I.no>=0&&(r[I.no]||'').startsWith(`${wc}-${yymmdd(sd)}-`)&&r[I.no].match(/-(\d+)\s*$/)?.[1])||0),mat:m,qty:q,pri:(I.p>=0&&r[I.p])||'Critical',fam:(I.f>=0&&r[I.f])||'N/A',ver:(I.v>=0&&r[I.v])||'VL01',type:(I.t>=0&&r[I.t])||''})});
  const who=await needName();if(!who){$('ordMsg').textContent='Not imported: a name is needed.';e.target.value='';return}
  let n=0;const at=Date.now();
  const ent={sid:'s'+at.toString(36)+'imp',at,by:who};
  for(const p of Object.values(plans)){if(!await writeEntry(deptOf(p.dept),ent,[p.date],()=>p.lines,true))break;n++}
  $('ordMsg').textContent=`Saved ${n} group-day plans.`+(unknown.size?` Work centres not in any group (skipped): ${[...unknown].join(', ')}.`:'');
  e.target.value='';
};

// ================= store helpers =================
async function put(c,id,data){try{await store.set(c,id,data);return true}catch(e){toast('Not saved: '+(e?.message||e));return false}}
async function drop(c,id){try{await store.del(c,id);return true}catch(e){toast('Not deleted: '+(e?.message||e));return false}}
function renderAll(){renderDeptSelect();if(!S.dirty&&!S.edit)loadPlan();else renderPlan();if(!$('vExport').hidden)renderExport();if(!$('vSetup').hidden)renderSetup()}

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
  store.watch('config',m=>{S.seq={};for(const k in m)if(k.startsWith('seq_'))S.seq[k.slice(4)]=m[k].last||{};S.cfgSaved=!!m.main;if(m.main)S.cfg={...S.cfg,...m.main};S.machines=m.machines?.map||null;S.mach=machineMap();if(!$('vSetup').hidden)renderMachines();renderAll()},err);
  store.watch('depts',m=>{const l=Object.entries(m).map(([id,d])=>({id,...d})).sort((a,b)=>(a.order??0)-(b.order??0));deptsFromStore=l.length>0;S.depts=l.length?l:defaultDepts();renderAll()},err);
  store.watch('overrides',m=>{const o={};for(const [w,d] of Object.entries(m))o[w]=d.items||{};S.ov=o;S.dirty?softRefresh():renderAll()},err);
  store.watch('plans',m=>{S.plans=m;S.loaded=true;renderSessions();renderStatus();if(!$('vExport').hidden)buildExport()},err);
  const v=location.hash.slice(1);if(['export','setup'].includes(v))show(v);
})();
}
