import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {displayedMediaGroups,displayedVideoCount} from '../media-groups.js';

const page='https://aniworld.example/black-clover/staffel-1/episode-2';
const shared={pageUrl:page,title:'Black Clover S01E02',host:'usercontent-media-cdn.example'};
const media=Array.from({length:8},(_,n)=>({
 ...shared,id:'part-'+n,kind:'media',
 url:'https://usercontent-media-cdn.example/seg-3-f2-'+n+'.m4s',
 responseStatus:200,partial:false,contentLength:396288,
 lastSeen:n
}));
const hlsChild={...shared,id:'child',kind:'hls',
 url:'https://usercontent-media-cdn.example/variant/720.m3u8'};
const hlsMaster={...shared,id:'720-master',kind:'hls',
 url:'https://usercontent-media-cdn.example/master.m3u8',probe:{
   height:720,bandwidth:1100000,playlistType:'master',encrypted:false,
   variantOptions:[{uri:hlsChild.url,height:720,bandwidth:1100000,frameRate:24}]
 }};
const raw=[...media,hlsChild,hlsMaster];
const projected=displayedMediaGroups(raw);
assert.equal(projected.length,1,'10 network requests must show one video after 720p master is ready');
assert.equal(projected[0].selected.id,'720-master');
assert.equal(displayedVideoCount(raw),1,'browser badge and popup count must both be one');
assert.equal(raw.length,10,'never destroy candidate URLs/metadata');
assert.equal(displayedMediaGroups(raw,new Map(),{filter:'media'}).length,1,
 'explicit MEDIA filter provides recovery access to raw requests if needed');
assert.equal(displayedMediaGroups(raw,new Map(),{filter:'hls'}).length,2,
 'explicit HLS filter still allows selecting other masters/variants');

const noProbe=raw.map(x=>x.id==='720-master'?{...x,probe:null}:x);
assert.equal(displayedMediaGroups(noProbe).length,3,
 'do not hide streams until HLS master resolution/variants are confirmed');
const drm=raw.map(x=>x.id==='720-master'?{...x,probe:{...hlsMaster.probe,encrypted:true}}:x);
assert.equal(displayedMediaGroups(drm).length,3,
 'encrypted or unsupported HLS must not mask fallback sources');

const otherPage={...shared,pageUrl:'https://aniworld.example/black-clover/staffel-1/episode-3',
 id:'next',kind:'media',url:'https://usercontent-media-cdn.example/next.mp4'};
assert.equal(displayedVideoCount([...raw,otherPage]),2,'other episode on same tab not hidden');
const otherPageMaster={...hlsMaster,id:'next-master',pageUrl:otherPage.pageUrl,probe:{
 ...hlsMaster.probe,height:480,variantOptions:[{uri:'https://usercontent-media-cdn.example/480.m3u8'}]
}};
assert.equal(displayedVideoCount([...raw,otherPage,otherPageMaster]),2,
 'one video per independently proven episode');
const inProgress={...media[0],download:{state:'downloading'}};
const withJob=raw.map(x=>x.id===inProgress.id?inProgress:x);
assert.equal(displayedVideoCount(withJob),2,
 'active user downloads remain accessible rather than silently disappearing');

const secondMaster={...hlsMaster,id:'1080-master',url:'https://usercontent-media-cdn.example/1080-master.m3u8',
 probe:{...hlsMaster.probe,height:1080,variantOptions:[{uri:'https://usercontent-media-cdn.example/1080.m3u8'}]}};
assert.equal(displayedMediaGroups([...raw,secondMaster])[0].selected.id,'1080-master',
 'choose highest verified HLS resolution when more than one master exists');

const popup=readFileSync(new URL('../popup.js',import.meta.url),'utf8');
const background=readFileSync(new URL('../background.js',import.meta.url),'utf8');
assert.match(popup,/displayedMediaGroups\(items,selectedMediaRequests,\{filter:wanted\}\)/);
assert.match(popup,/count\.textContent=String\(displayedVideoCount\(items\)\)/);
assert.match(background,/updateBadge\(tabId, displayedVideoCount\(stored\)\)/);
assert.match(background,/count = displayedVideoCount\(await readTab\(tabId\)\)/);

console.log('preferred HLS and one-visible-video badge tests: OK');
