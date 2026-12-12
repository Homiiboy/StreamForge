import {JELLYFIN_CATEGORIES} from './jellyfin-categories.js';

// Durable preference shared by episodes of the same series. Movie releases
// with different years stay independent. No site host, token or URL is stored.
export const JELLYFIN_CATEGORY_PREF_KEY='sf_jellyfin_category_titles_v1';
const MAX_TITLES=400;

export function categoryPreferenceKey(naming={}){
  const type=naming?.type==='series'?'series':naming?.type==='movie'?'movie':null;
  const title=String(naming?.title||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
  if(!type||!title||title.length>140)return '';
  const year=type==='movie'&&/^(18|19|20|21)\d{2}$/.test(String(naming.year||''))?':'+naming.year:'';
  return type+':'+title+year;
}

export function savedCategory(preferences,naming){
  const key=categoryPreferenceKey(naming);
  const value=key&&preferences&&typeof preferences==='object'?Object.hasOwn(preferences,key)?preferences[key]:null:null;
  return JELLYFIN_CATEGORIES.includes(value)?value:null;
}

export function withCategoryPreference(preferences,naming,category){
  const key=categoryPreferenceKey(naming);
  if(!key)throw Error('Für die Speicherung der Jellyfin-Kategorie ist ein gültiger Titel erforderlich.');
  if(!JELLYFIN_CATEGORIES.includes(category))throw Error('Ungültige Jellyfin-Kategorie.');
  const result=Object.create(null);
  if(preferences&&typeof preferences==='object'&&!Array.isArray(preferences)){
    for(const [name,value] of Object.entries(preferences).slice(-MAX_TITLES+1)){
      if(name!==key&&name.length<=155&&JELLYFIN_CATEGORIES.includes(value))result[name]=value;
    }
  }
  result[key]=category;
  return result;
}
