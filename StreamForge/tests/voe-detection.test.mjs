import assert from 'node:assert/strict';
import {classifyCandidate,isMediaSegmentUrl} from '../media.js';
import {groupMediaCandidates,displayedMediaGroups,displayedVideoCount,isVoePlayerSource} from '../media-groups.js';
import {readFileSync} from 'node:fs';

const page='https://ani.example/series/staffel-2/episode-4';
const base={kind:'media',pageUrl:page,frameUrl:'https://voe.sx/e/abcd1234',title:'Video ansehen - VOE | Video Cloud',
  contentType:'video/mp4',responseStatus:200,partial:false};
assert.equal(isVoePlayerSource(base),true);
assert.equal(isVoePlayerSource({...base,frameUrl:'https://other.example/e/1',title:'Anderer Player'}),false);

const candidates=Array.from({length:5},(_,i)=>({...base,
  id:'voe-'+i,host:'cdn'+i+'.media.example',
  url:'https://cdn'+i+'.media.example/stream-'+i+'.mp4',
  contentLength:1024*(i+1),observedHeight:i===3?720:0
}));
assert.equal(groupMediaCandidates(candidates).length,1,'VOE across five CDN hosts should be one card');
assert.equal(groupMediaCandidates(candidates)[0].candidates.length,5,'alternative URLs must stay selectable');
assert.equal(displayedVideoCount(candidates),1,'browser badge should show one VOE player');
assert.equal(displayedMediaGroups(candidates)[0].selected.id,'voe-3','measured quality should win over small responses');

const unrelated={...base,id:'another-provider',frameUrl:'https://other.example/player',
 title:'Andere Quelle',url:'https://other.example/film.mp4',host:'other.example'};
assert.equal(displayedVideoCount([...candidates,unrelated]),2,
 'different players must not be merged into the VOE card');
const nextEpisode={...candidates[0],id:'next-ep',pageUrl:page+'-next'};
assert.equal(displayedVideoCount([...candidates,nextEpisode]),2,'other episodes stay independent');
const audio={...candidates[0],id:'separate-audio',contentType:'audio/aac',url:'https://cdn0.media.example/audio.aac'};
assert.equal(displayedVideoCount([...candidates,audio]),2,'separate audio must not become the main video');

const playlist={...base,id:'voe-playlist',kind:'hls',url:'https://cdn0.media.example/index.m3u8',
 probe:{playlistType:'media',encrypted:false,variantOptions:[],height:0}};
assert.equal(displayedVideoCount([...candidates,playlist]),1,'verified unencrypted VOE media playlist becomes preferred');
assert.equal(displayedMediaGroups([...candidates,playlist])[0].selected.id,'voe-playlist');
assert.equal(displayedVideoCount([...candidates,playlist,unrelated]),2,'other provider remains available');
const encrypted={...playlist,probe:{...playlist.probe,encrypted:true}};
assert.equal(displayedVideoCount([...candidates,encrypted]),2,'encrypted playlist cannot conceal media fallback');
const downloading={...candidates[0],download:{state:'downloading'}};
const active=candidates.map(x=>x.id===downloading.id?downloading:x);
assert.equal(displayedVideoCount([...active,playlist]),2,'active transfer must remain visible');

for(const suffix of ['seg-20-v1.m4s','seg-21.ts','chunk-2.cmfv']){
  const url='https://cdn0.media.example/video/'+suffix+'?token=abc';
  assert.equal(isMediaSegmentUrl(url),true);
  assert.equal(classifyCandidate({url,contentType:'video/mp4',resourceType:'media'}),null);
}
const popup=readFileSync(new URL('../popup.js',import.meta.url),'utf8');
assert.match(popup,/\['hls','dash'\]\.includes\(x\.kind\)/);
assert.match(popup,/Math\.min\(2,pending\.length\)/);
console.log('VOE grouping, fragment rejection and fast analysis tests: OK');
