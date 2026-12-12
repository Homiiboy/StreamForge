import assert from 'node:assert/strict';
import {JELLYFIN_CATEGORY_PREF_KEY,savedCategory} from '../jellyfin-category-preferences.js';

const session=new Map(),local=new Map();
const copy=value=>structuredClone(value);
const area=store=>({
 async get(key){return typeof key==='string'?{[key]:copy(store.get(key))}:Object.fromEntries([...store].map(([k,v])=>[k,copy(v)]))},
 async set(obj){for(const [k,v] of Object.entries(obj))store.set(k,copy(v))},
 async remove(key){store.delete(key)}
});
const noEvent={addListener(){}};
let onMessage=null;
globalThis.chrome={
 runtime:{
  id:'category-test',getURL:path=>'chrome-extension://category-test/'+path,
  getContexts:async()=>[],sendMessage:async()=>({ok:true}),
  onMessage:{addListener(listener){onMessage=listener}}
 },
 declarativeNetRequest:{getSessionRules:async()=>[],updateSessionRules:async()=>{}},
 storage:{session:area(session),local:area(local)},
 action:{async setBadgeText(){},async setBadgeBackgroundColor(){}},
 cookies:{async getAllCookieStores(){return[]},async getAll(){return[]}},
 permissions:{async contains(){return true}},
 downloads:{async download(){return 1},onChanged:noEvent},
 offscreen:{async createDocument(){}},
 tabs:{get:async()=>({url:'https://example.test/episode',title:'Black Clover S01E02'}),create:async()=>({}),onRemoved:noEvent,onUpdated:noEvent},
 webRequest:{onBeforeSendHeaders:noEvent,onHeadersReceived:noEvent}
};
await import('../background.js?category-persist-test='+Date.now());
assert.equal(typeof onMessage,'function');
function call(message){return new Promise(resolve=>{
 const asyncResponse=onMessage(message,{},resolve);
 assert.equal(asyncResponse,true,'category handler must asynchronously confirm persisted state');
})}
const seasonOne={type:'series',title:'Black Clover',season:1,episode:2};
let result=await call({type:'sf_set_jellyfin_category',naming:seasonOne,category:'Animes'});
assert.equal(result.ok,true);
const stored=local.get(JELLYFIN_CATEGORY_PREF_KEY);
assert.equal(savedCategory(stored,{type:'series',title:'Black Clover',season:3,episode:14}),'Animes',
 'a reopened popup with next season must restore the choice');
const calls=['Tv Shows','Cartoon','Animation'].map(category=>call({
 type:'sf_set_jellyfin_category',naming:seasonOne,category
}));
assert.ok((await Promise.all(calls)).every(result=>result.ok),'rapid changes should all persist');
assert.equal(savedCategory(local.get(JELLYFIN_CATEGORY_PREF_KEY),seasonOne),'Animation',
 'last user choice must win despite async Chrome storage');
assert.equal((await call({
 type:'sf_set_jellyfin_category',naming:{type:'series',title:'One Piece'},category:'Animes'
})).ok,true);
assert.equal(savedCategory(local.get(JELLYFIN_CATEGORY_PREF_KEY),seasonOne),'Animation',
 'another show must not overwrite Black Clover category');
const invalid=await call({type:'sf_set_jellyfin_category',naming:seasonOne,category:'../../etc'});
assert.equal(invalid.ok,false);
assert.equal(savedCategory(local.get(JELLYFIN_CATEGORY_PREF_KEY),seasonOne),'Animation');
console.log('background persistent category preference integration tests: OK');
