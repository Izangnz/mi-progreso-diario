/* Sincronización privada: revisiones CAS, operación durable e idempotencia. */
(() => {
 // Cambiar solo después de validar SQL/RLS y autorizar su despliegue.
 const policy = window.MPDCloudRelease;
 const CLOUD_ENABLED = policy?.enabled() === true;
 const store=window.MPDUserStorage,$=id=>document.getElementById(id);
 let client=null,running=false,queued=false,queuedForce=false,backoff=0,retryAt=0;
 // La revisión de IndexedDB puede avanzar en otra ventana sin avisar a esta.
 let lastChecked=null;
 const trace=new Map();
 function record(step,value=''){
   trace.set(step,step+' '+value+' · '+new Date().toTimeString().slice(0,8));
   $('sync-trace').textContent=[...trace.values()].join(' / ');
 }
 async function pulled(){
   const waits=[];
   window.dispatchEvent(new CustomEvent('mpd-habits-pulled',{detail:{waitUntil:promise=>waits.push(promise)}}));
   return waits.length>0 && (await Promise.all(waits)).every(Boolean);
 }
 async function checked(revision,notified,data){
   const epoch=store.epoch();
   const stale=window.dispatchEvent(new CustomEvent('mpd-check-view',{cancelable:true,detail:{data}}));
   if(stale || (!notified && lastChecked!==revision)){
     if(!await pulled())return false;
     if(window.dispatchEvent(new CustomEvent('mpd-check-view',{cancelable:true,detail:{data}})))return false;
   }
   if(epoch!==store.epoch())return false;
   record('Vista comprobada',revision);
   lastChecked=revision;
   return true;
 }
 const disconnected='Sin conexión · No se puede comprobar la revisión de la cuenta.';
 const status=message=>{
   if(navigator.onLine===false && message.startsWith('Sincronizado'))message=disconnected;
   $('sync-status').textContent=message;const summary=$('cloud-sync-summary');if(!summary)return;
   const ok=message.startsWith('Sincronizado');
   const label=ok?'Sincronizado':displayed||message.includes('Conflicto')?'Conflicto · Configuración':
     navigator.onLine===false?'Sin conexión':!store.owner()?'Solo en este dispositivo':
     message.includes('desactivada')?'Cloud desactivada':
     message.includes('Pendiente de sincronizar…')?'Cambios pendientes':
     message.startsWith('Guardado localmente · Pendiente')?'Pendiente · Reintento automático':'Revisar en Configuración';
   summary.title=message;
   summary.dataset.attention=String(!ok && /Configuración|Reintento/.test(label));
   if(summary.textContent!==label)summary.textContent=label;};
 const current=(epoch,uid)=>epoch===store.epoch() && uid===store.owner();
 function checkError(error){if(error){const e=Error('No se pudo confirmar la sincronización.');e.code=error.code;throw e;}}
 let displayed=null;
 function clearConsent(){
   $('sync-consent').checked=false;
   $('sync-accept').disabled=true;
 }
 function describe(snapshot){
   const {data,meta}=snapshot,conflict=meta.conflict;
   $('sync-conflict').hidden=!conflict;
   if(!conflict){displayed=null;clearConsent();return;}
   if(store.sync.sameCopy(displayed,snapshot)){status('Guardado localmente. Conflicto pendiente de resolver.');return;}
   clearConsent();
   displayed=snapshot;
   const summary=d=>(d?.habits?.length||0)+' hábitos, '+Object.keys(d?.history||{}).length+' días';
   $('sync-conflict-summary').textContent='Local: '+summary(data)+'. Copia remota guardada: '+
     summary(conflict.payload)+'. Revisión '+conflict.revision+'.'+
     (meta.conflictOrigin?' Conflicto inicial en revisión '+meta.conflictOrigin.revision+'.':'');
   const plan=store.sync.mergeDays(snapshot);
   $('sync-merge').disabled=!plan;
   const left=data?.history||{},right=conflict.payload?.history||{};
   const unique=(a,b)=>Object.keys(a).filter(day=>!Object.hasOwn(b,day)).sort().join(', ')||'ninguno';
   const different=Object.keys(left).filter(day=>right[day]&&!store.sync.sameCopy(left[day],right[day]));
   $('sync-plan').textContent=plan?
     'Coinciden los hábitos, el objetivo y los días comunes. Días exclusivos locales: '+(plan.added.join(', ')||'ninguno')+
     '. Días exclusivos remotos: '+(plan.kept.join(', ')||'ninguno')+'. Se conservarán todos.':
     'Revisión necesaria. Días solo locales: '+unique(left,right)+'. Días solo remotos: '+unique(right,left)+
     '. Días comunes distintos: '+different.length+'.'+
     (meta.pending||meta.pendingRecovery||meta.review?' Hay una operación pendiente.':'')+
     ' Exporta las copias antes de elegir.';
   status('Guardado localmente. Conflicto pendiente de resolver.');
 }
 async function remote(uid,transport){const result=await transport.from('mpd_habit_state').select('revision,payload').eq('user_id',uid).maybeSingle();checkError(result.error);const value=result.data??{revision:0,payload:null};if(!Number.isSafeInteger(value.revision)||value.revision<0)throw Error('Revisión remota inválida.');if(value.payload)store.validateHabits(value.payload);return value;}
 async function run(force=false){
  if(!CLOUD_ENABLED){status('Guardado localmente. Sincronización Cloud desactivada.');return;}
  if(force){retryAt=0;}
  if(running){queued=true;queuedForce=queuedForce||force;return;}
  const uid=store.owner(),epoch=store.epoch();if(!uid){status('Guardado localmente. Inicia sesión para sincronizar.');return;}
  if(!client||navigator.onLine===false){status('Guardado localmente · Pendiente de sincronizar al recuperar conexión.');return;}
  if(Date.now()<retryAt)return;
  running=true;queued=false;$('sync-panel').setAttribute('aria-busy','true');
  try{
   await window.MPDSyncEngine.cycle({verifyContent:force||(lastChecked===null&&!displayed),store,uid,epoch,current,openTransport:()=>window.MPDHabitTransport.open(client,{epoch,uid}),events:{record,status,conflict:describe,checked,pulled,review:response=>{$('sync-review').hidden=false;const missing=response.missing||{};$('sync-review-summary').textContent=`Revisa ${(missing.habits||[]).length} hábitos, ${(missing.history_days||[]).length} días y ${(missing.history_entries||[]).length} entradas; Supabase no ha aplicado la eliminación.`;},retry:delay=>{retryAt=Date.now()+delay;},resetRetry:()=>{backoff=0;retryAt=0;}}});
  }catch(error){if(!current(epoch,uid))return;if(error.code==='MPD_PILOT_DISABLED'){retryAt=Date.now()+30000;status('Guardado en este dispositivo. Cloud Sync aún no está habilitado para esta cuenta.');return;}record('Último error',/^([A-Z0-9]{5,12})$/.test(error.code)?error.code:'sin confirmar');const schemaMissing=['PGRST202','PGRST205','42P01'].includes(error.code);backoff=Math.min(backoff?backoff*2:5000,60000);retryAt=Date.now()+backoff;status(schemaMissing?'Guardado localmente · Pendiente: SQL no disponible. Se reintentará automáticamente.':'Guardado localmente · Pendiente de sincronizar. Revisa conexión o sesión y vuelve a intentarlo.');}
  finally{running=false;$('sync-panel').setAttribute('aria-busy','false');if(queued){const forceAgain=queuedForce;queued=false;queuedForce=false;queueMicrotask(()=>run(forceAgain));}}
 }
 $('sync-versions').addEventListener('click',async()=>{const uid=store.owner(),epoch=store.epoch();if(!CLOUD_ENABLED||running||!uid||!client)return;try{const transport=await window.MPDHabitTransport.open(client,{epoch,uid});if(!current(epoch,uid))return;const response=await transport.from('mpd_habit_versions').select('revision,saved_at').eq('user_id',uid).order('revision',{ascending:false}).limit(41);if(!current(epoch,uid))return;checkError(response.error);$('sync-version').replaceChildren();for(const version of response.data||[]){if(!Number.isSafeInteger(version.revision))continue;const option=document.createElement('option');option.value=String(version.revision);option.textContent='Revisión '+version.revision+' · '+new Date(version.saved_at).toLocaleString('es-ES');$('sync-version').append(option);}status(response.data?.length?'Versiones propias disponibles. Restaurar requiere confirmación; no borra las copias locales.':'No hay versiones recuperables disponibles.');}catch{if(current(epoch,uid))status('No se pudieron consultar las versiones. Puede faltar el SQL revisado.');}});
 $('sync-restore').addEventListener('click',async()=>{if(!CLOUD_ENABLED||running||!$('sync-restore-consent').checked||navigator.onLine===false)return;const version=Number($('sync-version').value);if(!Number.isSafeInteger(version)||version<1)return;const epoch=store.epoch();try{await store.sync.startRecovery(version);if(epoch!==store.epoch())return;$('sync-restore-consent').checked=false;run(true);}catch{status('Primero sincroniza o resuelve los cambios pendientes. No se ha iniciado recuperación.');}});
 $('sync-review-consent').addEventListener('change',()=>{$('sync-review-accept').disabled=!$('sync-review-consent').checked;});
 $('sync-review-accept').addEventListener('click',async()=>{if(!CLOUD_ENABLED||running||!$('sync-review-consent').checked)return;const epoch=store.epoch();try{await store.sync.confirmDeletionReview();if(epoch!==store.epoch())return;$('sync-review').hidden=true;$('sync-review-consent').checked=false;run(true);}catch{status('No se confirmó la eliminación. Los datos se conservan.');}});
 $('sync-retry').addEventListener('click',()=>run(true));
 $('sync-consent').addEventListener('change',()=>{$('sync-accept').disabled=!$('sync-consent').checked;});
 function download(value){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='progressmate-conflicto.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 $('sync-export').addEventListener('click',async()=>{try{const token=store.epoch(),snapshot=await store.sync.snapshot();if(token!==store.epoch())return;download({local:snapshot.data,localRevision:snapshot.meta.revision,original:snapshot.meta.conflictOrigin,pending:snapshot.meta.pending,pendingRecovery:snapshot.meta.pendingRecovery,intent:snapshot.meta.intent,review:snapshot.meta.review,remote:snapshot.meta.conflict?.payload,revision:snapshot.meta.conflict?.revision});}catch{status('No se pudo exportar. Los datos permanecen en este dispositivo.');}});
 async function resolve(merge){
   if(!CLOUD_ENABLED||running||!displayed||(!merge&&!$('sync-consent').checked))return;
   const epoch=store.epoch(),uid=store.owner(),expected=displayed;
   running=true;clearConsent();
   try{
     if(!client||navigator.onLine===false)throw Error();
     await store.sync.backup();if(!current(epoch,uid))return;
     const transport=await window.MPDHabitTransport.open(client,{epoch,uid});
     if(!current(epoch,uid))return;
     const latest=await remote(uid,transport);if(!current(epoch,uid))return;
     await store.sync.refreshConflict(latest);if(!current(epoch,uid))return;
     const fresh=await store.sync.snapshot();if(!current(epoch,uid))return;
     if(!store.sync.sameCopy(expected,fresh)){
       describe(fresh);
       status('Las copias han cambiado. Revisa el resumen antes de confirmar.');return;
     }
     await store.sync.resolveConflict(expected,latest,merge);if(!current(epoch,uid))return;
     displayed=null;$('sync-conflict').hidden=true;
     status('Copias archivadas. Pendiente de comprobación.');
     queued=true;queuedForce=true;
     if(!await pulled()&&current(epoch,uid))status('No se pudo actualizar la vista de hábitos.');
   }catch{
     if(current(epoch,uid))status('No se pudo confirmar la resolución. Revisa la conexión y las copias guardadas.');
   }finally{
     running=false;
     if(queued){const force=queuedForce;queued=false;queuedForce=false;queueMicrotask(()=>run(force));}
   }
 }
 $('sync-accept').addEventListener('click',()=>resolve(false));
 $('sync-merge').addEventListener('click',()=>resolve(true));
 window.addEventListener('offline',()=>{if(CLOUD_ENABLED&&store.owner()&&$('sync-status').textContent.startsWith('Sincronizado'))status(disconnected);});
 window.addEventListener('mpd-owner-lock',()=>{lastChecked=null;displayed=null;$('sync-plan').textContent='';$('sync-merge').disabled=true;trace.clear();$('sync-trace').textContent='Sin actividad';$('sync-version').replaceChildren();$('sync-restore-consent').checked=false;$('sync-review').hidden=true;$('sync-review-summary').textContent='';$('sync-review-consent').checked=false;$('sync-review-accept').disabled=true;$('sync-conflict').hidden=true;$('sync-conflict-summary').textContent='';$('sync-consent').checked=false;$('sync-accept').disabled=true;status('Datos anteriores ocultos. Comprobando cuenta…');retryAt=0;});
 let wakeTimer;
 function wake(){
   clearTimeout(wakeTimer);
   wakeTimer=setTimeout(()=>{if(!document.hidden&&!running)run();},150);
 }
 window.addEventListener('mpd-sync-dirty',()=>{
   record('Cambio local');
   status('Guardado localmente · Pendiente de sincronizar…');
   run();
 });
 for(const event of ['mpd-owner-ready','mpd-imported','online'])window.addEventListener(event,()=>run());
 for(const event of ['pageshow','focus'])window.addEventListener(event,wake);
 document.addEventListener('visibilitychange',wake);
 setInterval(()=>{if(!running&&!document.hidden&&navigator.onLine!==false)run();},12000);
 for(const id of ['sync-retry','sync-versions','sync-restore','sync-review-accept','sync-accept'])$(id).disabled=!CLOUD_ENABLED;
 $('sync-restore').disabled = !CLOUD_ENABLED;
 $('sync-panel').hidden=!CLOUD_ENABLED;
 window.MPDHabitSync={connect:sdk=>{if(CLOUD_ENABLED)client=sdk;run();},run,isRunning:()=>running,enabled:()=>CLOUD_ENABLED};
})();
