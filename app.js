(function(){
'use strict';
/* ---------- util ---------- */
const $=s=>document.querySelector(s);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm=s=>String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
const KM=6371;
function hav(a,b){const p=Math.PI/180,dLa=(b.lat-a.lat)*p,dLo=(b.lon-a.lon)*p;
  const x=Math.sin(dLa/2)**2+Math.cos(a.lat*p)*Math.cos(b.lat*p)*Math.sin(dLo/2)**2;return 2*KM*Math.asin(Math.sqrt(x));}
function toast(t){const e=$('#toast');e.textContent=t;e.classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('on'),2200);}
const store={
  get(k){try{return JSON.parse(localStorage.getItem(k));}catch(e){return null;}},
  set(k,v){try{localStorage.setItem(k,JSON.stringify(v));}catch(e){}}
};

/* ---------- estado ---------- */
let S=null;          // {sig,stops,order,done,start,lastDone,skipped,total}
let selId=null;
let map=null,layer=null,startMk=null,meMk=null;

function save(){if(S)store.set('rota:'+S.sig,{order:S.order,done:S.done,start:S.start,lastDone:S.lastDone});}
const pending=()=>S.order.filter(i=>!S.done[i]);
const doneList=()=>S.order.filter(i=>S.done[i]);

/* ---------- leitura da planilha ---------- */
function pick(row,names){
  const keys=Object.keys(row);
  for(const n of names){const k=keys.find(k=>norm(k)===norm(n));if(k!==undefined)return row[k];}
  return '';
}
function parseRows(rows){
  const stops={};let skipped=0,total=0;
  for(const r of rows){
    const addr=String(pick(r,['Destination Address','Endereço','Endereco','Address'])||'').trim();
    const tn=String(pick(r,['SPX TN','TN','Tracking','Rastreio'])||'').trim();
    const lat=parseFloat(String(pick(r,['Latitude','Lat'])).replace(',','.'));
    const lon=parseFloat(String(pick(r,['Longitude','Lng','Lon'])).replace(',','.'));
    if(!addr&&!tn)continue;
    total++;
    if(!isFinite(lat)||!isFinite(lon)||Math.abs(lat)>90||Math.abs(lon)>180){skipped++;continue;}
    const bairro=String(pick(r,['Bairro','Neighborhood'])||'').replace(/\s+/g,' ').trim();
    const city=String(pick(r,['City','Cidade'])||'').trim();
    const zip=String(pick(r,['Zipcode/Postal code','CEP','Zipcode'])||'').trim();
    const parts=addr.split(',').map(s=>s.trim()).filter(Boolean);
    const street=parts.slice(0,2).join(', ')||addr;
    const obs=parts.slice(2).join(', ');
    const key=norm(street)+'|'+norm(city);
    let s=stops[key];
    if(!s)s=stops[key]={id:key,street,bairro,city,zip,lat:0,lon:0,n:0,obs:[],tns:[]};
    s.lat+=lat;s.lon+=lon;s.n++;
    if(obs&&!s.obs.includes(obs))s.obs.push(obs);
    if(tn)s.tns.push(tn);
  }
  for(const k in stops){const s=stops[k];s.lat/=s.n;s.lon/=s.n;}
  return {stops,skipped,total};
}

/* ---------- otimização: vizinho mais próximo + 2-opt + or-opt (caminho aberto) ---------- */
function optimize(startPt,ids,stops){
  const n=ids.length;if(n===0)return [];
  const pts=[startPt].concat(ids.map(i=>stops[i]));
  const D=Array.from({length:n+1},()=>new Float64Array(n+1));
  for(let i=0;i<=n;i++)for(let j=i+1;j<=n;j++)D[i][j]=D[j][i]=hav(pts[i],pts[j]);
  let p=[0];const used=new Set([0]);
  for(let k=0;k<n;k++){let c=p[p.length-1],b=-1,bd=1e18;
    for(let j=1;j<=n;j++)if(!used.has(j)&&D[c][j]<bd){bd=D[c][j];b=j;}
    p.push(b);used.add(b);}
  const cost=q=>{let t=0;for(let i=0;i<q.length-1;i++)t+=D[q[i]][q[i+1]];return t;};
  let improved=true,guard=0;
  while(improved&&guard++<60){
    improved=false;
    for(let i=1;i<=n-1;i++)for(let j=i+1;j<=n;j++){
      const a=p[i-1],b=p[i],c=p[j],d=j<n?p[j+1]:-1;
      const delta=D[a][c]+(d>=0?D[b][d]:0)-D[a][b]-(d>=0?D[c][d]:0);
      if(delta<-1e-9){let l=i,r=j;while(l<r){const t=p[l];p[l]=p[r];p[r]=t;l++;r--;}improved=true;}
    }
    outer:for(let len=1;len<=3;len++)for(let i=1;i+len-1<=n;i++){
      const seg=p.slice(i,i+len),rest=p.slice(0,i).concat(p.slice(i+len)),base=cost(p);
      for(let pos=1;pos<=rest.length;pos++){
        if(pos===i)continue;
        for(const sg of [seg,seg.slice().reverse()]){
          const q=rest.slice(0,pos).concat(sg,rest.slice(pos));
          if(cost(q)<base-1e-9){p=q;improved=true;break outer;}
        }
      }
    }
  }
  return p.slice(1).map(i=>ids[i-1]);
}
function pathKm(startPt,ids,stops){let t=0,c=startPt;for(const i of ids){t+=hav(c,stops[i]);c=stops[i];}return t;}

/* ---------- arquivo ---------- */
function loadFile(file){
  if(!file)return;
  if(typeof XLSX==='undefined'){toast('A biblioteca de planilha não carregou.');return;}
  const fr=new FileReader();
  fr.onload=()=>{
    try{
      const wb=XLSX.read(fr.result,{type:'array'});
      const rows=XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]],{defval:''});
      const res=parseRows(rows);
      const ids=Object.keys(res.stops);
      if(!ids.length){toast('Não achei paradas com coordenadas nessa planilha.');return;}
      const sig=file.name+'|'+res.total+'|'+ids.length;
      S={sig,stops:res.stops,order:[],done:{},start:null,lastDone:null,skipped:res.skipped,total:res.total};
      const cen={lat:ids.reduce((a,i)=>a+res.stops[i].lat,0)/ids.length,lon:ids.reduce((a,i)=>a+res.stops[i].lon,0)/ids.length};
      const sv=store.get('rota:'+sig);
      if(sv&&Array.isArray(sv.order)&&sv.order.length===ids.length&&sv.order.every(i=>res.stops[i])){
        S.order=sv.order;S.done=sv.done||{};S.start=sv.start||cen;S.lastDone=sv.lastDone||null;
        toast('Rota anterior restaurada');
      }else{
        S.start=cen;S.order=optimize(S.start,ids,S.stops);save();
      }
      $('#intro').classList.add('hidden');$('#app').classList.remove('hidden');
      render(true);
    }catch(e){console.error(e);toast('Não consegui ler esse arquivo.');}
  };
  fr.readAsArrayBuffer(file);
}

