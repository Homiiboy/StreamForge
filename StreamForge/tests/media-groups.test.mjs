import assert from 'node:assert/strict';
import {mediaResponseInfo,groupMediaCandidates,candidateQuality,candidateSize,mediaChoiceLabel} from '../media-groups.js';

const url='https://cdn.example.net/black-clover.mp4?token=abcd';
const response=mediaResponseInfo([
 {name:'Content-Type',value:'video/mp4'},
 {name:'Content-Range',value:'bytes 0-361779/185000000'}
],206);
assert.deepEqual(response,{responseStatus:206,partial:true,contentRange:'bytes 0-361779/185000000',rangeStart:0,rangeTotal:185000000});
assert.equal(mediaResponseInfo([{name:'CONTENT-RANGE',value:'bytes 100-200/185000000'}],206).rangeStart,100);
assert.equal(mediaResponseInfo([{name:'content-length',value:'185000000'}],200).partial,false);

const shared={kind:'media',host:'usercontent-cdn.example',pageUrl:'https://ani.example/black-clover/staffel-1/episode-2',
 title:'Black Clover S01E02',source:'network'};
const many=Array.from({length:11},(_,i)=>({...shared,
 id:'piece-'+i,url:'https://usercontent-cdn.example/stream.mp4?part='+i,
 responseStatus:206,partial:true,contentLength:361779,
 rangeStart:i*361779,observedHeight:0,lastSeen:i
}));
const complete={...shared,id:'complete',url:'https://usercontent-cdn.example/stream.mp4?whole=1',
 responseStatus:200,partial:false,contentLength:185000000,observedHeight:720,lastSeen:13};
const list=[...many,complete];
const groups=groupMediaCandidates(list);
assert.equal(groups.length,1,'twelve CDN requests should render as one selectable card');
assert.equal(groups[0].candidates.length,12,'no candidate URL may be thrown away');
assert.equal(groups[0].selected.id,'complete','prefer real full response to tiny 206 fragments');
assert.equal(candidateQuality(groups[0].selected),'720p');
assert.equal(candidateSize(complete),'176.4 MB');
assert.match(mediaChoiceLabel(complete,0),/720p/);
assert.match(mediaChoiceLabel(many[0],0),/Teilanfrage/);
const alt=groupMediaCandidates(list,new Map([[groups[0].key,'piece-6']]));
assert.equal(alt[0].selected.id,'piece-6','manual choice must win over score after rerender');
assert.equal(alt[0].selected.url,many[6].url);
const extra={id:'other-host',kind:'media',host:'another.example',pageUrl:shared.pageUrl};
const otherEpisode={...shared,id:'next-ep',pageUrl:'https://ani.example/black-clover/staffel-1/episode-3'};
const playlist={...shared,kind:'hls',id:'hls',url:'https://usercontent-cdn.example/master.m3u8'};
const separateAudio={...shared,id:'audio-track',contentType:'audio/aac',url:'https://usercontent-cdn.example/audio.aac'};
assert.equal(groupMediaCandidates([...list,separateAudio]).length,2,'audio requests must not be hidden with video requests');
assert.equal(groupMediaCandidates([...list,extra,otherEpisode,playlist]).length,4,
 'do not mix other hosts/episodes or HLS master with direct media');
assert.equal(groupMediaCandidates([playlist,{...playlist,id:'hls-variant',url:'https://usercontent-cdn.example/720.m3u8'}]).length,2,'HLS variants keep their own existing grouping');
console.log('media player request grouping tests: OK');
