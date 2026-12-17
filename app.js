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
const COLLS=['config','depts','overrides','plans'];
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
  rout:{},extra:{},bom:null,desc:{},type:{},wcs:[],wcName:{},
  dept:ls.get('dept',''),date:iso(new Date()),lines:[],dirty:false,sug:[]};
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
function schedule(ds,wc,mat,qty){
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
function defaultDepts(){
  const g={};
  S.wcs.forEach(w=>{const k=(w.plant||'X')+'|'+(w.hod||'');(g[k]=g[k]||[]).push(w.id)});
  return Object.entries(g).sort().map(([k,ids],i)=>{const [p,h]=k.split('|');
    return{id:('d_'+p+'_'+h).replace(/[^A-Za-z0-9_-]/g,'').toLowerCase(),name:`${p} ${PLANT[p]||''} · ${h||'unassigned'}`.replace(/\s+/g,' '),wcs:[...new Set(ids)],order:i}});
}
const deptOf=id=>S.depts.find(d=>d.id===id);
const curDept=()=>deptOf(S.dept)||S.depts[0];
const wcDepts=wc=>S.depts.filter(d=>(d.wcs||[]).includes(wc));
function renderDeptSelect(){
  if(!deptOf(S.dept)&&S.depts[0])S.dept=S.depts[0].id;
  $('dept').innerHTML=S.depts.map(d=>`<option value="${esc(d.id)}"${d.id===S.dept?' selected':''}>${esc(d.name)}</option>`).join('');
}
function routedWcInDept(mat,dep=curDept()){const r=S.rout[mat]||{};return(dep?.wcs||[]).find(w=>r[w]!=null||S.ov[w]?.[mat]||S.extra[w]?.[mat])||''}

// ================= plan editor =================
const pid=(ds,dep)=>ds+'__'+dep;
function loadPlan(){const p=S.plans[pid(S.date,S.dept)];S.lines=p?structuredClone(p.lines||[]):[];S.dirty=false;closeSug();renderPlan()}
function setDirty(){S.dirty=true;renderStatus();renderKpis();renderTimeline()}
function renderStatus(){
  const p=S.plans[pid(S.date,S.dept)],e=$('status');e.className=S.dirty?'dirty':'';
  e.textContent=S.dirty?'Unsaved changes':p?`Saved ${p.savedAt?new Date(p.savedAt).toLocaleString():''}${p.savedBy?' by '+p.savedBy:''}`:'No plan saved for this day yet';
  $('revert').disabled=!S.dirty;
}
function renderKpis(){
  const v=S.lines.filter(validL),nr=v.filter(l=>!mpc(l.wc,l.mat)).length;
  let last='';v.forEach(l=>{const s=schedule(S.date,l.wc,l.mat,+l.qty),k=s.end+' '+s.endT;if(k>last)last=k});
  $('kpis').innerHTML=[['Orders',v.length],['Work centres',new Set(v.map(l=>l.wc)).size],['Total qty',v.reduce((a,l)=>a+ +l.qty,0).toLocaleString()],
    ['Latest end',last?last.slice(5).replace('-','/'):'–'],[nr?'Without run rate':'Run rates',nr||'All found',nr?'warn':'']]
    .map(([k,n,c])=>`<div class="${c||''}"><span class="small muted">${k}</span><b>${esc(n)}</b></div>`).join('');
}
function wcOptions(sel){const list=[...(curDept()?.wcs||[])];if(sel&&!list.includes(sel))list.unshift(sel);return list.map(w=>`<option value="${esc(w)}"${w===sel?' selected':''}>${esc(w)}${S.wcName[w]?' · '+esc(S.wcName[w]):''}</option>`).join('')}
function nosFor(){const out=[],seq={};sortIdx(S.lines).forEach(({l,i})=>{seq[l.wc]=(seq[l.wc]||0)+1;out[i]=`${l.wc}-${yymmdd(S.date)}-${String(seq[l.wc]).padStart(3,'0')}`});return out}
function calcCells(l,no){
  if(!validL(l))return['',''];
  const s=schedule(S.date,l.wc,l.mat,+l.qty),t=`${s.end.slice(5)} ${s.endT}`;
  return[no,s.m?esc(t):`<span class="nr">no rate · ${esc(t)}</span>`];
}
function renderPlan(){
  const nos=nosFor();
  $('lines').tBodies[0].innerHTML=S.lines.map((l,i)=>{const [no,end]=calcCells(l,nos[i]);return`<tr data-i="${i}">
    <td><select data-k="wc" aria-label="Work centre" style="max-width:220px">${wcOptions(l.wc)}</select></td>
    <td><input data-k="mat" value="${esc(l.mat)}" list="matList" aria-label="Material" autocomplete="off" style="width:130px"><div class="ds" data-c="ds">${esc(S.desc[l.mat]||'')}</div></td>
    <td><input data-k="qty" class="q num" type="number" min="0" step="1" value="${esc(l.qty)}" aria-label="Quantity"></td>
    <td><select data-k="pri" aria-label="Priority">${PRI.map(p=>`<option${p===(l.pri||'Critical')?' selected':''}>${p}</option>`).join('')}</select></td>
    <td><input data-k="fam" value="${esc(l.fam??'N/A')}" aria-label="Material family" style="width:80px"></td>
    <td><input data-k="ver" value="${esc(l.ver??'VL01')}" aria-label="Version" style="width:72px"></td>
    <td><input data-k="type" value="${esc(l.type??'')}" aria-label="Type" style="width:64px"></td>
    <td class="calc" data-c="no">${esc(no)}</td><td class="calc" data-c="end">${end}</td>
    <td><button class="del" data-del="${i}" aria-label="Delete line">✕</button></td></tr>`}).join('')||`<tr><td colspan="10" class="muted">No orders yet. Add a line, paste lines, suggest from FG plans, or copy the last saved day.</td></tr>`;
  renderMatList();renderStatus();renderKpis();renderTimeline();
}
function refreshCalcs(){const nos=nosFor();[...$('lines').tBodies[0].rows].forEach(tr=>{const i=+tr.dataset.i;if(isNaN(i))return;const [no,end]=calcCells(S.lines[i],nos[i]);tr.querySelector('[data-c=no]').textContent=no;tr.querySelector('[data-c=end]').innerHTML=end})}
function renderMatList(){
  let dl=$('matList');if(!dl){dl=document.createElement('datalist');dl.id='matList';document.body.appendChild(dl)}
  const ws=new Set(curDept()?.wcs||[]),out=[];
  for(const [m,r] of Object.entries(S.rout)){for(const w in r)if(ws.has(w)){out.push(m);break}if(out.length>=4000)break}
  dl.innerHTML=out.sort().map(k=>`<option value="${esc(k)}">${esc(S.desc[k]||'')}</option>`).join('');
}
$('lines').addEventListener('input',e=>{
  const tr=e.target.closest('tr'),k=e.target.dataset.k;if(!tr||!k)return;
  const l=S.lines[+tr.dataset.i];l[k]=e.target.value.trim();
  if(k==='mat'){tr.querySelector('[data-c=ds]').textContent=S.desc[l.mat]||'';if(l.mat&&!mpc(l.wc,l.mat)){const w=routedWcInDept(l.mat);if(w){l.wc=w;tr.querySelector('[data-k=wc]').innerHTML=wcOptions(w)}}}
  refreshCalcs();setDirty();
});
$('lines').addEventListener('click',e=>{const b=e.target.closest('[data-del]');if(!b)return;S.lines.splice(+b.dataset.del,1);renderPlan();setDirty()});
const blank=()=>({wc:curDept()?.wcs?.[0]||'',mat:'',qty:'',pri:'Critical',fam:'N/A',ver:'VL01',type:''});
$('add').onclick=()=>{S.lines.push(blank());renderPlan();setDirty();$('lines').tBodies[0].lastElementChild?.querySelector('[data-k=mat]')?.focus()};
$('clear').onclick=()=>{if(!S.lines.length)return;S.lines=[];renderPlan();setDirty()};
$('revert').onclick=loadPlan;
$('copyPrev').onclick=()=>{
  const me=pid(S.date,S.dept),ks=Object.keys(S.plans).filter(k=>k.endsWith('__'+S.dept)&&k<me&&(S.plans[k].lines||[]).length).sort();
  if(!ks.length)return toast('No earlier saved plan for this department');
  const p=S.plans[ks.at(-1)];S.lines=structuredClone(p.lines);renderPlan();setDirty();toast(`Copied ${p.lines.length} lines from ${p.date}`);
};
const splitRow=r=>(r.includes('\t')?r.split('\t'):r.split(/[,;]/)).map(x=>x.trim());
$('pasteAdd').onclick=()=>{
  const d=curDept();let n=0,skip=0;
  $('paste').value.split(/\r?\n/).map(r=>r.trim()).filter(Boolean).forEach(r=>{
    const c=splitRow(r);let wc='',mat,qty;
    if(c.length>=3&&/^[0-9A-Z]{8}$/i.test(c[0]))[wc,mat,qty]=c;else[mat,qty]=c;
    qty=String(qty||'').replace(/[, ]/g,'');
    if(!mat||!(+qty>0)){skip++;return}
    wc=(wc||routedWcInDept(mat)||d?.wcs?.[0]||'').toUpperCase();
    S.lines.push({wc,mat,qty:String(+qty),pri:'Critical',fam:'N/A',ver:'VL01',type:''});n++;
  });
  $('pasteMsg').textContent=`${n} line${n===1?'':'s'} added`+(skip?`, ${skip} skipped (no material or qty)`:'');
  if(n){$('paste').value='';renderPlan();setDirty()}
};
$('save').onclick=async()=>{
  const dep=curDept();if(!dep)return toast('Add a department in Setup first');
  const lines=S.lines.filter(validL).map(l=>({wc:l.wc,mat:l.mat,qty:+l.qty,pri:l.pri||'Critical',fam:l.fam||'N/A',ver:l.ver||'VL01',type:l.type||''}));
  const doc={date:S.date,dept:dep.id,lines,savedAt:Date.now(),savedBy:$('who').value.trim().slice(0,60)};
  if(await put('plans',pid(S.date,dep.id),doc)){S.plans[pid(S.date,dep.id)]=doc;S.lines=structuredClone(lines);S.dirty=false;renderPlan();toast(`Plan saved: ${dep.name}, ${S.date}`)}
};
let armed=0;
function guard(){if(!S.dirty)return true;if(Date.now()-armed<5000){armed=0;return true}armed=Date.now();toast('Unsaved changes. Save the plan, or repeat within 5 s to discard them.');return false}
$('dept').onchange=e=>{if(!guard())return e.target.value=S.dept;S.dept=e.target.value;ls.set('dept',S.dept);loadPlan()};
$('date').onchange=e=>{if(!e.target.value)return;if(!guard())return e.target.value=S.date;S.date=e.target.value;loadPlan()};
function goDay(ds){if(!guard())return;S.date=ds;$('date').value=ds;loadPlan()}
$('prevD').onclick=()=>goDay(addD(S.date,-1));$('nextD').onclick=()=>goDay(addD(S.date,1));$('today').onclick=()=>goDay(iso(new Date()));

function renderTimeline(){
  const v=S.lines.filter(validL);
  if(!v.length){$('tl').innerHTML='<p class="muted">Nothing to show yet.</p>';return}
  const sch=v.map(l=>({l,s:schedule(S.date,l.wc,l.mat,+l.qty)})).sort((a,b)=>a.l.wc<b.l.wc?-1:a.l.wc>b.l.wc?1:0);
  let lastD=S.date;sch.forEach(x=>{if(x.s.end>lastD)lastD=x.s.end});
  const days=[];for(let d=S.date;d<=lastD&&days.length<21;d=addD(d,1))days.push(d);
  const N=days.length,st=hm2m(S.cfg.shiftStart),cap=(+S.cfg.hours||16)*60;
  const pos=(d,t)=>{const i=days.indexOf(d);if(i<0)return 100;return(i+(isOff(d)?0:Math.min(1,Math.max(0,(t-st)/cap))))/N*100};
  const cols=`repeat(${N},1fr)`,cls=d=>isOff(d)?'off':'';
  const bk=`<div class="bk" style="grid-template-columns:${cols}">${days.map(d=>`<i class="${cls(d)}"></i>`).join('')}</div>`;
  $('tl').innerHTML=`<div class="hd"><div></div><div class="days" style="grid-template-columns:${cols}">${days.map(d=>`<span class="${cls(d)}">${DOW[parseD(d).getDay()]} ${d.slice(8)}</span>`).join('')}</div></div>`+
    sch.map(({l,s})=>{const a=pos(s.first,st),b=s.m?pos(s.end,hm2m(s.endT)):a;
      return`<div class="rw"><div class="lb" title="${esc(l.wc+' '+l.mat+' '+(S.desc[l.mat]||''))}">${esc(l.wc)} · <b>${esc(l.mat)}</b> · ${(+l.qty).toLocaleString()}</div><div class="tr">${bk}<div class="b${s.m?'':' nr'}" style="left:${a}%;width:${Math.max(0,b-a)}%"></div></div></div>`}).join('');
}

// ================= suggest from FG plans (BOM explosion) =================
async function ensureBom(){if(S.bom)return S.bom;$('sugSum').textContent='Loading BOM…';S.bom=await (await fetch('data/bom.json')).json();return S.bom}
function closeSug(){$('sugPanel').hidden=true;S.sug=[]}
$('sugClose').onclick=closeSug;
$('sugBtn').onclick=async()=>{
  const dep=curDept();if(!dep)return;
  $('sugPanel').hidden=false;$('sugT').tBodies[0].innerHTML='';
  const bom=await ensureBom();const ws=new Set(dep.wcs||[]);
  const src=Object.values(S.plans).filter(p=>p.date===S.date&&p.dept!==dep.id);
  const need={},from={};
  const walk=(item,qty,root,depth)=>{if(depth>12)return;for(const [c,q] of bom[item]||[]){const r=qty*q;
      if(Object.keys(S.rout[c]||{}).some(w=>ws.has(w))||(dep.wcs||[]).some(w=>S.ov[w]?.[c])){need[c]=(need[c]||0)+r;(from[c]=from[c]||new Set()).add(root)}
      if(bom[c])walk(c,r,root,depth+1)}};
  src.forEach(p=>(p.lines||[]).forEach(l=>walk(l.mat,+l.qty,l.mat,0)));
  const have=new Set(S.lines.filter(validL).map(l=>l.mat));
  S.sug=Object.entries(need).map(([m,q])=>({mat:m,qty:Math.ceil(q-1e-9),wc:routedWcInDept(m,dep),from:[...from[m]],dup:have.has(m)})).filter(s=>s.qty>0).sort((a,b)=>a.wc<b.wc?-1:a.wc>b.wc?1:b.qty-a.qty);
  $('sugSum').textContent=src.length?`${S.sug.length} components from ${src.length} saved plan${src.length>1?'s':''} on ${S.date}`:`No other department has saved a plan for ${S.date} yet`;
  $('sugT').tBodies[0].innerHTML=S.sug.map((s,i)=>`<tr><td><input type="checkbox" class="cb" data-s="${i}"${s.dup?'':' checked'} aria-label="Select ${esc(s.mat)}"></td><td>${esc(s.wc)}</td><td><b>${esc(s.mat)}</b>${s.dup?' <span class="small muted">(already in plan)</span>':''}</td><td class="small">${esc(S.desc[s.mat]||'')}</td><td class="num">${s.qty.toLocaleString()}</td><td class="small muted">${esc(s.from.slice(0,4).join(', '))}${s.from.length>4?' +'+(s.from.length-4):''}</td></tr>`).join('')||'<tr><td colspan="6" class="muted">Nothing in those plans is made on this department\'s work centres.</td></tr>';
};
$('sugAll').onchange=e=>document.querySelectorAll('#sugT [data-s]').forEach(c=>c.checked=e.target.checked);
$('sugAdd').onclick=()=>{
  const picked=[...document.querySelectorAll('#sugT [data-s]:checked')].map(c=>S.sug[+c.dataset.s]);
  if(!picked.length)return toast('Nothing selected');
  picked.forEach(s=>S.lines.push({wc:s.wc,mat:s.mat,qty:String(s.qty),pri:'Critical',fam:'N/A',ver:'VL01',type:''}));
  closeSug();renderPlan();setDirty();toast(`${picked.length} lines added. Check quantities against stock, then save.`);
};

// ================= export =================
const exDepts=()=>[...document.querySelectorAll('#exDepts input:checked')].map(i=>i.value);
function renderExport(){
  const saved=ls.get('exDepts',null),sel=new Set(saved??S.depts.map(d=>d.id));
  $('exDepts').innerHTML=S.depts.map(d=>`<label><input type="checkbox" value="${esc(d.id)}"${sel.has(d.id)?' checked':''}> ${esc(d.name)}</label>`).join('');
  buildExport();
}
function exportRows(){
  const f=$('exFrom').value,t=$('exTo').value,deps=new Set(exDepts());if(!f||!t)return[];
  const by={};Object.values(S.plans).forEach(p=>{if(p.date>=f&&p.date<=t&&deps.has(p.dept))(by[p.date]=by[p.date]||[]).push(...(p.lines||[]))});
  return Object.keys(by).sort().flatMap(d=>orderRows(d,by[d]));
}
const csvText=rows=>[HEAD,...rows].map(r=>r.map(v=>/[",\r\n]/.test(v)?'"'+String(v).replace(/"/g,'""')+'"':v).join(',')).join('\r\n')+'\r\n';
function buildExport(){
  const f=$('exFrom').value,t=$('exTo').value,days=[];
  if(f&&t&&f<=t)for(let d=f;d<=t&&days.length<62;d=addD(d,1))days.push(d);
  const deps=S.depts.filter(d=>exDepts().includes(d.id));
  $('cov').innerHTML=`<tr><th style="text-align:start">Department</th>${days.map(d=>`<th>${DOW[parseD(d).getDay()].slice(0,2)}<br>${d.slice(8)}</th>`).join('')}</tr>`+
    deps.map(dp=>`<tr><th style="text-align:start;white-space:normal">${esc(dp.name)}</th>${days.map(d=>{const p=S.plans[pid(d,dp.id)];return p?`<td class="y">${(p.lines||[]).length}</td>`:'<td class="muted">·</td>'}).join('')}</tr>`).join('');
  const rows=exportRows();S.exRows=rows;
  const nr=rows.filter(r=>!mpc(r[1],r[2])).length;
  $('exSum').textContent=rows.length?`${rows.length} orders · ${new Set(rows.map(r=>r[1])).size} work centres${nr?` · ${nr} without a run rate (end = start)`:''}`:'No saved orders in this range';
  $('prev').innerHTML=`<tr>${HEAD.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>`+rows.slice(0,300).map(r=>`<tr>${r.map((c,i)=>`<td class="${i===3?'num':''}">${esc(c)}</td>`).join('')}</tr>`).join('')+(rows.length>300?`<tr><td colspan="12" class="muted">… ${rows.length-300} more rows in the file</td></tr>`:'');
  $('exDl').disabled=$('exCopy').disabled=!rows.length;
}
$('exDepts').addEventListener('change',()=>{ls.set('exDepts',exDepts());buildExport()});
$('exAllD').onclick=()=>{ls.set('exDepts',S.depts.map(d=>d.id));renderExport()};
$('exNoD').onclick=()=>{ls.set('exDepts',[]);renderExport()};
const setRange=(a,b)=>{$('exFrom').value=a;$('exTo').value=b;ls.set('exRange',[a,b]);buildExport()};
$('exFrom').onchange=$('exTo').onchange=()=>setRange($('exFrom').value,$('exTo').value);
$('exToday').onclick=()=>{const t=iso(new Date());setRange(t,t)};
$('exWeek').onclick=()=>{const t=iso(new Date());setRange(t,addD(t,6))};
$('exDl').onclick=()=>{
  const f=$('exFrom').value,t=$('exTo').value,name=`Production Orders - ${f}${t!==f?' to '+t:''}.csv`;
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csvText(S.exRows||[])],{type:'text/csv'}));a.download=name;document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},1000);$('exMsg').textContent='Downloaded '+name;
};
$('exCopy').onclick=async()=>{try{await navigator.clipboard.writeText(csvText(S.exRows||[]));$('exMsg').textContent='CSV copied'}catch(e){$('exMsg').textContent='Copy was blocked by the browser'}};

