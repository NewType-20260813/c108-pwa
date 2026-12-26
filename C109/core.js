(function (global) {
  'use strict';

  const STORAGE_VERSION = 3;
  const SKIP_REASONS = ['不明', '後回し', '完売'];
  const MAX_UNDO = 20;
  const QUEUE_STEPS = [0, 1, 3, 5, 10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500];

  const PURCHASE_STATUSES=['as-planned','partial','sold-out','none','other'];
  const EXTRA_REASONS=['混雑','時間不足','予算','その他'];
  const labelValue=v=>v!=null&&String(v).trim()!==''?String(v).trim():null;
  const money=v=>/^\d+$/.test(labelValue(v)||'')&&Number(v)<=100000000?Number(v):null;
  const uid=kind=>kind+'-'+(global.crypto?.randomUUID?.()||[Date.now(),Math.random(),Math.random()].join('-'));
  const point=s=>({cursor:s.cursor,activeItemId:s.activeItemId,selectedBranchOptionId:s.selectedBranchOptionId,startedAt:s.startedAt,unplannedCounter:s.unplannedCounter});
  function visit(item){
    if(!item)return null;
    const keys='id type name placement assignedTo assignedDate plannedAmount plannedPurchase visitId visitClosed arrivedAt queueObservedAt queuedAt departedAt collectedAt queueCount queueStatus skipped skipReason actualAmount purchaseStatus'.split(' ');
    return Object.fromEntries(keys.map(k=>[k,item[k]??null]));
  }
  function begin(item,next=false){
    if(next&&item.visitId){
      item.previousVisits=[...item.previousVisits,visit(item)];
      Object.assign(item,{visitId:null,visitClosed:false,arrivedAt:null,queuedAt:null,queueObservedAt:null,departedAt:null,collectedAt:null,queueCount:'',queueStatus:'missing',skipped:false,skipReason:'不明',actualAmount:null,purchaseStatus:null});
    }
    item.visitId ||= uid('visit');
  }
  function log(s,type,at,before,after,operationId,targetOperationId=null){
    s.events.push({operationId,planId:s.planId,executorId:s.executorId,date:s.date,
      itemId:after?.id??before?.id??null,visitId:after?.visitId??before?.visitId??null,at,type,before,after,targetOperationId});
  }
  function nowIso(now) {
    return (now instanceof Date ? now : new Date(now || Date.now())).toISOString();
  }

  function makeId(prefix, index) {
    return `${prefix || 'item'}-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeRoute(rows) {
    const used = new Set();
    let unplannedSequence = 0;
    return rows.map((row, index) => {
      let id = String(row.id || row.itemId || '').trim() || makeId('route', index + 1);
      while (used.has(id)) id = `${id}-${index + 1}`;
      used.add(id);
      const orderNumber = Number(row.order);
      const unplanned = Boolean(row.unplanned);
      if (unplanned) unplannedSequence += 1;
      return {
        id,
        order: Number.isFinite(orderNumber) ? orderNumber : index + 1,
        type: String(row.type || 'サークル').trim() || 'サークル',
        placement: String(row.placement || '').trim(),
        name: String(row.name || `項目 ${index + 1}`).trim() || `項目 ${index + 1}`,
        memo: String(row.memo || '').trim(),
        assignedTo:labelValue(row.assignedTo),assignedDate:labelValue(row.assignedDate),
        plannedAmount:money(row.plannedAmount),plannedPurchase:labelValue(row.plannedPurchase),priority:labelValue(row.priority),
        actualAmount:money(row.actualAmount),purchaseStatus:PURCHASE_STATUSES.includes(row.purchaseStatus)?row.purchaseStatus:null,
        visitId:labelValue(row.visitId)||((row.arrivedAt||row.collectedAt||row.skipped||row.queueCount===0||row.queueCount||['observed','unobservable','over-limit'].includes(row.queueStatus))?'legacy-'+id:null),
        visitClosed:row.visitClosed==null?Boolean(row.collectedAt||row.skipped):Boolean(row.visitClosed),
        previousVisits:Array.isArray(row.previousVisits)?row.previousVisits.map(visit).filter(Boolean):[],
        queueObservedAt:row.queueObservedAt||null,queuedAt:row.queuedAt||null,departedAt:row.departedAt||null,
        unplanned,
        anchorAfterId: unplanned && row.anchorAfterId != null ? String(row.anchorAfterId) : null,
        unplannedSequence: unplanned ? (Number(row.unplannedSequence) || unplannedSequence) : 0,
        arrivedAt: row.arrivedAt || null,
        collectedAt: row.collectedAt || null,
        queueCount: row.queueCount === 0 || row.queueCount ? String(row.queueCount) : '',
        queueStatus: ['observed', 'unobservable', 'over-limit'].includes(row.queueStatus) ? row.queueStatus : ((row.queueCount === 0 || row.queueCount) ? 'observed' : 'missing'),
        skipped: Boolean(row.skipped),
        skipReason: [...SKIP_REASONS,...EXTRA_REASONS].includes(row.skipReason) ? row.skipReason : '不明',
        skipHistory: Array.isArray(row.skipHistory) ? row.skipHistory.slice(-10) : []
      };
    }).sort((a, b) => a.order - b.order);
  }

  function createState(route, meta={}) {
    return {
      version: STORAGE_VERSION,planId:labelValue(meta.planId),executorId:labelValue(meta.executorId),
      personLabel:labelValue(meta.personLabel),date:labelValue(meta.date),budget:money(meta.budget),events:[],
      routeMode: 'linear',
      routeDataSnapshot: null,
      selectedBranchOptionId: null,
      startedAt: null,
      activeItemId: null,
      cursor: 0,
      unplannedCounter: 0,
      route: normalizeRoute(route || []),
      undo: [],
      lastAction: null,
      updatedAt: nowIso()
    };
  }

  function normalizeBranchPackage(input) {
    let source = input;
    if (source && source.schemaVersion === 2 && Array.isArray(source.routes)) source = convertProposalPackage(source);
    if (!source || source.format !== 'c108-route-package' || Number(source.formatVersion) !== 1) {
      throw new Error('C108分岐ルートJSONの形式が正しくありません。');
    }
    const eventName = String(source.eventName || '').trim();
    if (!eventName) throw new Error('eventNameが必要です。');
    if (!Array.isArray(source.items) || !source.items.length || source.items.length > 500) throw new Error('itemsは1〜500件で指定してください。');
    const itemIds = new Set();
    const items = source.items.map((row, index) => {
      const itemId = String(row.itemId || row.id || '').trim();
      const name = String(row.name || '').trim();
      if (!itemId || !name) throw new Error(`itemsの${index + 1}件目にitemIdとnameが必要です。`);
      if (itemIds.has(itemId)) throw new Error(`itemIdが重複しています: ${itemId}`);
      itemIds.add(itemId);
      return {
        itemId,
        type: String(row.type || 'サークル').trim() || 'サークル',
        placement: String(row.placement || '').trim(),
        name,
        memo: String(row.memo || '').trim()
      };
    });
    const commonItemIds = validateIdList(source.commonItemIds, itemIds, 'commonItemIds');
    const branch = source.branch || {};
    const branchName = String(branch.name || '').trim();
    const prompt = String(branch.prompt || '').trim();
    if (!branchName || !prompt) throw new Error('branch.nameとbranch.promptが必要です。');
    if (!Array.isArray(branch.options) || branch.options.length !== 4) throw new Error('分岐の選択肢は4件必要です。');
    const optionIds = new Set();
    const options = branch.options.map((option, index) => {
      const optionId = String(option.optionId || '').trim();
      const label = String(option.label || option.routeName || '').trim();
      const routeName = String(option.routeName || option.label || '').trim();
      if (!optionId || !label || !routeName) throw new Error(`分岐選択肢の${index + 1}件目にIDと名称が必要です。`);
      if (optionIds.has(optionId)) throw new Error(`optionIdが重複しています: ${optionId}`);
      optionIds.add(optionId);
      const optionItemIds = validateIdList(option.itemIds, itemIds, `${optionId}.itemIds`);
      if (optionItemIds.some(id => commonItemIds.includes(id))) throw new Error(`${optionId}.itemIdsに共通区間の項目が重複しています。`);
      return {
        optionId,
        label,
        conditionLabel: String(option.conditionLabel || '').trim(),
        actionLabel: String(option.actionLabel || '').trim(),
        routeName,
        itemIds: optionItemIds,
        memo: String(option.memo || '').trim()
      };
    });
    return {
      format: 'c108-route-package', formatVersion: 1, eventName, items, commonItemIds,
      branch: { name: branchName, prompt, memo: String(branch.memo || '').trim(), options }
    };
  }

  function validateIdList(values, knownIds, label) {
    if (!Array.isArray(values)) throw new Error(`${label}は配列で指定してください。`);
    const seen = new Set();
    return values.map(value => {
      const id = String(value || '').trim();
      if (!knownIds.has(id)) throw new Error(`${label}が存在しない項目を参照しています: ${id}`);
      if (seen.has(id)) throw new Error(`${label}内で項目が重複しています: ${id}`);
      seen.add(id);
      return id;
    });
  }

  function convertProposalPackage(source) {
    const routes = source.routes || [];
    if (routes.length !== 4) throw new Error('提案ルートには4案が必要です。');
    let prefixLength = 0;
    const minimum = Math.min(...routes.map(route => Array.isArray(route.itemIds) ? route.itemIds.length : 0));
    while (prefixLength < minimum && routes.every(route => route.itemIds[prefixLength] === routes[0].itemIds[prefixLength])) prefixLength += 1;
    const itemById = new Map((source.items || []).map(item => [String(item.itemId || item.id), item]));
    let commonItemIds = routes[0].itemIds.slice(0, prefixLength);
    const lastCommon = itemById.get(commonItemIds[commonItemIds.length - 1]);
    if (lastCommon && /判断/.test(`${lastCommon.type || ''}${lastCommon.name || ''}`)) commonItemIds = commonItemIds.slice(0, -1);
    const branchMarkerCount = prefixLength - commonItemIds.length;
    return {
      format: 'c108-route-package', formatVersion: 1, eventName: source.eventId || 'C108',
      items: (source.items || []).map(item => ({ ...item, itemId: item.itemId || item.id })),
      commonItemIds,
      branch: {
        name: lastCommon && /判断/.test(`${lastCommon.type || ''}${lastCommon.name || ''}`) ? lastCommon.name : 'ルート判断',
        prompt: '状況を確認して巡回ルートを選択',
        memo: lastCommon && /判断/.test(`${lastCommon.type || ''}${lastCommon.name || ''}`) ? lastCommon.memo || '' : '',
        options: routes.map(route => ({
          optionId: route.routeId,
          label: route.name,
          conditionLabel: route.conditions && route.conditions.westHighTier === 'soldout' ? '西高Tier早期完売' : '西高Tier残存',
          actionLabel: route.conditions && route.conditions.actionPolicy === 'move_west' ? '西へ移動' : '東に残る',
          routeName: route.name,
          itemIds: route.itemIds.slice(commonItemIds.length + branchMarkerCount),
          memo: route.decisionMemo || ''
        }))
      }
    };
  }

  function createBranchState(input,meta={}) {
    const routePackage = normalizeBranchPackage(input);
    const state = createState(routePackage.items.map((item, index) => ({ ...item, id: item.itemId, order: index + 1 })),meta);
    state.routeMode = 'c108-branch';
    state.routeDataSnapshot = routePackage;
    state.selectedBranchOptionId = null;
    return state;
  }

  function normalizeState(input) {
    if (!input || !Array.isArray(input.route)) throw new Error('有効な巡回データではありません。');
    const legacyUnplannedIds = new Set(input.route
      .filter(row => row && row.unplanned && !Object.prototype.hasOwnProperty.call(row, 'anchorAfterId'))
      .map(row => String(row.id || '')));
    const branchMode = input.routeMode === 'c108-branch' && input.routeDataSnapshot;
    const state = branchMode ? createBranchState(input.routeDataSnapshot,input) : createState(input.route,input);
    state.events=Array.isArray(input.events)?input.events.slice():[];
    if (branchMode) {
      const saved = new Map(normalizeRoute(input.route).map(item => [item.id, item]));
      const stateFields = 'arrivedAt collectedAt queueCount queueStatus skipped skipReason skipHistory visitId visitClosed previousVisits queueObservedAt queuedAt departedAt plannedAmount plannedPurchase priority assignedTo assignedDate actualAmount purchaseStatus'.split(' ');
      state.route.forEach(item => {
        const old = saved.get(item.id);
        if (old) stateFields.forEach(field => { item[field] = field === 'skipHistory' ? old[field].slice() : old[field]; });
      });
      normalizeRoute(input.route).filter(item => item.unplanned).forEach(item => state.route.push(item));
      const optionIds = new Set(state.routeDataSnapshot.branch.options.map(option => option.optionId));
      state.selectedBranchOptionId = optionIds.has(input.selectedBranchOptionId) ? input.selectedBranchOptionId : null;
    }
    state.startedAt = input.startedAt || null;
    state.activeItemId = input.activeItemId || null;
    state.cursor = normalizeCursor(input, state, state.activeItemId);
    state.unplannedCounter = Number(input.unplannedCounter) || 0;
    migrateLegacyAnchors(state.route, legacyUnplannedIds, state.cursor);
    state.undo = Array.isArray(input.undo) ? input.undo.slice(-MAX_UNDO) : [];
    state.lastAction = input.lastAction || null;
    state.updatedAt = input.updatedAt || nowIso();
    return state;
  }

  function plannedItems(stateOrRoute) {
    if (Array.isArray(stateOrRoute)) return stateOrRoute.filter(item => !item.unplanned);
    if (stateOrRoute.routeMode === 'c108-branch' && stateOrRoute.routeDataSnapshot) {
      const routePackage = stateOrRoute.routeDataSnapshot;
      const option = routePackage.branch.options.find(candidate => candidate.optionId === stateOrRoute.selectedBranchOptionId);
      const ids = routePackage.commonItemIds.concat(option ? option.itemIds : []);
      const byId = new Map(stateOrRoute.route.filter(item => !item.unplanned).map(item => [item.id, item]));
      return ids.map(id => byId.get(id)).filter(Boolean);
    }
    return stateOrRoute.route.filter(item => !item.unplanned);
  }

  function normalizeCursor(input, state, activeItemId) {
    const planned = plannedItems(state);
    const activeIndex = planned.findIndex(item => item.id === activeItemId);
    if (activeIndex >= 0) return activeIndex;
    const rawCursor = Number.isInteger(input.cursor) ? Math.max(0, input.cursor) : 0;
    if (Number(input.version) >= 2) return Math.min(rawCursor, planned.length);
    const rawAtCursor = input.route[rawCursor];
    if (rawCursor <= planned.length && (!rawAtCursor || !rawAtCursor.unplanned)) return rawCursor;
    const firstUnresolved = planned.findIndex(item => !item.collectedAt && !item.skipped);
    return firstUnresolved >= 0 ? firstUnresolved : planned.length;
  }

  function migrateLegacyAnchors(route, legacyIds, cursor) {
    if (!legacyIds.size) return;
    const planned = plannedItems(route);
    route.filter(item => item.unplanned && legacyIds.has(item.id)).forEach(item => {
      const time = item.arrivedAt ? new Date(item.arrivedAt).getTime() : NaN;
      let best = null;
      let bestTime = -Infinity;
      if (Number.isFinite(time)) {
        planned.forEach(candidate => {
          const candidateTime = new Date(candidate.collectedAt || candidate.arrivedAt || 0).getTime();
          if (candidateTime <= time && candidateTime > bestTime) {
            best = candidate;
            bestTime = candidateTime;
          }
        });
      }
      item.anchorAfterId = best ? best.id : (cursor > 0 && planned[cursor - 1] ? planned[cursor - 1].id : null);
    });
  }

  function displayRoute(state) {
    const planned = plannedItems(state);
    const unplanned = state.route.filter(item => item.unplanned)
      .slice().sort((a, b) => a.unplannedSequence - b.unplannedSequence);
    const byAnchor = new Map();
    unplanned.forEach(item => {
      const anchor = planned.some(candidate => candidate.id === item.anchorAfterId) ? item.anchorAfterId : null;
      if (!byAnchor.has(anchor)) byAnchor.set(anchor, []);
      byAnchor.get(anchor).push(item);
    });
    const result = [...(byAnchor.get(null) || [])];
    planned.forEach(item => {
      result.push(item);
      result.push(...(byAnchor.get(item.id) || []));
    });
    return result;
  }

  function snapshot(state) {
    return {
      routeMode: state.routeMode,
      routeDataSnapshot: state.routeDataSnapshot,
      selectedBranchOptionId: state.selectedBranchOptionId,
      startedAt: state.startedAt,
      activeItemId: state.activeItemId,
      cursor: state.cursor,
      unplannedCounter: state.unplannedCounter,
      route: state.route.map(item => ({ ...item, skipHistory: item.skipHistory.slice() }))
    };
  }

  function restoreSnapshot(state, saved) {
    const restored = normalizeState({ ...saved, version: STORAGE_VERSION, undo: [] });
    state.startedAt = restored.startedAt;
    state.routeMode = restored.routeMode;
    state.routeDataSnapshot = restored.routeDataSnapshot;
    state.selectedBranchOptionId = restored.selectedBranchOptionId;
    state.activeItemId = restored.activeItemId;
    state.cursor = restored.cursor;
    state.unplannedCounter = restored.unplannedCounter;
    state.route = restored.route;
    state.updatedAt = nowIso();
    return state;
  }

  function findItem(state, id) {
    const index = state.route.findIndex(item => item.id === id);
    if (index < 0) throw new Error('対象の項目が見つかりません。');
    return { item: state.route[index], index };
  }

  function ensureStarted(state, time) {
    if (!state.startedAt) state.startedAt = time;
  }

  function applyAction(state, action, date) {
    const time = nowIso(date);
    if (!action || !action.type) throw new Error('操作が指定されていません。');
    let label = '';

    const itemActionTypes = ['arrive', 'collect', 'skip', 'cycle-skip', 'set-queue', 'set-queue-status', 'clear-arrival', 'clear-collected',  'clear-skip', 'set-time', 'start-queue', 'record-departure','set-skip-reason','set-purchase','set-details'];
    const target=itemActionTypes.includes(action.type)?findItem(state,action.id).item:null;
    if(!target&&!['start','select-branch','add-unplanned'].includes(action.type))throw Error('未対応の操作です。');
    if((action.type==='arrive'&&target.arrivedAt&&!target.visitClosed&&!target.skipped)||
       (action.type==='skip'&&(target.skipped||target.collectedAt))||(action.type==='collect'&&target.collectedAt&&!target.skipped)||
       (action.type==='start-queue'&&target.queuedAt)||(action.type==='record-departure'&&target.departedAt))return state;
    if(action.type==='start-queue'&&target.visitClosed)throw Error('先に再訪を記録してください。');
    if(action.type==='set-skip-reason'&&![...SKIP_REASONS,...EXTRA_REASONS].includes(action.value))throw Error('不正なスキップ理由です。');
    if(action.type==='set-details'&&(!target.unplanned||!action.value||!String(action.value.name||'').trim()||String(action.value.name).length>120||String(action.value.placement||'').length>120))throw Error('予定外項目の名称・配置が不正です。');
    const {status,amount}=action.value&&typeof action.value==='object'?action.value:action;
    if(action.type==='set-purchase'&&(!target.collectedAt||(!PURCHASE_STATUSES.includes(status)&&!(status==null&&labelValue(amount)===null))||(labelValue(amount)!==null&&money(amount)===null)||(['sold-out','none'].includes(status)&&money(amount)>0)))throw Error('回収後、購入結果と正しい実額を指定してください。');
    const extra=action.type==='add-unplanned'?action.item||{}:{};
    if(labelValue(extra.id)&&state.route.some(i=>i.id===labelValue(extra.id)))throw Error('同じ項目が登録済みです。');
    const operationId=uid('op'),before=target?visit(target):action.type==='add-unplanned'?null:point(state);
    let created=null;
    if (action.type === 'set-queue') {
      const value = String(action.value ?? '').trim();
      if (value !== '' && (!/^\d{1,5}$/.test(value) || Number(value) > 99999)) {
        throw new Error('列人数は0〜99999の整数で入力してください。');
      }
    }
    if (action.type === 'set-queue-status' && !['missing', 'unobservable', 'over-limit'].includes(action.value)) throw new Error('列人数の状態が正しくありません。');
    if (action.type === 'set-time') {
      if (!['arrivedAt', 'collectedAt'].includes(action.field)) throw new Error('変更できない時刻です。');
      if (action.value && Number.isNaN(new Date(action.value).getTime())) throw new Error('時刻の形式が正しくありません。');
    }
    if (action.type === 'select-branch') {
      if (state.routeMode !== 'c108-branch' || !state.routeDataSnapshot) throw new Error('分岐ルートが読み込まれていません。');
      if (!state.routeDataSnapshot.branch.options.some(option => option.optionId === action.optionId)) throw new Error('選択したルートが見つかりません。');
    }

    if (action.type !== 'undo') {
      state.undo.push({label:action.label||action.type,operationId,itemId:target?.id??null,delta:{position:point(state),item:target?JSON.parse(JSON.stringify(target)):null}});
      state.undo = state.undo.slice(-MAX_UNDO);
    }

    switch (action.type) {
      case 'start':
        ensureStarted(state, time);
        label = '巡回開始';
        break;
      case 'arrive': {
        const { item } = findItem(state, action.id);
        ensureStarted(state, time);
        begin(item,item.visitClosed||item.skipped||!!item.collectedAt);
        item.arrivedAt = time;
        item.skipped = false;
        state.activeItemId = item.id;
        if (!item.unplanned) state.cursor = plannedItems(state).findIndex(candidate => candidate.id === item.id);
        label = `${item.name} 到着`;
        break;
      }
      case 'collect': {
        const { item } = findItem(state, action.id);
        ensureStarted(state, time);
        begin(item,item.visitClosed||item.skipped);
        item.collectedAt = time;
        item.visitClosed=true;
        if(!/移動|行動|入場|待機/.test(item.type))item.purchaseStatus='as-planned';
        item.skipped = false;
        if (state.activeItemId === item.id) state.activeItemId = null;
        if (!item.unplanned) state.cursor = plannedItems(state).findIndex(candidate => candidate.id === item.id) + 1;
        label = `${item.name} 回収`;
        break;
      }
      case 'skip': {
        const { item } = findItem(state, action.id);
        ensureStarted(state, time);
        begin(item,item.visitClosed);
        if (!item.skipped) {
          item.skipReason = '不明';
          item.skipHistory.push({ at: time, reason: item.skipReason });
          item.skipHistory = item.skipHistory.slice(-10);
        }
        item.skipped = true;
        item.visitClosed = true;
        if (state.activeItemId === item.id) state.activeItemId = null;
        if (!item.unplanned) state.cursor = plannedItems(state).findIndex(candidate => candidate.id === item.id) + 1;
        label = `${item.name} スキップ`;
        break;
      }
      case 'set-skip-reason':
      case 'cycle-skip': {
        const { item } = findItem(state, action.id);
        const current = SKIP_REASONS.indexOf(item.skipReason);
        item.skipReason = action.type==='set-skip-reason'?action.value:SKIP_REASONS[(current + 1) % SKIP_REASONS.length];
        if (item.skipped && item.skipHistory.length) {
          item.skipHistory[item.skipHistory.length - 1].reason = item.skipReason;
        }
        label = `${item.name} ${item.skipReason}`;
        break;
      }
      case 'set-queue': {
        const { item } = findItem(state, action.id);
        const value = String(action.value ?? '').trim();
        if(value!=='')begin(item);
        item.queueObservedAt=value===''?null:time;
        item.queueCount = value;
        item.queueStatus = value === '' ? 'missing' : 'observed';
        label = `${item.name} 列人数変更`;
        break;
      }
      case 'set-queue-status': {
        const { item } = findItem(state, action.id);
        if(action.value!=='missing')begin(item);
        item.queueObservedAt=action.value==='missing'?null:time;
        item.queueStatus = action.value;
        if (action.value !== 'observed') item.queueCount = '';
        label = `${item.name} 列人数状態変更`;
        break;
      }
      case 'start-queue': begin(target);target.queuedAt=time;label='並び始め';break;
      case 'record-departure': begin(target);target.departedAt=time;label='離脱';break;
      case 'set-details': target.name=String(action.value.name).trim();target.placement=String(action.value.placement||'').trim();label='予定外項目補足';break;
      case 'set-purchase': begin(target);target.purchaseStatus=status;target.actualAmount=['sold-out','none'].includes(status)?0:money(amount);label='購入結果修正';break;
      case 'clear-arrival': {
        const { item } = findItem(state, action.id);
        item.arrivedAt = null;
        item.queuedAt = null;
        item.collectedAt = null;
        item.visitClosed=item.skipped;item.actualAmount=null;item.purchaseStatus=null;
        if (state.activeItemId === item.id) state.activeItemId = null;
        label = `${item.name} 到着取消`;
        break;
      }
      case 'clear-collected': {
        const { item } = findItem(state, action.id);
        item.collectedAt = null;
        item.visitClosed=item.skipped;item.actualAmount=null;item.purchaseStatus=null;
        if (item.arrivedAt) state.activeItemId = item.id;
        label = `${item.name} 回収取消`;
        break;
      }
      case 'clear-skip': {
        const { item } = findItem(state, action.id);
        item.skipped = false;
        item.visitClosed=Boolean(item.collectedAt);
        label = `${item.name} スキップ解除`;
        break;
      }
      case 'set-time': {
        const { item } = findItem(state, action.id);
        const parsed = action.value ? new Date(action.value) : null;
        item[action.field] = parsed ? parsed.toISOString() : null;
        if (parsed) begin(item);
        if(action.field==='collectedAt')item.visitClosed=Boolean(item.collectedAt||item.skipped);
        label = `${item.name} 時刻修正`;
        break;
      }
      case 'add-unplanned': {
        ensureStarted(state, time);
        state.unplannedCounter += 1;
        const order = state.route.reduce((max, item) => Math.max(max, item.order), 0) + 1;
        const planned = plannedItems(state);
        const anchorAfterId = state.cursor > 0 && planned[state.cursor - 1] ? planned[state.cursor - 1].id : null;
        const item = normalizeRoute([{
          ...extra,
          id: labelValue(extra.id)||makeId('unplanned', state.unplannedCounter),
          visitId:uid('visit'),
          order,
          type: 'サークル',
          placement: labelValue(extra.placement)||'予定外',
          name: labelValue(extra.name)||`予定外 #${state.unplannedCounter}`,
          memo: '帰宅後に詳細を復元',
          unplanned: true,
          anchorAfterId,
          unplannedSequence: state.unplannedCounter,
          arrivedAt: time
        }])[0];
        state.route.push(item);
        created=item;state.undo.at(-1).itemId=item.id;
        state.activeItemId = item.id;
        label = `${item.name} 到着`;
        break;
      }
      case 'select-branch': {
        const option = state.routeDataSnapshot.branch.options.find(candidate => candidate.optionId === action.optionId);
        state.selectedBranchOptionId = option.optionId;
        state.activeItemId = null;
        state.cursor = state.routeDataSnapshot.commonItemIds.length;
        label = `${option.routeName}へ切替`;
        break;
      }
      default:
        state.undo.pop();
        throw new Error('未対応の操作です。');
    }

    state.lastAction = label;
    state.updatedAt = time;
    log(state,action.type,time,before,target||created?visit(target||created):point(state),operationId);
    return state;
  }

  function undo(state) {
    const remainingUndo = state.undo.slice(0, -1);
    const entry = state.undo[state.undo.length - 1];
    if (!entry) return null;
    const before=entry.itemId?visit(state.route.find(i=>i.id===entry.itemId)):point(state);
    if(entry.delta){
      for(const k of ['cursor','startedAt','activeItemId','selectedBranchOptionId','unplannedCounter'])state[k]=entry.delta.position[k];
      if(entry.itemId){const i=state.route.findIndex(v=>v.id===entry.itemId);if(i>=0){if(entry.delta.item)state.route[i]=entry.delta.item;else state.route.splice(i,1);}}
    }else restoreSnapshot(state,entry.saved);
    const after=entry.itemId?visit(state.route.find(i=>i.id===entry.itemId)):point(state);
    state.updatedAt=nowIso();log(state,'undo',state.updatedAt,before,after,uid('op'),entry.operationId);
    state.undo = remainingUndo;
    state.lastAction = `取消: ${entry.label}`;
    return entry.label;
  }

  function itemStatus(item) {
    if (item.collectedAt) return 'done';
    if (item.skipped) return 'skipped';
    if (item.arrivedAt) return 'arrived';
    return 'pending';
  }

  function currentItem(state) {
    if (state.activeItemId) {
      const active = state.route.find(item => item.id === state.activeItemId);
      if (active && !active.collectedAt && !active.skipped) return active;
    }
    const planned = plannedItems(state);
    for (let i = Math.min(state.cursor, planned.length); i < planned.length; i += 1) {
      const item = planned[i];
      if (!item.collectedAt && !item.skipped) return item;
    }
    return null;
  }

  function nextItems(state, current, limit) {
    const count = limit || 2;
    const planned = plannedItems(state);
    const currentIndex = current && !current.unplanned ? planned.findIndex(item => item.id === current.id) : -1;
    const start = currentIndex >= 0 ? currentIndex + 1 : state.cursor;
    return planned.slice(Math.max(0, start)).filter(item => !item.collectedAt && !item.skipped).slice(0, count);
  }

  function branchInfo(state) {
    if (state.routeMode !== 'c108-branch' || !state.routeDataSnapshot) return null;
    const routePackage = state.routeDataSnapshot;
    const selected = routePackage.branch.options.find(option => option.optionId === state.selectedBranchOptionId) || null;
    return {
      eventName: routePackage.eventName,
      branch: routePackage.branch,
      selected,
      pending: !selected && !currentItem(state)
    };
  }

  function parseCsv(text) {
    const source = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (quoted) {
        if (char === '"' && source[i + 1] === '"') { field += '"'; i += 1; }
        else if (char === '"') quoted = false;
        else field += char;
      } else if (char === '"') quoted = true;
      else if (char === ',') { row.push(field); field = ''; }
      else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
      else field += char;
    }
    if (field.length || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
    if (quoted) throw Error('CSVの引用符が閉じられていません。');
    if (!rows.length) throw new Error('CSVが空です。');
    const headers = rows.shift().map(value => value.trim().toLowerCase());
    const aliases = {
      id: ['id','itemid','項目id','識別子'],
      order: ['order', 'sequence', '順番', '順序'],
      type: ['type', '種別'],
      placement: ['placement', '配置', 'スペース'],
      name: ['name', 'circle_name', 'サークル名', '名称', 'account'],
      memo: ['memo','表示用メモ','メモ','note'],
      assignedTo:['assignedto','担当id'],assignedDate:['assigneddate','日付'],plannedAmount:['plannedamount','予定額','予定金額'],plannedPurchase:['plannedpurchase','購入予定'],priority:['priority','優先度','tier']
    };
    const find = key => aliases[key].map(name => headers.indexOf(name)).find(index => index >= 0);
    const indexes = Object.fromEntries(Object.keys(aliases).map(key => [key, find(key)]));
    if (indexes.name === undefined || indexes.name < 0) throw new Error('「サークル名」または「name」列が必要です。');
    const parsed = rows.filter(values => values.some(value => value.trim())).map((values, index) => ({
      id: indexes.id >= 0 ? values[indexes.id] : '',
      order: indexes.order >= 0 ? values[indexes.order] : index + 1,
      type: indexes.type >= 0 ? values[indexes.type] : 'サークル',
      placement: indexes.placement >= 0 ? values[indexes.placement] : '',
      name: values[indexes.name],
      memo: indexes.memo >= 0 ? values[indexes.memo] : '',
      assignedTo:values[indexes.assignedTo],assignedDate:values[indexes.assignedDate],plannedAmount:values[indexes.plannedAmount],plannedPurchase:values[indexes.plannedPurchase],priority:values[indexes.priority]
    }));
    if (!parsed.length) throw new Error('CSVにデータ行がありません。');
    const named=parsed.map(i=>String(i.id||'').trim()).filter(Boolean);
    if(new Set(named).size!==named.length)throw Error('項目IDが重複しています。');
    if(parsed.some(i=>!String(i.name||'').trim()))throw Error('名称がない項目があります。');
    if(parsed.some(i=>labelValue(i.plannedAmount)!==null&&money(i.plannedAmount)===null))throw Error('予定額が不正です。');
    return normalizeRoute(parsed);
  }

  function csvCell(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function exportCsv(state) {
    const headers = ['順番', '種別', '配置', 'サークル名', '表示用メモ', '予定外', '状態', '到着時刻', '回収時刻', '滞在秒', '列人数', '列人数状態', 'スキップ理由', 'スキップ履歴','計画ID','実行者ID','日付','項目ID','訪問ID','担当ID','担当日付','列観測時刻','並び始め時刻','離脱時刻','予定額','購入予定','実額','購入結果'];
    const lines = displayRoute(state).map(item => {
      const stay = item.arrivedAt && item.collectedAt
        ? Math.max(0, Math.round((new Date(item.collectedAt) - new Date(item.arrivedAt)) / 1000)) : '';
      return [item.order, item.type, item.placement, item.name, item.memo, item.unplanned ? '1' : '0',
        itemStatus(item), item.arrivedAt || '', item.collectedAt || '', stay, item.queueCount, item.queueStatus,
        item.skipped ? item.skipReason : '', item.skipHistory.map(entry => `${entry.at}:${entry.reason}`).join(' | '),state.planId,state.executorId,state.date,item.id,item.visitId,item.assignedTo,item.assignedDate,item.queueObservedAt,item.queuedAt,item.departedAt,item.plannedAmount,item.plannedPurchase,item.actualAmount,item.purchaseStatus
      ].map(csvCell).join(',');
    });
    return '\uFEFF' + [headers.join(','), ...lines].join('\r\n');
  }

  global.C108Core = {
    STORAGE_VERSION, SKIP_REASONS:[...SKIP_REASONS,...EXTRA_REASONS], MAX_UNDO, QUEUE_STEPS, PURCHASE_STATUSES, normalizeRoute, createState, normalizeState,
    snapshot, restoreSnapshot, applyAction, undo, itemStatus, currentItem, nextItems, displayRoute,
    parseCsv, exportCsv, nowIso, normalizeBranchPackage, createBranchState, branchInfo
  };
})(typeof window !== 'undefined' ? window : globalThis);
