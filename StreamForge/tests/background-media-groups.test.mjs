import assert from 'node:assert/strict';
import {groupMediaCandidates} from '../media-groups.js';
const store=new Map();
const clone=x=>structuredClone(x);
let observed=null,listener=null;
const noop={addListener(){}};
globalThis.chrome={
 runtime:{
  id:'test-connector',getURL:p=>'chrome-extension://test-connector/'+p,
  getContexts:async()=>[],sendMessage:async()=>({ok:true}),
  onMessage:{addListener(fn){listener=fn}}
 },
 declarativeNetRequest:{getSessionRules:async()=>[],updateSessionRules:async()=>{}},
 storage:{session:{
  async get(key){return {[key]:clone(store.get(key))}},
  async set(obj){for(const [k,v] of Object.entries(obj))store.set(k,clone(v))},
  async remove(key){store.delete(key)}
 }},
 action:{async setBadgeText(){},async setBadgeBackgroundColor(){}},
 cookies:{async getAllCookieStores(){return[]},async getAll(){return[]}},
 permissions:{async contains(){return true}},
 downloads:{async download(){return 1},onChanged:noop},
 offscreen:{async createDocument(){}},
 tabs:{
  get:async()=>({url:'https://ani.example/black-clover/staffel-1/episode-2',title:'Black Clover S01E02 | AniWorld'}),
  create:async()=>({}),onRemoved:noop,onUpdated:noop
 },
 webRequest:{
  onBeforeSendHeaders:noop,
  onHeadersReceived:{addListener(fn){observed=fn}}
 }
};
await import('../background.js?groups-test='+Date.now());
assert.ok(typeof observed==='function');
for(let i=0;i<12;i++){
 const full=i===5;
 observed({requestId:String(i),tabId:7,frameId:0,
  url:'https://usercontent-cdn.example/black-clover.mp4?part='+i,
  documentUrl:'https://player.example/black-clover',
  type:'media',statusCode:full?200:206,responseHeaders:[
   {name:'content-type',value:'video/mp4'},
   {name:'content-length',value:String(full?185000000:361779)},
   ...(!full?[{name:'content-range',value:'bytes '+(i*361779)+'-'+((i+1)*361779-1)+'/185000000'}]:[])
  ]});
 // background candidate insertion uses a serialized extension storage snapshot.
 await new Promise(resolve=>setTimeout(resolve,7));
}
function query(message){return new Promise(resolve=>listener(message,{},resolve))}
const data=await query({type:'sf_get',tabId:7});
assert.equal(data.ok,true);
assert.equal(data.items.length,12);
assert.equal(data.items.filter(x=>x.partial).length,11);
const groups=groupMediaCandidates(data.items);
assert.equal(groups.length,1);
assert.equal(groups[0].selected.responseStatus,200);
assert.equal(groups[0].selected.contentLength,185000000);
assert.equal(groups[0].candidates.length,12);
console.log('background media-request integration tests: OK');
