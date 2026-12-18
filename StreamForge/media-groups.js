// UI-only grouping of related direct-media requests (e.g. range requests
// introduced by an updated video player). No URLs are rewritten and every
// original candidate remains selectable/downloadable.
export function mediaResponseInfo(headers=[],status=0) {
  const header=name=>String(headers.find(h=>String(h.name||'').toLowerCase()===name)?.value||'');
  const contentRange=header('content-range');
  const m=contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  const start=m?Number(m[1]):null;
  const end=m?Number(m[2]):null;
  const total=m&&m[3]!=='*'?Number(m[3]):null;
  const partial=Number(status)===206||(m!==null&&total!==null&&end+1<total);
  return {responseStatus:Number(status)||0,partial,contentRange:contentRange.slice(0,100),
    rangeStart:start,rangeTotal:Number.isSafeInteger(total)?total:0};
}

export function candidateQuality(item={}) {
  const h=Number(item.observedHeight||item.probe?.height||0);
  return h>=144&&h<=4320?Math.round(h)+'p':null;
}

export function candidateSize(item={}) {
  const n=Number(item.contentLength||0);
  if(!n||n<0)return '';
  const k=n/1024;
  if(k<1024)return k.toFixed(1)+' KB';
  const m=k/1024;
  return m<1024?m.toFixed(1)+' MB':(m/1024).toFixed(2)+' GB';
}

export function mediaCandidateScore(item={}) {
  // Scores are heuristic and never claim that a candidate is playable.
  const partial=!!item.partial;
  const verified=!!candidateQuality(item);
  const size=Math.max(0,Number(item.contentLength)||0);
  const status=Number(item.responseStatus||0);
  return (item.download?.state==='downloading'||item.download?.state==='complete'?2_000_000:0)
    +(!partial?10_000:0)
    +(verified?2_000:0)
    +(Number(item.observedHeight||item.probe?.height||0)||0)
    +(status===200?400:0)
    +Math.min(300,Math.round(Math.log2(Math.max(1,size))*12))
    +(item.source==='dom'?100:0);
}
export function mediaChoiceLabel(item={},index=0){
  const quality=candidateQuality(item);
  const status=item.partial?'Teilanfrage':item.responseStatus===200?'Antwort 200':'Medium';
  const size=candidateSize(item);
  let name='';
  try{
    const url=new URL(item.url);
    name=decodeURIComponent(url.pathname.split('/').filter(Boolean).pop()||url.hostname).slice(0,35);
  }catch{}
  return [String(index+1)+'.',quality||status,size,name].filter(Boolean).join(' · ');
}

export function isVoePlayerSource(item={}) {
  return [item.pageUrl,item.frameUrl,item.referer,item.title]
    .some(value=>/(?:^|[^a-z0-9])voe(?:\.[a-z]+|[^a-z0-9]|$)/i.test(String(value||'')));
}
function mediaRole(item){
 const mime=String(item.contentType||'').toLowerCase();
 if(mime.startsWith('audio/'))return 'audio';
 try{
  if(/\\.(?:m4a|aac|mp3|wav|opus|ogg)(?:$|\\?)/i.test(new URL(item.url).pathname))return 'audio';
 }catch{}
 return 'video';
}
export function groupMediaCandidates(items=[], selection=new Map()) {
  const groups=[];
  const byKey=new Map();
  for(const item of items){
    // Group only direct media, not DASH or HLS master/variant entries.
    // In one tab, matching page and CDN host means "related requests", not
    // "the same file". Alternatives are preserved for explicit selection.
    const host=String(item.host||'').toLowerCase();
    const page=String(item.pageUrl||'').split('#')[0];
    // VOE may issue requests from multiple CDN hosts for a single playback.
    const source=isVoePlayerSource(item)?'voe-player':host;
    const key=item.kind==='media'&&source&&page?JSON.stringify([page,source,mediaRole(item)]):'solo:'+item.id;
    if(!byKey.has(key)){
      const group={key,candidates:[],selected:item,grouped:false};
      byKey.set(key,group);groups.push(group);
    }
    byKey.get(key).candidates.push(item);
  }
  for(const group of groups){
    if(group.candidates.length<=1)continue;
    group.grouped=true;
    group.candidates.sort((a,b)=>mediaCandidateScore(b)-mediaCandidateScore(a) ||
      (b.lastSeen||0)-(a.lastSeen||0) || String(a.id).localeCompare(String(b.id)));
    group.selected=group.candidates.find(x=>x.id===selection.get(group.key))||group.candidates[0];
  }
  return groups;
}


// The player may issue dozens of HTTP range requests and both HLS variants
// and direct media responses. When a measured, unencrypted HLS master with
// variant options exists for a playback page, present that one verified stream
// instead of cluttering the popup with raw network activity. This is purely a
// display projection: raw candidates, audio and download IDs remain intact.
const ACTIVE_DOWNLOAD_STATES=new Set(['queued','preparing','downloading','muxing','ready','saving']);
function playbackPage(item){
  try{
    const u=new URL(String(item?.pageUrl||''));
    if(!['http:','https:'].includes(u.protocol))return '';
    u.hash='';
    return u.href;
  }catch{return ''}
}
function verifiedHlsMaster(item){
  if(item?.kind!=='hls'||item.probe?.encrypted)return false;
  const p=item.probe||{};
  return (Number.isFinite(Number(p.height))&&Number(p.height)>=144&&
    Array.isArray(p.variantOptions)&&p.variantOptions.length>0) ||
    (isVoePlayerSource(item)&&p.playlistType==='media');
}
function hlsPriority(item){
 const p=item.probe||{};
 const options=Array.isArray(p.variantOptions)?p.variantOptions:[];
 const height=Number(p.height)||0;
 const bandwidth=Number(p.bandwidth)||0;
 const maxRate=Number(options[0]?.bandwidth)||0;
 const active=ACTIVE_DOWNLOAD_STATES.has(item.download?.state)?1:0;
 return active*1e12 + height*1e8 + Math.max(bandwidth,maxRate)*1e0 + (p.playlistType==='master'?1e6:0);
}
export function displayedMediaGroups(items=[],selection=new Map(),{filter='all'}={}){
  // The explicit MEDIA filter remains a recovery path if an unusual player
  // provides a misleading HLS master. Normal view shows one primary source.
  const source=filter==='all'?items:items.filter(i=>i.kind===filter);
  const groups=groupMediaCandidates(source,selection);
  if(filter!=='all')return groups;
  const bestByPage=new Map();
  for(const g of groups){
    const item=g.selected;
    const page=playbackPage(item);
    if(!page||!verifiedHlsMaster(item))continue;
    const existing=bestByPage.get(page);
    if(!existing||hlsPriority(item)>hlsPriority(existing.selected))bestByPage.set(page,g);
  }
  if(!bestByPage.size)return groups;
  return groups.filter(g=>{
    const item=g.selected;
    const page=playbackPage(item);
    if(!page||!bestByPage.has(page))return true;
    if(g===bestByPage.get(page))return true;
    // VOE media playlists must not hide an unrelated provider on the same page.
    const chosen=bestByPage.get(page).selected;
    if(isVoePlayerSource(chosen)&&!isVoePlayerSource(item))return true;
    // Do not conceal a separate transfer already running on the page. These
    // must keep their progress and cancellation controls accessible.
    return g.candidates.some(x=>ACTIVE_DOWNLOAD_STATES.has(x.download?.state));
  });
}
export function displayedVideoCount(items=[]){
 return displayedMediaGroups(items).length;
}