// ================= setup =================
function renderSetup(){
  const c=S.cfg;$('cStart').value=c.shiftStart;$('cHours').value=c.hours;$('cEff').value=c.eff;$('cHol').value=(c.holidays||[]).join(', ');
  $('cOff').innerHTML=DOW.map((d,i)=>`<label><input type="checkbox" value="${i}"${(c.offDays||[]).includes(i)?' checked':''}> ${d}</label>`).join('');
  const fc=fbConfig();$('fbState').innerHTML=store?.kind==='firebase'?`<b>Connected</b> to Firebase project ${esc(store.project)}. Plans are shared.`:`<b class="nr">Not connected.</b> Plans are saved in this browser only.`;
  $('fbCfg').value=ls.get('fbcfg',null)?JSON.stringify(ls.get('fbcfg')):'';
  $('fbClear').disabled=!ls.get('fbcfg',null);$('fbPush').disabled=store?.kind!=='firebase';
  renderDeptTable(S.depts);renderRateWc();
}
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
$('fbPush').onclick=async()=>{
  let n=0;for(const c of COLLS){const m=ls.get('db.'+c,{});for(const [id,d] of Object.entries(m)){if(await put(c,id,d))n++}}
  toast(n?`${n} records copied to Firebase`:'Nothing saved locally to copy');
};
let deptDraft=[];
function renderDeptTable(src){deptDraft=src.map(d=>({...d,wcs:[...(d.wcs||[])]}));
  $('deptT').tBodies[0].innerHTML=deptDraft.map((d,i)=>`<tr data-i="${i}"><td><input data-k="name" value="${esc(d.name)}" aria-label="Department name" style="width:100%"></td><td><input data-k="wcs" value="${esc(d.wcs.join(', '))}" aria-label="Work centres" style="width:100%"></td><td><button class="del" data-dd="${i}" aria-label="Remove department">✕</button></td></tr>`).join('')}