/* ---------- mapa ---------- */
function initMap(){
  map=L.map('map',{zoomControl:true,attributionControl:false});
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19}).addTo(map);
  layer=L.layerGroup().addTo(map);
}
const pinIcon=(txt,cls,sz)=>L.divIcon({className:'',html:`<div class="pin ${cls}">${txt}</div>`,iconSize:[sz,sz],iconAnchor:[sz/2,sz/2]});
function fitAll(){
  const pts=S.order.map(i=>[S.stops[i].lat,S.stops[i].lon]).concat([[S.start.lat,S.start.lon]]);
  map.fitBounds(L.latLngBounds(pts),{padding:[24,24]});
}
function renderMap(fit){
  if(!map)initMap();
  map.invalidateSize();
  layer.clearLayers();
  const route=[[S.start.lat,S.start.lon]].concat(pending().map(i=>[S.stops[i].lat,S.stops[i].lon]));
  L.polyline(route,{color:'#1f6feb',weight:3,opacity:.6}).addTo(layer);
  S.order.forEach((id,idx)=>{
    const s=S.stops[id];
    const cls=(S.done[id]?'done ':'')+(id===selId?'sel':'');
    L.marker([s.lat,s.lon],{icon:pinIcon(idx+1,cls,26),zIndexOffset:id===selId?1000:0})
      .on('click',()=>select(id,true)).addTo(layer);
  });
  startMk=L.marker([S.start.lat,S.start.lon],{icon:pinIcon('▶','start',30),draggable:true,zIndexOffset:900}).addTo(layer);
  startMk.on('dragend',()=>{
    const ll=startMk.getLatLng();S.start={lat:ll.lat,lon:ll.lng};
    S.order=doneList().concat(optimize(S.start,pending(),S.stops));save();render();toast('Início movido e rota recalculada');
  });
  if(fit)fitAll();
}

