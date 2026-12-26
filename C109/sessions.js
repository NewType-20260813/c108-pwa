(function(global){
  'use strict';
  const C=global.C108Core;
  const DAYS=['2026-12-29','2026-12-30','2026-12-31'];
  const FORMAT='c109-session-book-v1', PLAN='c109-person-plan-v1';
  const clone=x=>JSON.parse(JSON.stringify(x));
  function str(x,label){if(typeof x!=='string'||!x.trim()||x.length>120)throw Error(label+'が不正です。');return x.trim();}
  function meta(x){return {planId:str(x.planId,'計画ID'),executorId:str(x.executorId,'担当ID'),date:DAYS.includes(x.date)?x.date:(()=>{throw Error('開催日が不正です。');})()};}
  function key(m){return JSON.stringify([m.planId,m.executorId,m.date]);}
  function budget(v){if(v==null||v==='')return null;if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0||v>1e8)throw Error('予算が不正です。');return v;}
  function validateRoute(rows,strict=false){
    if(!Array.isArray(rows)||rows.length>2000)throw Error('ルート形式が不正です。');
    const seen=new Set();
    for(const r of rows){
      if(!r||typeof r!=='object'||Array.isArray(r))throw Error('ルート項目が不正です。');
      if(typeof r.name!=='string'||!r.name.trim())throw Error('名称がありません。');
      if(strict&&!String(r.id||r.itemId||'').trim())throw Error('項目IDがありません。');
      const id=String(r.id||r.itemId||'');if(id&&seen.has(id))throw Error('項目IDが重複しています: '+id);seen.add(id);
      for(const f of ['arrivedAt','collectedAt','queuedAt','departedAt','queueObservedAt'])if(r[f]!=null&&r[f]!==''&&!Number.isFinite(Date.parse(r[f])))throw Error('時刻が不正です: '+f);
      if(r.queueCount!=null&&r.queueCount!==''&&(!/^\d{1,5}$/.test(String(r.queueCount))||Number(r.queueCount)>99999))throw Error('列人数が不正です。');
      for(const f of ['plannedAmount','actualAmount'])if(r[f]!=null&&r[f]!=='')budget(r[f]);
    }
    return rows;
  }
  function decorate(s,m,b=null){const z=meta(m);Object.assign(s,z);s.personLabel=String(m.personLabel||s.personLabel||z.executorId);s.budget=budget(b);return s;}
  function stateFor(m, route=[], b=null){return decorate(C.createState(validateRoute(route,true),{...m,budget:b}),m,b);}
  function normalize(s, fallback){
    if(!s||!Array.isArray(s.route))throw Error('バックアップの形式が不正です。');
    validateRoute(s.route);
    if(s.events!=null&&!Array.isArray(s.events))throw Error('操作履歴が不正です。');
    const m=s.planId||s.executorId||s.date?meta(s):meta(fallback);
    return decorate(C.normalizeState(s),m,s.budget??null);
  }
  function createBook(legacy){const fallback={planId:'local',executorId:'担当A',date:DAYS[0]};const s=legacy?normalize(legacy,fallback):stateFor(fallback);return {format:FORMAT,active:key(s),sessions:{[key(s)]:s},recoveries:[]};}
  function normalizeBook(book){
    if(!book||book.format!==FORMAT||!book.sessions||typeof book.sessions!=='object')throw Error('全日バックアップ形式が不正です。');
    const sessions={};for(const [k,v] of Object.entries(book.sessions)){const s=normalize(v);if(k!==key(s)||Object.hasOwn(sessions,k))throw Error('セッションIDが一致しません。');sessions[k]=s;}
    if(!Object.hasOwn(sessions,book.active))throw Error('現在のセッションがありません。');
    const recoveries=Array.isArray(book.recoveries)?book.recoveries.slice(-3).map(r=>clone(r)):[];return {format:FORMAT,active:book.active,sessions,recoveries};
  }
  function select(book,m){const k=key(meta(m));if(!Object.hasOwn(book.sessions,k))book.sessions[k]=stateFor(m);book.active=k;return book.sessions[k];}
  function active(book){return book.sessions[book.active];}
  function backup(book){book.recoveries.push({at:new Date().toISOString(),state:clone(active(book))});book.recoveries=book.recoveries.slice(-3);while(book.recoveries.length>1&&JSON.stringify(book.recoveries).length>400000)book.recoveries.shift();}
  function hasRecords(s){return Boolean(s.startedAt||s.events?.length||s.route.some(r=>r.arrivedAt||r.collectedAt||r.skipped||r.queueCount!==''||r.queueStatus&&r.queueStatus!=='missing'||r.actualAmount!=null));}
  function replaceActive(book,s){if(key(s)!==book.active)throw Error('別の日付・担当・計画のデータです。');backup(book);book.sessions[book.active]=s;return s;}
  function parsePersonPlan(raw){
    if(!raw||raw.format!==PLAN||!Array.isArray(raw.sessions)||raw.sessions.length<1||raw.sessions.length>3)throw Error('担当別計画の形式が不正です。');
    const p=str(raw.planId,'計画ID'),e=str(raw.executorId,'担当ID'),seen=new Set();
    return raw.sessions.map(d=>{const m={...meta({planId:p,executorId:e,date:d.date}),personLabel:raw.personLabel||e};if(seen.has(m.date))throw Error('日付が重複しています。');seen.add(m.date);validateRoute(d.route,true);if(d.route.some(r=>r.arrivedAt||r.collectedAt||r.skipped||r.previousVisits?.length||r.visitId||r.actualAmount!=null||r.purchaseStatus||r.queueObservedAt||r.queuedAt||r.departedAt))throw Error('計画に実績が混入しています。');if(d.route.some(r=>(r.assignedTo&&r.assignedTo!==m.executorId)||(r.assignedDate&&r.assignedDate!==m.date)))throw Error('計画内の担当または日付が一致しません。');return stateFor(m,d.route,d.budget??null);});
  }
  function installPlan(book,raw){const states=parsePersonPlan(raw);for(const s of states){const old=book.sessions[key(s)];if(old&&hasRecords(old))throw Error('同じ計画・担当・日付に記録があります。上書きを拒否しました。');}
    for(const s of states)book.sessions[key(s)]=s;book.active=key(states.find(s=>s.route.length)||states[0]);return active(book);
  }
  function restoreSession(book,s){const current=active(book);const normalized=normalize(s,current);if(key(normalized)!==book.active)throw Error('復元先の日付・担当・計画が一致しません。先に該当セッションに切り替えてください。');return replaceActive(book,normalized);}
  global.C109Sessions={DAYS,FORMAT,PLAN,key,meta,budget,validateRoute,decorate,stateFor,normalize,createBook,normalizeBook,select,active,backup,hasRecords,replaceActive,parsePersonPlan,installPlan,restoreSession};
})(typeof window!=='undefined'?window:globalThis);