$('deptT').addEventListener('input',e=>{const d=deptDraft[+e.target.closest('tr').dataset.i];if(e.target.dataset.k==='name')d.name=e.target.value;else d.wcs=e.target.value.split(/[,\s]+/).map(s=>s.trim().toUpperCase()).filter(Boolean)});
$('deptT').addEventListener('click',e=>{const b=e.target.closest('[data-dd]');if(!b)return;deptDraft.splice(+b.dataset.dd,1);renderDeptTable(deptDraft)});
$('dAdd').onclick=()=>{deptDraft.push({id:'d'+Date.now().toString(36),name:'New department',wcs:[]});renderDeptTable(deptDraft)};
$('dReset').onclick=()=>renderDeptTable(defaultDepts());
$('dSave').onclick=async()=>{
  const keep=deptDraft.filter(d=>d.name.trim()),gone=deptsFromStore?S.depts.filter(d=>!keep.find(k=>k.id===d.id)):[];
  let ok=true;
  for(const [i,d] of keep.entries())ok=ok&&await put('depts',d.id,{name:d.name.trim(),wcs:d.wcs,order:i});
  for(const d of gone)ok=ok&&await drop('depts',d.id);
  if(ok){toast('Departments saved')}
};
let ovDraft={};
function allWcs(){const s=new Set();S.depts.forEach(d=>(d.wcs||[]).forEach(w=>s.add(w)));return[...s].sort()}
function renderRateWc(){const v=$('rWc').value||curDept()?.wcs?.[0]||allWcs()[0]||'';$('rWc').innerHTML=allWcs().map(w=>`<option value="${esc(w)}">${esc(w)}${S.wcName[w]?' · '+esc(S.wcName[w]):''}</option>`).join('');$('rWc').value=v;ovDraft=structuredClone(S.ov[v]||{});renderRateTable()}
function renderRateTable(){
  const w=$('rWc').value,f=$('rFind').value.trim().toLowerCase();
  const mats=new Set(Object.keys(ovDraft));for(const [m,r] of Object.entries(S.rout))if(r[w]!=null)mats.add(m);Object.keys(S.extra[w]||{}).forEach(m=>mats.add(m));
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
  $('ordMsg').textContent=`Saved ${n} department-day plans.`+(unknown.size?` Work centres not in any department (skipped): ${[...unknown].join(', ')}.`:'');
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
$('date').value=S.date;
{const r=ls.get('exRange',null);$('exFrom').value=r?.[0]||S.date;$('exTo').value=r?.[1]||S.date}
addEventListener('beforeunload',e=>{if(S.dirty){e.preventDefault();e.returnValue=''}});

(async()=>{
  try{
    const [w,r,x,m]=await Promise.all(['workcentres','routings','extra_rates','materials'].map(f=>fetch(`data/${f}.json`).then(r=>{if(!r.ok)throw new Error(f+'.json '+r.status);return r.json()})));
    S.wcs=w;w.forEach(c=>S.wcName[c.id]=c.name);S.rout=r;S.extra=x;S.desc=m.desc||{};S.type=m.type||{};
  }catch(e){$('conn').textContent='Master data failed to load: '+e.message;return}
  S.depts=defaultDepts();
  const fc=fbConfig();
  if(fc){try{store=await firebaseStore(fc)}catch(e){toast('Firebase failed: '+e.message+'. Using this browser only.');store=null}}
  if(!store)store=localStore();
  $('conn').textContent=store.kind==='firebase'?'● Shared (Firebase)':'● This browser only';
  $('conn').className=store.kind==='firebase'?'':'local';
  $('localBanner').hidden=store.kind==='firebase';
  const err=e=>{toast('Firebase: '+(e.message||e)+'. Check Firestore rules.');$('conn').textContent='Firebase error'};
  store.watch('config',m=>{if(m.main)S.cfg={...S.cfg,...m.main};renderAll()},err);
  store.watch('depts',m=>{const l=Object.entries(m).map(([id,d])=>({id,...d})).sort((a,b)=>(a.order??0)-(b.order??0));deptsFromStore=l.length>0;S.depts=l.length?l:defaultDepts();renderAll()},err);
  store.watch('overrides',m=>{const o={};for(const [w,d] of Object.entries(m))o[w]=d.items||{};S.ov=o;S.dirty?(refreshCalcs(),renderKpis(),renderTimeline()):renderAll()},err);
  store.watch('plans',m=>{S.plans=m;S.dirty?renderStatus():renderAll();if(!$('vExport').hidden)buildExport()},err);
  const v=location.hash.slice(1);if(['export','setup'].includes(v))show(v);
})();
}