/* ---------- lista ---------- */
function render(fit){
  const pen=pending(),dn=doneList();
  const km=pathKm(S.start,pen,S.stops);
  const pk=S.order.reduce((a,i)=>a+S.stops[i].n,0);
  $('#stats').innerHTML=`<span><b>${pk}</b> pacotes</span><span><b>${S.order.length}</b> paradas</span><span><b>${dn.length}</b> entregues</span><span>~<b>${km.toFixed(1)} km</b> restantes (linha reta)</span>`;
  $('#prog').style.width=(100*dn.length/S.order.length)+'%';
  $('#warnbox').innerHTML=S.skipped?`<div class="warn">${S.skipped} pacote(s) sem coordenada válida foram ignorados.</div>`:'';
  renderMap(fit);
  const card=(id,idx)=>{
    const s=S.stops[id],d=!!S.done[id],pi=pen.indexOf(id);
    const gm=`https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}&travelmode=driving`;
    const wz=`https://waze.com/ul?ll=${s.lat},${s.lon}&navigate=yes`;
    return `<div class="stop${d?' done':''}${id===selId?' sel':''}" data-id="${esc(id)}">
      <div class="num">${idx+1}</div>
      <div class="body">
        <div class="addr">${esc(s.street)}${s.n>1?`<span class="pk">${s.n} pacotes</span>`:''}</div>
        <div class="meta">${esc(s.bairro)}${s.zip?' · '+esc(s.zip):''}</div>
        ${s.obs.length?`<div class="obs">${s.obs.map(esc).join(' | ')}</div>`:''}
        <details><summary>Códigos (${s.tns.length})</summary><div class="tn">${s.tns.map(esc).join('<br>')}</div></details>
        <div class="acts">
          <a class="btn" href="${wz}" target="_blank" rel="noopener">Waze</a>
          <a class="btn" href="${gm}" target="_blank" rel="noopener">Google Maps</a>
          <button class="${d?'':'ok'}" data-act="done">${d?'Desfazer':'Entregue'}</button>
          ${d?'':`<button data-act="up" ${pi===0?'disabled':''} aria-label="Subir">↑</button><button data-act="down" ${pi===pen.length-1?'disabled':''} aria-label="Descer">↓</button>`}
        </div>
      </div></div>`;
  };
  let html='';
  pen.forEach(id=>html+=card(id,S.order.indexOf(id)));
  if(dn.length){html+=`<div class="sep">Entregues (${dn.length})</div>`;dn.forEach(id=>html+=card(id,S.order.indexOf(id)));}
  $('#list').innerHTML=html;
}

