import {normalizeJellyfinCategory,suggestJellyfinCategory} from './jellyfin-categories.js';
import {JELLYFIN_CATEGORY_PREF_KEY,savedCategory,withCategoryPreference} from './jellyfin-category-preferences.js';
import {verifyLibraryWrite} from './library-access-check.js';
import {discoverSeasons} from './season-discovery.js';
import {directoryHandleStore} from './directory-handle-store.js';
import {normalizeLibraryOptions,LIBRARY_PREF_KEY} from './library-folders.js';
import {jellyfinRelativePath} from './jellyfin-path.js';
import { buildMediaBasename, suggestNaming, validateNaming } from "./naming.js";
import {displayedMediaGroups,displayedVideoCount,candidateQuality,candidateSize,mediaChoiceLabel} from './media-groups.js';
import { RenderGate, isNamingEditor } from "./ui-refresh.js";
import { shouldProbeNow } from "./probe-utils.js";
const libraryStore=directoryHandleStore();
const libraryMode=document.querySelector('#libraryMode');
const libraryPlacement=document.querySelector('#libraryPlacement');
const libraryPick=document.querySelector('#libraryPick');
const libraryTarget=document.querySelector('#libraryTarget');
let librarySelection=normalizeLibraryOptions();
async function updateLibrarySettings(){
  const data=await chrome.storage.local.get(LIBRARY_PREF_KEY);
  librarySelection=normalizeLibraryOptions(data?.[LIBRARY_PREF_KEY]);
  libraryMode.value=librarySelection.mode;
  libraryPlacement.value=librarySelection.placement;
  const selected=await libraryStore.get().catch(()=>null);
  libraryTarget.textContent=selected?.name?`Ausgewählt: ${selected.name}`:'Kein Ordner ausgewählt';
}
async function saveLibrarySelection(){
  librarySelection=normalizeLibraryOptions({mode:libraryMode.value,placement:libraryPlacement.value});
  await chrome.storage.local.set({[LIBRARY_PREF_KEY]:librarySelection});
  seasonFolderSelections.clear();
  seasonSearchResults.clear();
}
libraryMode.addEventListener('change',()=>saveLibrarySelection().catch(error=>alert(String(error?.message||error))));
libraryPlacement.addEventListener('change',()=>saveLibrarySelection().catch(error=>alert(String(error?.message||error))));
libraryPick.addEventListener('click',async()=>{
  if(typeof showDirectoryPicker!=='function'){alert('Der Browser unterstützt keine direkte Ordnerauswahl. Bitte die Downloads-Ordnerautomatik verwenden.');return;}
  try{
    // User gesture is required to obtain write permission.
    const handle=await showDirectoryPicker({mode:'readwrite',id:'streamforge-media-library'});
    await libraryStore.put(handle);
    libraryMode.value='picked';
    await saveLibrarySelection();
    libraryTarget.textContent=`Ausgewählt: ${handle.name}`;
  }catch(error){
    if(error?.name!=='AbortError')alert('Ordnerauswahl fehlgeschlagen: '+String(error?.message||error));
  }
});
document.querySelector('#libraryForget').addEventListener('click',async()=>{
  try {
    await libraryStore.clear();
    libraryMode.value='ask';
    await saveLibrarySelection();
    libraryTarget.textContent='Kein Ordner ausgewählt';
  }catch(error){alert('Ordnerauswahl konnte nicht entfernt werden: '+String(error?.message||error));}
});
const librarySettingsReady=updateLibrarySettings().catch(error=>{
  console.warn('Speichereinstellungen konnten nicht geladen werden:',error);
});
let tabId = null, items = [];
let currentView='media';
const advancedSettings=document.querySelector('#advancedSettings');
chrome.storage.local.get('sf_advanced_open').then(v=>{advancedSettings.open=!!v.sf_advanced_open;}).catch(()=>{});
advancedSettings.addEventListener('toggle',()=>chrome.storage.local.set({sf_advanced_open:advancedSettings.open}).catch(()=>{}));
let historyEntries=[];
let queueSnapshot=null;
const mediaTab=document.querySelector('#viewMedia'),downloadsTab=document.querySelector('#viewDownloads');
const center=document.querySelector('#downloadCenter'),centerStats=document.querySelector('#centerStats');
const activeDownloads=document.querySelector('#activeDownloads'),downloadHistory=document.querySelector('#downloadHistory');
const activeCount=document.querySelector('#activeCount');
const profileSelect=document.querySelector('#performanceProfile');
const queueSummary=document.querySelector('#queueSummary');
const queueControls=document.querySelector('#queueControls');
const queuePause=document.querySelector('#queuePause');
let selectedProfile='balanced';
chrome.storage.local.get('sf_performance_profile').then(data=>{ selectedProfile=['gentle','balanced','fast'].includes(data.sf_performance_profile)?data.sf_performance_profile:'balanced'; profileSelect.value=selectedProfile; }).catch(()=>{});
profileSelect.addEventListener('change',()=>{selectedProfile=profileSelect.value;chrome.storage.local.set({sf_performance_profile:selectedProfile}).catch(()=>{});});
const audioSelections = new Map();
const qualitySelections = new Map();
const selectedMediaRequests = new Map();
const namingSelections = new Map();
const categorySelections = new Map();
// Per-title category preferences outlive both this popup and the page/tab.
let categoryPreferences=Object.create(null);
const categoryPreferencesReady=chrome.storage.local.get(JELLYFIN_CATEGORY_PREF_KEY).then(result=>{
  const stored=result?.[JELLYFIN_CATEGORY_PREF_KEY];
  if(stored&&typeof stored==='object'&&!Array.isArray(stored))categoryPreferences=stored;
}).catch(error=>console.warn('Jellyfin-Kategorien konnten nicht geladen werden:',error));
let categorySaveQueue=Promise.resolve();
function rememberCategory(naming,category){
  categoryPreferences=withCategoryPreference(categoryPreferences,naming,category);
  // A background worker completes the write even after the popup is closed.
  const snapshot={...naming},chosen=category;
  const job=categorySaveQueue.catch(()=>{}).then(async()=>{
    const result=await chrome.runtime.sendMessage({type:'sf_set_jellyfin_category',naming:snapshot,category:chosen});
    if(!result?.ok)throw Error(result?.error||'Kategorie konnte nicht gespeichert werden.');
  });
  categorySaveQueue=job;
  return job;
}
const seasonFolderSelections = new Map();
const seasonSearchResults = new Map();
const subtitleSelections = new Map();
const namingSaveTimers = new Map();
const renderGate = new RenderGate();
// Merke geöffnete Detailbereiche pro Tab und Video, auch wenn die Karten regelmäßig neu gezeichnet werden.
const expandedDetails = new Map();
const detailSelectors = ['.sourceDetails','.trackDetails','.extraNaming','.extraActions'];
function restoreExpandedDetails(article, itemId) {
  for (const selector of detailSelectors) {
    const el=article.querySelector(selector);
    if (!el) continue;
    const key=`${tabId}:${itemId}:${selector}`;
    el.open=expandedDetails.get(key)===true;
    el.addEventListener('toggle',()=>expandedDetails.set(key,el.open));
  }
}

