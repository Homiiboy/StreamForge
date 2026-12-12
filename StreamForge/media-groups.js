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
    const key=item.kind==='media'&&host&&page?JSON.stringify([page,host,mediaRole(item)]):'solo:'+item.id;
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
