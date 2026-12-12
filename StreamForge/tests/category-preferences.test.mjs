import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JELLYFIN_CATEGORY_PREF_KEY,categoryPreferenceKey,savedCategory,withCategoryPreference} from '../jellyfin-category-preferences.js';

const one={type:'series',title:'Black Clover',season:1,episode:2};
const next={type:'series',title:'  black   clover  ',season:1,episode:3};
const later={type:'series',title:'BLACK CLOVER',season:2,episode:20};
assert.equal(categoryPreferenceKey(one),categoryPreferenceKey(next));
assert.equal(categoryPreferenceKey(next),categoryPreferenceKey(later));
assert.equal(categoryPreferenceKey({type:'series',title:'One Piece'}),'series:one piece');
assert.equal(categoryPreferenceKey({type:'movie',title:'Akira',year:'1988'}),'movie:akira:1988');
assert.equal(categoryPreferenceKey({type:'movie',title:'Akira',year:'2026'}),'movie:akira:2026');

const prefs=withCategoryPreference({},one,'Animes');
assert.equal(savedCategory(prefs,next),'Animes','same series, next episode must keep manually selected folder');
assert.equal(savedCategory(prefs,later),'Animes','choice must survive different season');
assert.equal(savedCategory(prefs,{type:'series',title:'One Piece'}),null,'other series must keep its own category');
assert.equal(savedCategory(prefs,{type:'movie',title:'Black Clover',year:'2020'}),null);
const updated=withCategoryPreference(prefs,one,'Animation');
assert.equal(savedCategory(updated,later),'Animation','latest explicit selection wins');
assert.equal(savedCategory(prefs,later),'Animes','pure update leaves previous saved snapshot unchanged');

const movie=withCategoryPreference(updated,{type:'movie',title:'Akira',year:'1988'},'Anime Movies');
assert.equal(savedCategory(movie,{type:'movie',title:'Akira',year:'1988'}),'Anime Movies');
assert.equal(savedCategory(movie,{type:'movie',title:'Akira',year:'2026'}),null);
assert.throws(()=>withCategoryPreference({},one,'../Movies'),/Ungültige Jellyfin-Kategorie/);
assert.throws(()=>withCategoryPreference({}, {type:'series',title:''},'Animes'),/gültiger Titel/);
assert.equal(savedCategory({'series:one piece':'../../escape'}, {type:'series',title:'One Piece'}),null);
assert.equal(categoryPreferenceKey({type:'series',title:' '}),'');
const longPrefs=Object.fromEntries(Array.from({length:500},(_,i)=>['series:title '+i,'Tv Shows']));
assert.ok(Object.keys(withCategoryPreference(longPrefs,one,'Animes')).length<=400,'bounded local storage');
assert.ok(JELLYFIN_CATEGORY_PREF_KEY.startsWith('sf_'));

const popup=readFileSync(new URL('../popup.js',import.meta.url),'utf8');
const background=readFileSync(new URL('../background.js',import.meta.url),'utf8');
assert.match(popup,/await categoryPreferencesReady; const tab=await getCurrentTab/);
assert.match(popup,/savedCategory\(categoryPreferences,initialNaming\)/);
assert.match(popup,/rememberCategory\(readNaming\(\),categorySelect\.value\)/);
assert.match(popup,/await rememberCategory\(namingCheck\.value,categorySelect\.value\)/);
assert.match(background,/sf_set_jellyfin_category/);

console.log('persistent Jellyfin title category preference tests: OK');