let deferredRenderScheduled = false;
let enrichRunning = false;
const list=document.querySelector('#list'), empty=document.querySelector('#empty'), count=document.querySelector('#count'), filter=document.querySelector('#filter'), template=document.querySelector('#itemTemplate');
const shortKind=k=>k==='hls'?'HLS':k==='dash'?'DASH':'MEDIA';
const fmtSize=n=>{ n=Number(n||0); if(!n)return''; const units=['B','KB','MB','GB']; let i=0; while(n>=1024&&i<units.length-1){n/=1024;i++} return `${n.toFixed(i>1?1:0)} ${units[i]}`; };
const fmtRate=n=>{n=Number(n||0);if(!n)return'';return `${fmtSize(n)}/s`;};
const fmtEta=s=>{s=Math.max(0,Math.round(Number(s||0)));if(!s)return'';const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sec=s%60;if(h)return `${h}:${String(m).padStart(2,'0')}:${String(sec).padStart(2,'0')}`;return `${m}:${String(sec).padStart(2,'0')}`;};
function persistNaming(itemId,naming){
  namingSelections.set(itemId,{...naming});
  const old=namingSaveTimers.get(itemId); if(old)clearTimeout(old);
  namingSaveTimers.set(itemId,setTimeout(()=>{namingSaveTimers.delete(itemId);chrome.runtime.sendMessage({type:'sf_set_naming',tabId,id:itemId,naming}).catch(()=>{});},250));
}
function filenamePreviewText(naming){
  const checked=validateNaming(naming);
  return checked.ok?buildMediaBasename(checked.value):`⚠ ${checked.error}`;
}
async function getCurrentTab(){ const [tab]=await chrome.tabs.query({active:true,currentWindow:true}); return tab; }
function requestRender(){
  if(renderGate.requestRender()) render();
}
function flushDeferredRender(){
  if(deferredRenderScheduled)return;
  deferredRenderScheduled=true;
  setTimeout(()=>{
    deferredRenderScheduled=false;
    if(isNamingEditor(document.activeElement)){renderGate.beginEdit();return;}
    if(renderGate.endEdit()) render();
  },0);
}
async function load({forceProbe=false}={}){ await categoryPreferencesReady; const tab=await getCurrentTab(); tabId=tab?.id??null; if(!Number.isInteger(tabId))return; const result=await chrome.runtime.sendMessage({type:'sf_get',tabId}); items=result?.items||[]; requestRender(); renderDownloadCenter(); refreshQueueSummary().catch(()=>{}); if(currentView==='media')enrichVisible({force:forceProbe}); }
async function refreshQueueSummary(){
  // The legacy 1.6.5 downloader has no persistent queue. Ignore stale
  // sf_queue_v170 data left by 1.7/1.8 installations.
  queueSnapshot=null;
  queueSummary.hidden=true;
  queueControls.hidden=true;
  renderDownloadCenter();
}
const runningStates=new Set(['preparing','downloading','muxing','ready','saving']);
function setView(view){
  currentView=view==='downloads'?'downloads':'media';
  mediaTab.classList.toggle('active',currentView==='media');
  downloadsTab.classList.toggle('active',currentView==='downloads');
  mediaTab.setAttribute('aria-pressed',String(currentView==='media'));
  downloadsTab.setAttribute('aria-pressed',String(currentView==='downloads'));
  center.hidden=currentView!=='downloads';
  list.hidden=currentView==='downloads';
  empty.hidden=currentView==='downloads';
  document.querySelector('.toolbar').hidden=currentView==='downloads';
  if(currentView==='downloads')refreshHistory().catch(()=>{});
  else requestRender();
}
mediaTab.addEventListener('click',()=>setView('media'));
downloadsTab.addEventListener('click',()=>setView('downloads'));
async function refreshHistory(){
  const r=await chrome.runtime.sendMessage({type:'sf_history_get'});
  if(r?.ok) historyEntries=Array.isArray(r.entries)?r.entries:[];
  renderDownloadCenter();
}
document.querySelector('#historyClear').addEventListener('click',async()=>{
  const r=await chrome.runtime.sendMessage({type:'sf_history_clear'});
  if(r?.ok){historyEntries=[];renderDownloadCenter();}
  else alert(r?.error||'Verlauf konnte nicht gelöscht werden.');
});
function friendlyStatus(state){return ({queued:'Wartet',preparing:'Video wird vorbereitet',downloading:'Wird heruntergeladen',muxing:'Video wird zusammengesetzt',ready:'Fast fertig',saving:'Wird gespeichert',complete:'Fertig',error:'Fehler',export_error:'Speichern fehlgeschlagen',cancelled:'Abgebrochen'})[state]||state||'Unbekannt';}
function centerRow(title,sub,status,progress=null){
  const div=document.createElement('article');div.className='centerEntry';
  const header=document.createElement('div');header.className='entryTitle';
  const name=document.createElement('strong');name.textContent=title;
  const label=document.createElement('span');label.className='entryState';label.textContent=status;
  header.append(name,label);div.appendChild(header);
  const description=document.createElement('p');description.textContent=sub;div.appendChild(description);
  if(progress!==null){
    const track=document.createElement('div');track.className='centerProgress';
    const bar=document.createElement('div');bar.style.width=Math.max(0,Math.min(100,Number(progress)||0))+'%';
    track.appendChild(bar);div.appendChild(track);
  }
  return div;
}
function renderDownloadCenter(){
  const order=[];
  const running=items.filter(x=>runningStates.has(x.download?.state)).sort((a,b)=>{
    const ia=order.indexOf(`${tabId}:${a.id}`),ib=order.indexOf(`${tabId}:${b.id}`);
    const rank=x=>x<0?-1:x;
    return rank(ia)-rank(ib);
  });
  activeCount.textContent=String(running.length);
  centerStats.textContent=`${running.length} aktiv · ${historyEntries.length} im Verlauf`;
  if(currentView!=='downloads')return;
  activeDownloads.textContent='';
  for(const item of running){
    const d=item.download||{};
    const details=[d.message||d.state,d.speedBps?fmtRate(d.speedBps):'',d.etaSeconds?'ETA '+fmtEta(d.etaSeconds):''].filter(Boolean).join(' · ');
    const entry=centerRow(item.title||'Medienstream',details,friendlyStatus(d.state), d.downloadProgress??d.progress??0);
    activeDownloads.appendChild(entry);
  }
  if(!running.length)activeDownloads.appendChild(centerRow('Keine aktiven Downloads','Neue Downloads in der Medienansicht starten','Bereit'));
  downloadHistory.textContent='';
  for(const h of historyEntries.slice(0,60)){
    const when=new Date(h.time).toLocaleString('de-DE');
    downloadHistory.appendChild(centerRow(h.title||'Medienstream',when+(h.message?' · '+h.message:''),friendlyStatus(h.state)));
  }
  if(!historyEntries.length)downloadHistory.appendChild(centerRow('Noch kein Verlauf','Abgeschlossene und fehlgeschlagene Downloads erscheinen hier','Leer'));
}
function qualityText(item){
 const p=item.probe||null,quality=candidateQuality(item);
 if(item.kind==='media'){
  if(quality)return quality+(item.partial?' · Teilabruf':'');
  if(item.partial)return 'Teilabruf'+(candidateSize(item)?' · '+candidateSize(item):'');
 }
 if(p?.summary)return p.summary;
 if(p?.height)return `${p.height}p`;
 if(p?.contentLength)return fmtSize(p.contentLength);
 if(p&&item.kind==='hls')return p.playlistType==='media'?'HLS · bereit':'HLS · analysiert';
 if(p&&item.kind==='dash')return 'DASH · analysiert';
 if(p&&item.kind==='media')return 'Medium · bereit';
 if(['queued','preparing','downloading','muxing','saving'].includes(item.download?.state))return `${shortKind(item.kind)} · aktiv`;
 if(item.probeError)return 'Analysefehler';
 return 'Analysiere …';
}
function diagnosticEntries(item){
  const out=[];
  if(item.probeDiagnostic) out.push(item.probeDiagnostic);
  else if(item.probeError) out.push({code:'PROBE_FAILED',title:'Manifest-Analyse fehlgeschlagen',text:item.probeError});
  for(const d of (item.download?.diagnostics||[])) out.push(d);
  const seen=new Set();
  return out.filter(d=>{const k=`${d.code||''}|${d.title||''}|${d.text||''}|${d.label||''}`;if(seen.has(k))return false;seen.add(k);return true;}).slice(0,6);
}
function fillDiagnostics(box, entries){
  box.textContent='';
  for(const d of entries){
    const e=document.createElement('div');e.className='diagEntry';
    const title=document.createElement('span');title.className='diagTitle';title.textContent=d.title||d.label||'Diagnose';e.appendChild(title);
    if(d.code){const code=document.createElement('span');code.className='diagCode';code.textContent=d.code;e.appendChild(code);}
    if(d.text){const text=document.createElement('span');text.className='diagText';text.textContent=d.text;e.appendChild(text);}
    if(d.suggestion){const sug=document.createElement('span');sug.className='diagSuggestion';sug.textContent=`Hinweis: ${d.suggestion}`;e.appendChild(sug);}
    if(d.when||d.at){const t=document.createElement('span');t.className='diagTime';t.textContent=new Date(d.when||d.at).toLocaleTimeString();e.appendChild(t);}
    box.appendChild(e);
  }
}
function render(){
  if(currentView==='downloads'){renderDownloadCenter();return;}
  const wanted=filter.value;
  const groups=displayedMediaGroups(items,selectedMediaRequests,{filter:wanted});
  list.textContent='';empty.style.display=groups.length?'none':'block';count.textContent=String(displayedVideoCount(items));
  for(const group of groups){
    const item=group.selected;
    const node=template.content.cloneNode(true); const article=node.querySelector('.item'); article.dataset.itemId=item.id; restoreExpandedDetails(article,item.id); const img=node.querySelector('.preview'), fallback=node.querySelector('.previewFallback');
    if(group.grouped){
      const panel=document.createElement('div');panel.className='mediaRequestGroup';
      const label=document.createElement('label');
      label.textContent=group.candidates.length+' Medienanfragen dieses Players – Stream auswählen';
      const picker=document.createElement('select');picker.className='mediaRequestSelect';
      picker.setAttribute('aria-label','Zusammengehörige Medienanfragen auswählen');
      group.candidates.forEach((candidate,index)=>{
        const option=document.createElement('option');
        option.value=candidate.id;option.textContent=mediaChoiceLabel(candidate,index);
        picker.appendChild(option);
      });
      picker.value=item.id;
      picker.addEventListener('change',()=>{
        selectedMediaRequests.set(group.key,picker.value);requestRender();
      });
      label.appendChild(picker);panel.appendChild(label);
      const note=document.createElement('p');note.className='mediaRequestHint';
      note.textContent='Zusammengehörige Anfragen sind gruppiert, aber keine wurde gelöscht. Bei Bedarf hier einen anderen Stream wählen.';
      panel.appendChild(note);
      article.querySelector('.sourceDetails')?.before(panel);
    }
    if(item.partial){
      const notice=document.createElement('p');notice.className='mediaRequestWarning';
      notice.textContent='Nur HTTP-Teilantwort erkannt. Die angezeigte Größe ist nicht die vollständige Videogröße. Bitte die Quelle vor dem Download prüfen.';
      article.querySelector('.sourceDetails')?.before(notice);
    }
    if(item.previewUrl){ img.src=item.previewUrl; img.style.display='block'; fallback.style.display='none'; img.addEventListener('error',()=>{img.style.display='none';fallback.style.display='grid';},{once:true}); }
    else {img.style.display='none';fallback.style.display='grid';}
    node.querySelector('.qualityBadge').textContent=qualityText(item); node.querySelector('.kind').textContent=shortKind(item.kind); const ctx=item.download?.requestContext||item.probe?.requestContext; const cb=node.querySelector('.contextBadge'); if(ctx?.active||ctx?.flags?.length){cb.textContent='Browser-Kontext ✓';cb.title=(ctx.flags||[]).join(' · ');} else cb.hidden=true; node.querySelector('.hits').textContent=item.hits>1?`${item.hits}× erkannt`:'';
    node.querySelector('.security').textContent=item.probe?.encrypted?'geschützt':''; node.querySelector('.title').textContent=item.title||'Medienstream'; node.querySelector('.host').textContent=item.host||''; node.querySelector('.url').textContent=item.url; node.querySelector('.url').title=item.url;
    const qualityRow=node.querySelector('.qualityRow'), qualitySelect=node.querySelector('.qualitySelect'); const variants=item.probe?.variantOptions||[];
    const audioRow=node.querySelector('.audioRow'), audioSelect=node.querySelector('.audioSelect');
    const variantLabel=v=>[v.height?`${v.height}p`:(v.width?`${v.width}px`:''),v.bandwidth?`${(v.bandwidth/1_000_000).toFixed(v.bandwidth>=10_000_000?0:1)} Mbps`:'',v.frameRate?`${v.frameRate} fps`:''].filter(Boolean).join(' · ')||'Variante';
    const fillAudio=(selectedVariant='')=>{
      const chosen=variants.find(v=>(v.uri||v.id)===selectedVariant)||variants[0]||null;
      const all=item.probe?.allAudioTracks||item.probe?.audioTracks||[];
      const tracks=chosen?.audioGroup?all.filter(t=>t.groupId===chosen.audioGroup):all;
      audioSelect.textContent='';
      if((item.kind==='hls'||item.kind==='dash')&&tracks.length){ audioRow.hidden=false; for(const t of tracks){const o=document.createElement('option');o.value=t.key;o.textContent=[t.language||t.name,t.name&&t.name!==t.language?t.name:'',t.channels?t.channels+' ch':'',t.isDefault?'Standard':''].filter(Boolean).join(' · ');audioSelect.appendChild(o);} const remembered=audioSelections.get(item.id); const def=tracks.find(x=>x.isDefault)?.key||tracks[0]?.key||''; audioSelect.value=(remembered&&tracks.some(x=>x.key===remembered))?remembered:def; audioSelections.set(item.id,audioSelect.value); }
      else { audioRow.hidden=true; audioSelections.delete(item.id); }
    };
    if((item.kind==='hls'||item.kind==='dash')&&variants.length>1){ qualityRow.hidden=false; for(const v of variants){const o=document.createElement('option');o.value=v.uri||v.id;o.textContent=variantLabel(v);qualitySelect.appendChild(o);} const remembered=qualitySelections.get(item.id); const def=(variants[0]?.uri||variants[0]?.id||''); qualitySelect.value=(remembered&&variants.some(v=>(v.uri||v.id)===remembered))?remembered:def; qualitySelections.set(item.id,qualitySelect.value); node.querySelector('.qualityBadge').textContent=variantLabel(variants.find(v=>(v.uri||v.id)===qualitySelect.value)||variants[0]); qualitySelect.addEventListener('change',()=>{qualitySelections.set(item.id,qualitySelect.value);node.querySelector('.qualityBadge').textContent=variantLabel(variants.find(v=>v.uri===qualitySelect.value)||variants[0]);fillAudio(qualitySelect.value);}); fillAudio(qualitySelect.value); }
    else { const only=variants[0]?.uri||variants[0]?.id||''; if(only)qualitySelections.set(item.id,only); fillAudio(only); }
    audioSelect.addEventListener('change',()=>audioSelections.set(item.id,audioSelect.value));
    const subtitleRow=node.querySelector('.subtitleRow'),subtitleSelect=node.querySelector('.subtitleSelect');
    const availableSubtitles=(item.probe?.subtitleTracks||[]).filter(t=>t.uri);
    const currentVariant=()=>variants.find(v=>(v.uri||v.id)===(qualitySelections.get(item.id)||''))||variants[0]||null;
    const refreshSubtitles=()=>{
      const group=currentVariant()?.subtitleGroup||'';
      const tracks=group?availableSubtitles.filter(t=>t.groupId===group):availableSubtitles;
      subtitleRow.hidden=tracks.length===0;
      subtitleSelect.textContent='';
      for(const track of tracks) {
        const opt=document.createElement('option');opt.value=track.uri;
        opt.textContent=[track.language||track.name,track.name!==track.language?track.name:'',track.isDefault?'Standard':''].filter(Boolean).join(' · ');
        subtitleSelect.appendChild(opt);
      }
      const remembered=subtitleSelections.get(item.id);
      subtitleSelect.value=(remembered&&tracks.some(t=>t.uri===remembered))?remembered:tracks.find(t=>t.isDefault)?.uri||tracks[0]?.uri||'';
      if(subtitleSelect.value)subtitleSelections.set(item.id,subtitleSelect.value);
      node.querySelector('.subtitleDownload').hidden=!/\.vtt(?:$|[?#])/i.test(subtitleSelect.value||'');
      node.querySelector('.subtitleSrt').hidden=!/\.(?:m3u8|vtt)(?:$|[?#])/i.test(subtitleSelect.value||'');
    };
    refreshSubtitles();
    qualitySelect.addEventListener('change',refreshSubtitles);
    subtitleSelect.addEventListener('change',()=>subtitleSelections.set(item.id,subtitleSelect.value));
    node.querySelector('.subtitleSrt').addEventListener('click',async e=>{
      const checked=validateNaming(readNaming());
      if(!checked.ok){alert('Bitte zuerst die Dateibenennung vervollständigen.');return;}
      const r=await chrome.runtime.sendMessage({type:'sf_subtitle_srt',url:subtitleSelect.value,filename:buildMediaBasename(checked.value)});
      if(!r?.ok)alert(r?.error||'SRT-Export fehlgeschlagen');
    });
    node.querySelector('.subtitleDownload').addEventListener('click',async e=>{
      const url=subtitleSelect.value;
      if(!/\.vtt(?:$|[?#])/i.test(url))return;
      const checked=validateNaming(readNaming());
      if(!checked.ok){alert('Bitte zuerst die Dateibenennung vervollständigen.');return;}
      const filename=buildMediaBasename(checked.value);
      const result=await chrome.runtime.sendMessage({type:'sf_subtitle_download',candidate:item,url,filename});
      if(!result?.ok)alert(result?.error||'Untertitel konnte nicht gespeichert werden.');
    });
    node.querySelector('.subtitleCopy').addEventListener('click',async e=>{
      if(!subtitleSelect.value)return;
      await navigator.clipboard.writeText(subtitleSelect.value);
      const b=e.currentTarget;b.textContent='Kopiert';setTimeout(()=>b.textContent='Link kopieren',1200);
    });
    const mediaType=node.querySelector('.mediaType'), nameTitle=node.querySelector('.nameTitle'), nameYear=node.querySelector('.nameYear'), nameSeason=node.querySelector('.nameSeason'), nameEpisode=node.querySelector('.nameEpisode'), movieNaming=node.querySelector('.movieNaming'), seriesNaming=node.querySelector('.seriesNaming'), filenamePreview=node.querySelector('.filenamePreview');
    const initialNaming={...(namingSelections.get(item.id)||item.naming||suggestNaming({mediaMeta:item.mediaMeta||{},title:item.title||''}))};
    namingSelections.set(item.id,initialNaming);
    mediaType.value=initialNaming.type==='series'?'series':'movie'; nameTitle.value=initialNaming.title||''; nameYear.value=initialNaming.year||''; nameSeason.value=initialNaming.season??''; nameEpisode.value=initialNaming.episode??'';
    const categoryRow=node.querySelector('.jellyfinCategoryRow'),categorySelect=node.querySelector('.jellyfinCategory');
    categorySelect.value=categorySelections.get(item.id)||savedCategory(categoryPreferences,initialNaming)||suggestJellyfinCategory(initialNaming,item.mediaMeta||{});
    categorySelect.addEventListener('change',()=>{
      categorySelections.set(item.id,categorySelect.value);
      rememberCategory(readNaming(),categorySelect.value).catch(error=>alert('Jellyfin-Zielordner konnte nicht dauerhaft gespeichert werden: '+String(error?.message||error)));
      selectedSeasonFolder='';
      seasonFolderSelections.delete(item.id);
      seasonSearchResults.delete(item.id);
      foundSeasons.hidden=true;
      seasonHint.textContent='Kategorie geändert. Staffelordner bei Bedarf neu suchen.';
    });
    const seasonBox=node.querySelector('.seasonDiscovery');
    const scanSeasons=node.querySelector('.seasonScan');
    const foundSeasons=node.querySelector('.seasonFound');
    const seasonHint=node.querySelector('.seasonHint');
    let selectedSeasonFolder=seasonFolderSelections.get(item.id)||'';
    const previousSeasons=seasonSearchResults.get(item.id);
    if(previousSeasons){
      const placeholder=document.createElement('option');
      placeholder.value='';placeholder.textContent='Staffel auswählen …';
      foundSeasons.appendChild(placeholder);
      for(const season of previousSeasons){
        const opt=document.createElement('option');
        opt.value=season.name;opt.dataset.season=String(season.number);
        opt.textContent=season.name+' (Staffel '+season.number+')';
        foundSeasons.appendChild(opt);
      }
      foundSeasons.hidden=previousSeasons.length===0;
      if(selectedSeasonFolder && previousSeasons.some(x=>x.name===selectedSeasonFolder))
        foundSeasons.value=selectedSeasonFolder;
      seasonHint.textContent=previousSeasons.length
        ?previousSeasons.length+' vorhandene Staffelordner gefunden.'
        :'Keine Staffelordner gefunden. Staffelnummer selbst eingeben.';
    }
    if(selectedSeasonFolder)seasonHint.textContent='Ausgewählter Ordner: '+selectedSeasonFolder;
    const readNaming=()=>({type:mediaType.value==='series'?'series':'movie',title:nameTitle.value.trim(),year:nameYear.value.trim(),season:nameSeason.value,episode:nameEpisode.value});
    const updateSeasonVisibility=()=>{
      seasonBox.hidden=mediaType.value!=='series';
      categoryRow.hidden=librarySelection.mode!=='picked'||librarySelection.placement!=='library';
      scanSeasons.disabled=librarySelection.mode!=='picked';
      scanSeasons.title=scanSeasons.disabled?'Bitte oben „Ausgewählten Medienordner verwenden“ einstellen.':'Vorhandene Staffelordner lesen';
    };
    updateSeasonVisibility();
    scanSeasons.addEventListener('click',async()=>{
      scanSeasons.disabled=true;
      seasonHint.textContent='Suche vorhandene Staffelordner …';
      try{
        const root=await libraryStore.get();
        if(!root)throw Error('Bitte zuerst einen Medienordner auswählen.');
        const seasons=await discoverSeasons(root,{placement:librarySelection.placement,title:nameTitle.value.trim(),category:categorySelect.value});
        seasonSearchResults.set(item.id,seasons);
        seasonHint.textContent=seasons.length
          ?seasons.length+' vorhandene Staffelordner gefunden.'
          :'Keine Staffelordner gefunden. Gesucht wird in '+categorySelect.value+'/Serienname/Season XX.';
      }catch(error){
        seasonSearchResults.delete(item.id);
        foundSeasons.hidden=true;
        seasonHint.textContent=String(error?.message||error);
      }finally{updateSeasonVisibility();requestRender();}
    });
    foundSeasons.addEventListener('change',()=>{
      const option=foundSeasons.selectedOptions[0];
      if(!option?.value)return;
      selectedSeasonFolder=option.value;
      seasonFolderSelections.set(item.id,selectedSeasonFolder);
      nameSeason.value=option.dataset.season;
      refreshNaming();
    });
    nameSeason.addEventListener('input',()=>{
      selectedSeasonFolder='';
      seasonFolderSelections.delete(item.id);
      foundSeasons.value='';
    });
    nameTitle.addEventListener('input',()=>{
      selectedSeasonFolder='';
      seasonFolderSelections.delete(item.id);
      foundSeasons.hidden=true;
      foundSeasons.textContent='';
      seasonSearchResults.delete(item.id);
    });
    mediaType.addEventListener('change',()=>{
      categorySelections.delete(item.id);
      selectedSeasonFolder='';seasonFolderSelections.delete(item.id);
    });
    const refreshNaming=({save=true}={})=>{
      const naming=readNaming(); const isSeries=naming.type==='series'; movieNaming.hidden=isSeries; seriesNaming.hidden=!isSeries;
      if(!categorySelections.has(item.id))categorySelect.value=savedCategory(categoryPreferences,naming)||suggestJellyfinCategory(naming,item.mediaMeta||{});
      categorySelect.value=normalizeJellyfinCategory(categorySelect.value,naming); updateSeasonVisibility();
      const checked=validateNaming(naming); filenamePreview.dataset.valid=checked.ok?'true':'false'; filenamePreview.textContent=checked.ok?`Dateiname: ${buildMediaBasename(checked.value)}`:`Dateiname: ${filenamePreviewText(naming)}`;
      if(save)persistNaming(item.id,naming); else namingSelections.set(item.id,naming);
    };
    for(const el of [mediaType,nameTitle,nameYear,nameSeason,nameEpisode]){el.addEventListener(el===mediaType?'change':'input',()=>refreshNaming());}
    refreshNaming({save:false});
    node.querySelector('.jellyfinCopy').addEventListener('click',async e=>{
      const check=validateNaming(readNaming());
      if(!check.ok){alert(check.error);return;}
      await navigator.clipboard.writeText(jellyfinRelativePath(check.value));
      const button=e.currentTarget;button.textContent='Kopiert';
      setTimeout(()=>button.textContent='Jellyfin-Pfad kopieren',1400);
    });
    const status=node.querySelector('.downloadStatus'), fill=node.querySelector('.progressFill'), progressText=node.querySelector('.progressText');
    const transferStats=node.querySelector('.transferStats'), networkStat=node.querySelector('.networkStat'), muxStat=node.querySelector('.muxStat');
    const entries=diagnosticEntries(item); const details=node.querySelector('.detailsToggle'), diagBox=node.querySelector('.diagnostics');
    const state=item.download?.state || (item.probeError?'warning':''); const dl=item.download||{};
    if(state){
      status.hidden=false; status.dataset.state=state;
      const visualProgress=state==='muxing'&&dl.muxProgress!==undefined?dl.muxProgress:(dl.downloadProgress!==undefined&&['downloading','ready','saving'].includes(state)?dl.downloadProgress:dl.progress);
      fill.style.width=`${Math.max(0,Math.min(100,Number(visualProgress||0)))}%`; progressText.textContent=(state==='preparing' && (!dl.message||dl.message==='HLS wird vorbereitet …'||dl.message==='DASH wird vorbereitet …'))?'Video wird vorbereitet. Falls dies länger dauert, unter „Details anzeigen“ nach Hinweisen suchen.':(dl.message||item.probeError||friendlyStatus(state)); progressText.title=progressText.textContent;
      const networkBits=[]; if(dl.speedBps>0)networkBits.push(`Netzwerk ↓ ${fmtRate(dl.speedBps)}`); if(dl.segmentDone>0&&dl.segmentTotal>0)networkBits.push(`Download ${dl.segmentDone}/${dl.segmentTotal} Seg.`); if(dl.etaSeconds>0)networkBits.push(`ETA ${fmtEta(dl.etaSeconds)}`); else if(dl.etaPending&&state==='downloading')networkBits.push('ETA wird berechnet …'); if(dl.concurrency>0)networkBits.push(`Parallelität ${dl.concurrency}`); if(dl.activeRequests>0||dl.queuedRequests>0)networkBits.push(`${dl.activeRequests||0} aktiv${dl.queuedRequests>0?` · ${dl.queuedRequests} wartend`:''}`); if(dl.retries>0)networkBits.push(`${dl.retries} Retry${dl.retries===1?'':'s'}`); if(dl.exportBytes>0&&['ready','saving','export_error','complete'].includes(state))networkBits.push(`Fertige Datei ${fmtSize(dl.exportBytes)}`);
      const muxBits=[]; if(dl.phase==='streaming_mux'){muxBits.push(`Muxing ${Math.round(dl.muxProgress||0)}%${dl.muxSegmentTotal>0?` · ${dl.muxSegmentDone||0}/${dl.muxSegmentTotal} Seg.`:''}`);if(dl.bufferCapacity>0)muxBits.push(`Puffer ${dl.bufferPairs||0}/${dl.bufferCapacity}${dl.bufferedBytes>0?` · ${fmtSize(dl.bufferedBytes)}${dl.bufferMaxBytes>0?`/${fmtSize(dl.bufferMaxBytes)}`:''}`:''}`);} else if(state==='muxing'||dl.phase==='muxing')muxBits.push(`Muxing: ${Math.round(dl.muxProgress||0)}%`); if(dl.bottleneck)muxBits.push(`Engpass: ${dl.bottleneck}`);
      if(networkBits.length||muxBits.length){transferStats.hidden=false;networkStat.textContent=networkBits.join(' · ');networkStat.hidden=!networkBits.length;muxStat.textContent=muxBits.join(' · ');muxStat.hidden=!muxBits.length;}
    }
    if(entries.length){ details.hidden=false; fillDiagnostics(diagBox,entries); details.addEventListener('click',()=>{diagBox.hidden=!diagBox.hidden;details.textContent=diagBox.hidden?'Details anzeigen':'Details ausblenden';}); }
    const downloadButton=node.querySelector('.download');
    if(['queued','preparing','downloading','muxing','ready','saving'].includes(item.download?.state)){
      downloadButton.disabled=true;
      if(item.download?.state==='queued') downloadButton.textContent='Alter Warteschlangenauftrag';
       else if(item.download?.state==='saving') downloadButton.textContent='Speichern …';
      else if(item.download?.state==='ready') downloadButton.textContent='Fertig …';
      else if(item.download?.state==='preparing') downloadButton.textContent='Video wird vorbereitet …';
      else if(item.download?.state==='muxing') downloadButton.textContent=`Muxxt ${Math.round(item.download?.muxProgress??item.download?.progress??0)}%`;
      else downloadButton.textContent=`Lädt ${Math.round(item.download?.downloadProgress??item.download?.progress??0)}%`;
    }
    else if(item.download?.state==='export_error'&&item.download?.exportRetryAvailable) downloadButton.textContent='Speichern erneut versuchen';
    else if(item.download?.state==='complete') downloadButton.textContent='Erneut herunterladen';
    downloadButton.addEventListener('click',async e=>{
      const b=e.currentTarget,old=b.textContent;
      if(item.download?.state==='export_error'&&item.download?.exportRetryAvailable&&item.download?.exportJobId){
        b.disabled=true;b.textContent='Speichern …';
        const r=await chrome.runtime.sendMessage({type:'sf_retry_export',jobId:item.download.exportJobId,tabId,candidateId:item.id});
        if(!r?.ok){alert(`Speichern konnte nicht erneut gestartet werden:\n${r?.error||'Unbekannter Fehler'}`);b.disabled=false;b.textContent=old;}
        else {b.textContent='Speichern …';setTimeout(load,250);}
        return;
      }
      // Chrome popup initialization is async. Read the stored mode before
      // sending a job so a fast click cannot accidentally inherit "ask".
      await librarySettingsReady;
      const naming=readNaming(); const namingCheck=validateNaming(naming); if(!namingCheck.ok){alert(`Dateiname unvollständig:\n${namingCheck.error}`);return;} persistNaming(item.id,namingCheck.value);
      // A user may rename the title after selecting a category. Associate
      // the choice with the final title before starting the download.
      if(categorySelections.has(item.id)){
        try{await rememberCategory(namingCheck.value,categorySelect.value);}
        catch(error){alert('Jellyfin-Zielordner konnte nicht gespeichert werden: '+String(error?.message||error));return;}
      }
      b.disabled=true;b.textContent=item.kind==='media'?'Speichern …':item.kind==='hls'?'HLS startet …':item.kind==='dash'?'DASH startet …':'Prüfe …';
      if(librarySelection.mode==='picked' && !(await libraryStore.get().catch(()=>null))){
        alert('Bitte zuerst über „Medienordner auswählen“ ein Zielverzeichnis festlegen.');b.disabled=false;b.textContent=old;return;
      }
      let handleKey='';
      try{
        if(librarySelection.mode==='picked'){
          const handle=await libraryStore.get();
          if(!handle)throw Error('Bitte Medienordner erneut auswählen.');
          if(typeof handle.queryPermission==='function'&&await handle.queryPermission({mode:'readwrite'})!=='granted'){
            if(typeof handle.requestPermission!=='function'||await handle.requestPermission({mode:'readwrite'})!=='granted')throw Error('Schreibzugriff auf den ausgewählten Ordner wurde nicht erteilt.');
          }
          await verifyLibraryWrite(handle,{id:crypto.randomUUID()});
          handleKey='job-'+crypto.randomUUID();
          await libraryStore.put(handle,handleKey);
        }
      }catch(error){
        alert('Ordnerauswahl konnte nicht gespeichert werden: '+String(error?.message||error));
        b.disabled=false;b.textContent=old;return;
      }
      const candidateForDownload={...item,naming:namingCheck.value,library:{...librarySelection,handleKey,seasonFolder:selectedSeasonFolder,category:categorySelect.value},selectedVariant:qualitySelections.get(item.id)||'',selectedAudio:audioSelections.get(item.id)||''};
      let r;
      try{r=await chrome.runtime.sendMessage({type:'sf_download',tabId,candidate:candidateForDownload,performanceProfile:selectedProfile});}
      catch(error){r={ok:false,error:String(error?.message||error)};}
      if(!r?.ok&&handleKey)await libraryStore.clear(handleKey).catch(()=>{});
      if(!r?.ok){ alert(`Download konnte nicht gestartet werden:\n${r?.error||'Unbekannter Fehler'}`); b.disabled=false;b.textContent=old; }
      else if(r.mode==='browser-hls'||r.mode==='browser-dash'||r.mode==='browser-direct-library'){ b.textContent='Lädt 0%'; setTimeout(load,250); }
      else { b.textContent='Gestartet'; setTimeout(()=>{b.disabled=false;b.textContent=old},1600); }
    });
    node.querySelector('.open').addEventListener('click',async()=>{ const r=await chrome.runtime.sendMessage({type:'sf_open',candidate:item}); if(!r?.ok){await navigator.clipboard.writeText(item.url);alert('StreamForge konnte nicht geöffnet werden. Die URL wurde kopiert.');} });
    node.querySelector('.copy').addEventListener('click',async e=>{await navigator.clipboard.writeText(item.url);const b=e.currentTarget,old=b.textContent;b.textContent='Kopiert';setTimeout(()=>b.textContent=old,900)});
    node.querySelector('.remove').addEventListener('click',async()=>{await chrome.runtime.sendMessage({type:'sf_remove',tabId,id:item.id});for(const selector of detailSelectors)expandedDetails.delete(`${tabId}:${item.id}:${selector}`);await load()}); list.appendChild(node);
  }
}
async function enrichVisible({force=false}={}){
  if(enrichRunning)return;
  enrichRunning=true;
  let changed=false;
  try{
    const now=Date.now();
    const activeDownload=items.some(x=>['preparing','downloading','muxing','saving'].includes(x.download?.state));
    if(activeDownload)return;
    const readyPages=new Set(items.filter(x=>x.kind==='hls'&&!x.probe?.encrypted&&
      ((Number(x.probe?.height)>=144&&x.probe?.variantOptions?.length>0) ||
       (x.probe?.playlistType==='media'&&/voe/i.test([x.pageUrl,x.frameUrl,x.title].join(' ')))))
      .map(x=>x.pageUrl));
    // Analyze HLS/DASH manifests only: video/mp4 response data needs no network probe.
    // Prefer likely master playlists and cap a pass to four URLs.
    const pending=items.filter(x=>['hls','dash'].includes(x.kind)&&!readyPages.has(x.pageUrl)&&
      (force?!x.probe:shouldProbeNow(x,now)))
      .sort((a,b)=>{
        const weight=x=>/master|index|playlist/i.test(x.url||'')?2:0;
        return weight(b)-weight(a)||(b.lastSeen||0)-(a.lastSeen||0);
      }).slice(0,4);
    let cursor=0;
    const workers=Array.from({length:Math.min(2,pending.length)},async()=>{
      while(cursor<pending.length){
        const item=pending[cursor++];
        try{
          const r=await chrome.runtime.sendMessage({type:'sf_probe',tabId,candidate:item,mode:'quick'});
          if(r?.ok&&r.probe){item.probe=r.probe;item.probeError='';item.probeDiagnostic=null;item.probeRetryAfter=0;changed=true;}
          else if(r?.error){item.probeError=r.error;item.probeDiagnostic=r.diagnostic||{code:'PROBE_FAILED',title:'Manifest-Analyse fehlgeschlagen',text:r.error};item.probeRetryAfter=Date.now()+60_000;changed=true;}
        }catch(err){
          item.probeError=String(err?.message||err);item.probeRetryAfter=Date.now()+60_000;changed=true;
        }
      }
    });
    await Promise.all(workers);
  }finally{enrichRunning=false;if(changed)requestRender();}
}

list.addEventListener('focusin',e=>{
  if(isNamingEditor(e.target)) renderGate.beginEdit();
});
list.addEventListener('focusout',e=>{
  if(isNamingEditor(e.target)) flushDeferredRender();
});
setInterval(()=>load().catch(()=>{}),1200);
setInterval(()=>{if(currentView==='downloads')refreshHistory().catch(()=>{});},4000);
document.querySelector('#clear').addEventListener('click',async()=>{if(!Number.isInteger(tabId))return;await chrome.runtime.sendMessage({type:'sf_clear',tabId});await load()});document.querySelector('#refresh').addEventListener('click',()=>load({forceProbe:true}));filter.addEventListener('change',render);load();