/* ---------- ações ---------- */
function select(id,fromMap){
  selId=id;render();
  if(fromMap){const el=document.querySelector('.stop[data-id="'+CSS.escape(id)+'"]');if(el)el.scrollIntoView({behavior:'smooth',block:'center'});}
  else{const s=S.stops[id];map.panTo([s.lat,s.lon]);$('#map').scrollIntoView({behavior:'smooth',block:'nearest'});}
}
function toggleDone(id){
  if(S.done[id])delete S.done[id];else{S.done[id]=true;S.lastDone=id;}
  save();render();
}
function move(id,dir){
  const pen=pending(),i=pen.indexOf(id),j=i+dir;if(j<0||j>=pen.length)return;
  const t=pen[i];pen[i]=pen[j];pen[j]=t;
  S.order=doneList().concat(pen);save();render();
}
function setStart(pt,msg){
  S.start=pt;S.order=doneList().concat(optimize(S.start,pending(),S.stops));save();render();
  map.panTo([pt.lat,pt.lon]);if(msg)toast(msg);
}

/* ---------- eventos ---------- */
$('#file').addEventListener('change',e=>loadFile(e.target.files[0]));
const drop=$('#drop');
['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.add('over');}));
['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.remove('over');}));
drop.addEventListener('drop',e=>loadFile(e.dataTransfer.files[0]));

$('#btnOpt').addEventListener('click',()=>{
  S.done={};S.lastDone=null;S.order=optimize(S.start,Object.keys(S.stops),S.stops);save();render();toast('Rota otimizada do zero');
});
$('#btnRe').addEventListener('click',()=>{
  const from=S.lastDone&&S.stops[S.lastDone]?S.stops[S.lastDone]:S.start;
  S.order=doneList().concat(optimize({lat:from.lat,lon:from.lon},pending(),S.stops));save();render();
  toast('Restantes reotimizadas a partir da última entrega');
});
$('#btnFit').addEventListener('click',()=>fitAll());
$('#btnNew').addEventListener('click',()=>{S=null;selId=null;$('#app').classList.add('hidden');$('#intro').classList.remove('hidden');$('#file').value='';});
$('#btnCopy').addEventListener('click',()=>{
  const t='Ordem\tCódigo\tEndereço\n'+S.order.map((id,i)=>S.stops[id].tns.map(tn=>(i+1)+'\t'+tn+'\t'+S.stops[id].street).join('\n')).join('\n');
  try{navigator.clipboard.writeText(t).then(()=>toast('Ordem copiada. Cole numa planilha ou no WhatsApp.'),()=>toast('Não consegui copiar neste navegador.'));}
  catch(e){toast('Não consegui copiar neste navegador.');}
});
$('#btnGps').addEventListener('click',()=>{
  if(!navigator.geolocation){toast('Este aparelho não tem GPS no navegador.');return;}
  toast('Buscando sua localização…');
  navigator.geolocation.getCurrentPosition(pos=>{
    const pt={lat:pos.coords.latitude,lon:pos.coords.longitude};
    if(meMk)meMk.remove();
    meMk=L.marker([pt.lat,pt.lon],{icon:L.divIcon({className:'',html:'<div class="me"></div>',iconSize:[16,16],iconAnchor:[8,8]}),interactive:false}).addTo(map);
    setStart(pt,'Início = sua localização. Rota recalculada.');
  },err=>toast(err.code===1?'Permissão de localização negada.':'Não consegui pegar a localização.'),{enableHighAccuracy:true,timeout:15000,maximumAge:10000});
});
$('#list').addEventListener('click',e=>{
  const st=e.target.closest('.stop');if(!st)return;
  const id=st.dataset.id,b=e.target.closest('button[data-act]');
  if(!b){if(e.target.closest('a')||e.target.closest('details'))return;select(id,false);return;}
  const a=b.dataset.act;
  if(a==='done')toggleDone(id);else if(a==='up')move(id,-1);else if(a==='down')move(id,1);
});

/* ---------- PWA ---------- */
let deferred=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;$('#btnInstall').classList.remove('hidden');});
$('#btnInstall').addEventListener('click',async()=>{if(!deferred)return;deferred.prompt();await deferred.userChoice;deferred=null;$('#btnInstall').classList.add('hidden');});
if('serviceWorker' in navigator){window.addEventListener('load',()=>navigator.serviceWorker.register('sw.js').catch(()=>{}));}
})();
