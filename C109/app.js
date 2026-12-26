(function () {
  'use strict';

  const Core = window.C108Core;
  const Sessions = window.C109Sessions;
  const LEGACY_KEY = 'c109-route-recorder-v1';
  const STORAGE_KEY = 'c109-route-recorder-v2';
  let loadError = null;
  let badStorage = null;
  const DEFAULT_ROUTE = [
    { id: 'sample-1', order: 1, type: '行動', placement: '東入口', name: '見本・入場', memo: '架空データ。実ルート読込前に置換してください。' },
    { id: 'sample-2', order: 2, type: 'サークル', placement: '東A01a', name: '架空サークルA', memo: '見本' },
    { id: 'sample-3', order: 3, type: 'サークル', placement: '東B12b', name: '架空サークルB', memo: '' },
    { id: 'sample-4', order: 4, type: '移動', placement: '東→西', name: '移動見本', memo: '移動開始・完了を記録' },
    { id: 'sample-5', order: 5, type: 'サークル', placement: '西め34a', name: '架空サークルC', memo: '見本' }
  ];

  let book = loadBook();
  let state = Sessions.active(book);
  let currentView = 'main';
  let routeFilter = 'all';
  let noticeTimer = null;
  let editingTime = null;
  let branchReviewOpen = false;

  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  function loadBook() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) { badStorage = saved; const b=Sessions.normalizeBook(JSON.parse(saved)); badStorage=null; return b; }
      const legacy=localStorage.getItem(LEGACY_KEY);
      if (legacy) { badStorage = legacy; const b=Sessions.createBook(JSON.parse(legacy));badStorage=null;return b; }
      return Sessions.createBook(Core.createState(DEFAULT_ROUTE));
    } catch(error) {
      loadError=error.message||'保存データを読み込めません。';
      return Sessions.createBook();
    }
  }

  function saveState() {
    try {
      if(loadError) throw Error('既存保存データが不正です。元データを保護するため保存を停止中。データ画面から元データを保存し、バックアップを復元してください。');
      state.updatedAt = new Date().toISOString();
      book.sessions[book.active] = state;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(book));
      $('#save-status').textContent = '保存済み';
      $('#save-status').classList.remove('error');
      return true;
    } catch (error) {
      console.error(error);
      $('#save-status').textContent = '保存失敗';
      $('#save-status').classList.add('error');
      showNotice(error.message || '端末内への保存に失敗しました。すぐに全日JSONを出力してください。', true);
      return false;
    }
  }

  function showNotice(message, error) {
    const notice = $('#notice');
    notice.textContent = message;
    notice.classList.toggle('error', Boolean(error));
    notice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 8000 : 2800);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[char]);
  }

  function formatTime(value, seconds) {
    if (!value) return '未記録';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '時刻不正';
    return new Intl.DateTimeFormat('ja-JP', {
      hour: '2-digit', minute: '2-digit', second: seconds ? '2-digit' : undefined, hour12: false
    }).format(date);
  }

  function formatDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatRouteTime(value) {
    if (!value) return '未記録';
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '時刻不正';
    const now = new Date();
    const options = {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    };
    if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
    return new Intl.DateTimeFormat('ja-JP', options).format(date);
  }

  function duration(item) {
    if (!item.arrivedAt) return '';
    const end = item.collectedAt ? new Date(item.collectedAt) : new Date();
    const seconds = Math.max(0, Math.round((end - new Date(item.arrivedAt)) / 1000));
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    return `${minutes}:${String(rest).padStart(2, '0')}`;
  }

  function isCircle(item) {
    return !/移動|行動|入場|待機/.test(item.type);
  }

  function actionLabels(item) {
    return isCircle(item) ? { arrive: '到着', collect: '回収', skip: 'スキップ' }
      : { arrive: '開始', collect: '完了', skip: '省略' };
  }

  function statusLabel(item) {
    const status = Core.itemStatus(item);
    if (status === 'done') return isCircle(item) ? '回収済み' : '完了';
    if (status === 'arrived') return isCircle(item) ? '到着中' : '進行中';
    if (status === 'skipped') return `スキップ・${item.skipReason}`;
    return '未記録';
  }

  function displayOrder(item) {
    if (item.unplanned) return `外${item.unplannedSequence}`;
    const index = Core.displayRoute(state).findIndex(candidate => candidate.id === item.id);
    return index >= 0 ? index + 1 : item.order;
  }

  function itemHeading(item) {
    return `<div class="item-title-row">
      <span class="order-badge">${escapeHtml(displayOrder(item))}</span>
      <div><p class="placement">${escapeHtml(item.placement || item.type)}</p><h3>${escapeHtml(item.name)}</h3></div>
    </div>${item.memo ? `<p class="memo">${escapeHtml(item.memo)}</p>` : ''}`;
  }

  function queueControl(item, compact) {
    const status = item.queueStatus || (item.queueCount ? 'observed' : 'missing');
    const index = Core.QUEUE_STEPS.indexOf(Number(item.queueCount));
    const sliderValue = index < 0 ? 0 : index;
    const title = status === 'observed' ? `${item.queueCount}人` : (status === 'unobservable' ? '観測不能' : (status === 'over-limit' ? '500人超' : '未入力'));
    return `<div class="queue-control${compact ? ' compact' : ''}">
      <label><span>列人数</span><strong data-queue-label>${title}</strong></label>
      <input data-queue-id="${escapeHtml(item.id)}" data-queue-slider type="range" min="0" max="14" step="1" value="${sliderValue}" aria-label="列人数">
      <div class="queue-scale"><span>0</span><span>少人数</span><span>500人</span></div>
      <div class="queue-status-actions">
        <button type="button" data-queue-zero data-id="${escapeHtml(item.id)}">0人</button>
        <button type="button" data-queue-status="missing" data-id="${escapeHtml(item.id)}"${status === 'missing' ? ' aria-pressed="true"' : ''}>未入力</button>
        <button type="button" data-queue-status="unobservable" data-id="${escapeHtml(item.id)}"${status === 'unobservable' ? ' aria-pressed="true"' : ''}>観測不能</button>
        <button type="button" data-queue-status="over-limit" data-id="${escapeHtml(item.id)}"${status === 'over-limit' ? ' aria-pressed="true"' : ''}>500人超</button>
      </div>
    </div>`;
  }

  function currentCard(item) {
    const labels = actionLabels(item);
    const status = Core.itemStatus(item);
    const arrived = Boolean(item.arrivedAt);
    return `<article class="current-card status-${status}">
      <div class="card-kicker"><span>現在の項目</span><span class="status-pill">${statusLabel(item)}</span></div>
      ${itemHeading(item)}
      ${arrived ? `<div class="live-stats">
        <div><span>到着</span><strong>${formatTime(item.arrivedAt, true)}</strong></div>
        <div><span>経過</span><strong>${duration(item)}</strong></div>
      </div>` : ''}
       ${isCircle(item) && arrived ? queueControl(item, false) : ''}
      ${isCircle(item) && !arrived ? `<details class="pre-observation"><summary>列を観測する（任意）</summary>${queueControl(item,true)}</details>` : ''}
      ${isCircle(item) && arrived && !item.queuedAt ? `<button type="button" class="small-action" data-item-action="start-queue" data-id="${escapeHtml(item.id)}">並び始めを記録（任意）</button>` : ''}
      ${item.queuedAt ? `<p class="muted">並び始め: ${formatTime(item.queuedAt,true)}</p>` : ''}
      <div class="primary-actions ${arrived ? 'arrived' : ''}">
        ${!arrived ? `<button type="button" class="action action-arrive" data-item-action="arrive" data-id="${escapeHtml(item.id)}">${labels.arrive}を記録</button>` : ''}
        ${arrived && !item.collectedAt ? `<button type="button" class="action action-collect" data-item-action="collect" data-id="${escapeHtml(item.id)}">${labels.collect}を記録</button>` : ''}
        ${!item.collectedAt ? `<button type="button" class="action action-skip" data-item-action="skip" data-id="${escapeHtml(item.id)}">${labels.skip}</button>` : ''}
      </div>
      ${item.skipped ? `<button type="button" class="skip-reason" data-item-action="cycle-skip" data-id="${escapeHtml(item.id)}">理由: ${escapeHtml(item.skipReason)}（タップで変更）</button>` : ''}
    </article>`;
  }

  function renderMain() {
    const current = Core.currentItem(state);
    const branch = Core.branchInfo(state);
    const visibleRoute = Core.displayRoute(state);
    const context = $('#route-context');
    context.hidden = !branch;
    if (branch) context.innerHTML = `<span>${escapeHtml(branch.eventName)}</span><strong>${escapeHtml(branch.selected ? branch.selected.routeName : '共通区間')}</strong>`;
    $('#start-panel').hidden = Boolean(state.startedAt);
    const section = $('#current-section');
    if (branch && (branch.pending || branchReviewOpen)) section.innerHTML = branchCard(branch);
    else if (current) section.innerHTML = currentCard(current);
    else {
      const unresolved = visibleRoute.filter(item => !item.collectedAt && !item.skipped).length;
      section.innerHTML = `<div class="empty-state"><strong>${unresolved ? '後続の予定はありません' : '予定ルートを完走しました'}</strong>
        <p>${unresolved ? `前方に未記録が${unresolved}件あります。全ルートから再開できます。` : '必要なら予定外到着を記録できます。'}</p></div>`;
    }

    const next = branch && (branch.pending || branchReviewOpen) ? [] : Core.nextItems(state, current, 2);
    $('#next-list').innerHTML = next.length ? next.map(item => `<button type="button" class="next-item" data-jump-id="${escapeHtml(item.id)}">
      <span class="next-order">${escapeHtml(displayOrder(item))}</span><span><b>${escapeHtml(item.placement || item.type)}</b>${escapeHtml(item.name)}</span><span aria-hidden="true">›</span>
    </button>`).join('') : '<p class="muted next-empty">次の予定はありません</p>';
    const done = visibleRoute.filter(item => item.collectedAt).length;
    $('#progress-label').textContent = `${done} / ${visibleRoute.length} 回収・完了`;
    const lastUndo = state.undo[state.undo.length - 1];
    $('#undo').disabled = !lastUndo;
    $('#undo-label').textContent = lastUndo ? lastUndo.label : '戻せる操作はありません';
  }

  function branchCard(info) {
    const options = info.branch.options.map(option => {
      const next = option.itemIds.map(id => state.route.find(item => item.id === id)).filter(item => item && !item.collectedAt && !item.skipped).slice(0, 3);
      return `<button type="button" class="branch-option${info.selected && info.selected.optionId === option.optionId ? ' selected' : ''}" data-branch-option="${escapeHtml(option.optionId)}">
        <span>${escapeHtml(option.conditionLabel || '状況を確認')}</span>
        <strong>${escapeHtml(option.actionLabel || option.label)}</strong>
        <b>${escapeHtml(option.routeName)}</b>
        ${option.memo ? `<small>${escapeHtml(option.memo)}</small>` : ''}
        <small>次: ${escapeHtml(next.length ? next.map(item => item.name).join(' → ') : '未処理項目なし')}</small>
      </button>`;
    }).join('');
    return `<section class="branch-card" aria-labelledby="branch-title">
      <p class="eyebrow">ROUTE DECISION</p>
      <h2 id="branch-title">${escapeHtml(info.branch.name)}</h2>
      <p>${escapeHtml(info.branch.prompt)}</p>
      ${info.branch.memo ? `<p class="branch-memo">${escapeHtml(info.branch.memo)}</p>` : ''}
      <div class="branch-options">${options}</div>
      ${branchReviewOpen ? '<button type="button" class="branch-cancel" data-branch-cancel>見直しをやめる</button>' : ''}
    </section>`;
  }

  function routeCard(item, displayIndex) {
    const status = Core.itemStatus(item);
    const labels = actionLabels(item);
    return `<details class="route-card status-${status}" data-status="${status}" data-item-id="${escapeHtml(item.id)}">
      <summary>
        <span class="order-badge">${escapeHtml(item.unplanned ? `外${item.unplannedSequence}` : displayIndex + 1)}</span>
        <span class="route-summary"><b>${escapeHtml(item.placement || item.type)}</b><strong>${escapeHtml(item.name)}</strong><small>${statusLabel(item)}</small></span>
        <span class="details-arrow" aria-hidden="true">⌄</span>
      </summary>
      <div class="route-details">
        ${item.memo ? `<p class="memo">${escapeHtml(item.memo)}</p>` : ''}
        ${item.unplanned?`<details class="purchase-editor"><summary>名称・配置を補足</summary><label>名称<input data-extra-edit-name maxlength="120" value="${escapeHtml(item.name)}"></label><label>配置<input data-extra-edit-placement maxlength="120" value="${escapeHtml(item.placement)}"></label><button type="button" class="secondary-button" data-extra-edit-save data-id="${escapeHtml(item.id)}">補足を保存</button></details>`:''}
        <div class="quick-actions">
           ${(!item.arrivedAt || item.skipped || item.collectedAt) ? `<button type="button" class="small-action arrive" data-item-action="arrive" data-id="${escapeHtml(item.id)}">${item.skipped||item.collectedAt?'再訪':labels.arrive+'を記録'}</button>` : ''}
          ${item.arrivedAt && !item.collectedAt && !item.skipped && !item.visitClosed ? `<button type="button" class="small-action collect" data-item-action="collect" data-id="${escapeHtml(item.id)}">${labels.collect}を記録</button>` : ''}
          ${!item.collectedAt && !item.skipped ? `<button type="button" class="small-action skip" data-item-action="skip" data-id="${escapeHtml(item.id)}">${labels.skip}</button>` : ''}
          ${item.skipped ? `<button type="button" class="small-action reason" data-item-action="cycle-skip" data-id="${escapeHtml(item.id)}">${escapeHtml(item.skipReason)} →</button>` : ''}
        </div>
          ${isCircle(item) && (item.skipped||item.collectedAt) ? '<p class="muted">直近訪問の人数修正。新しい訪問は先に再訪を記録。</p>' : ''}
        ${isCircle(item) ? queueControl(item, true) : ''}
        ${isCircle(item) && item.arrivedAt && !item.queuedAt && !item.skipped && !item.visitClosed ? `<button type="button" class="small-action" data-item-action="start-queue" data-id="${escapeHtml(item.id)}">並び始めを記録</button>` : ''}
        ${item.queuedAt ? `<p class="muted">並び始め: ${formatRouteTime(item.queuedAt)}</p>` : ''}
        ${item.arrivedAt && !item.departedAt ? `<button type="button" class="small-action" data-item-action="record-departure" data-id="${escapeHtml(item.id)}">離脱を記録（任意）</button>` : ''}
        ${item.departedAt ? `<p class="muted">離脱: ${formatRouteTime(item.departedAt)}</p>` : ''}
        ${item.skipped ? `<label>スキップ理由<select data-skip-reason data-id="${escapeHtml(item.id)}">${Core.SKIP_REASONS.map(r=>`<option${r===item.skipReason?' selected':''}>${escapeHtml(r)}</option>`).join('')}</select></label>` : ''}
        ${isCircle(item)&&item.collectedAt?purchaseEditor(item):''}
        ${item.previousVisits?.length ? `<p class="history-note">過去訪問 ${item.previousVisits.length}件（JSONに保存）</p>` : ''}
        ${timeRow(item, 'arrivedAt', `${labels.arrive}時刻`)}
        ${timeRow(item, 'collectedAt', `${labels.collect}時刻`)}
        <div class="correction-actions">
          ${item.collectedAt ? `<button type="button" data-item-action="clear-collected" data-id="${escapeHtml(item.id)}">${labels.collect}取消</button>` : ''}
          ${item.arrivedAt ? `<button type="button" data-item-action="clear-arrival" data-id="${escapeHtml(item.id)}">${labels.arrive}取消</button>` : ''}
          ${item.skipped ? `<button type="button" data-item-action="clear-skip" data-id="${escapeHtml(item.id)}">スキップ解除</button>` : ''}
        </div>
        ${item.skipHistory.length ? `<p class="history-note">過去のスキップ: ${item.skipHistory.map(entry => `${formatTime(entry.at, true)} ${escapeHtml(entry.reason)}`).join(' / ')}</p>` : ''}
      </div>
    </details>`;
  }

  function purchaseEditor(item){
    const opts=[['','未入力'],['as-planned','予定どおり'],['partial','一部購入'],['sold-out','完売'],['none','購入なし'],['other','その他']];
    return `<div class="purchase-editor"><p>予定額: ${item.plannedAmount==null?'不明':escapeHtml(item.plannedAmount)+'円'} ${escapeHtml(item.plannedPurchase||'')}</p>
      <label>購入状況<select data-purchase-status>${opts.map(([v,label])=>`<option value="${v}"${(item.purchaseStatus||'')===v?' selected':''}>${label}</option>`).join('')}</select></label>
      <label>実額（円・不明は空欄）<input data-purchase-amount type="number" inputmode="numeric" min="0" max="100000000" value="${item.actualAmount==null?'':escapeHtml(item.actualAmount)}"></label>
      <button type="button" class="secondary-button" data-purchase-save data-id="${escapeHtml(item.id)}">購入記録の修正</button></div>`;
  }

  function timeRow(item, field, label) {
    const value = item[field];
    const editing = editingTime && editingTime.id === item.id && editingTime.field === field;
    if (editing) {
      return `<div class="time-editor" data-time-editor="${escapeHtml(field)}">
        <label><span>${escapeHtml(label)}を修正</span><input data-time-edit-input type="datetime-local" step="1" value="${escapeHtml(formatDateTime(value))}"></label>
        <div class="time-editor-actions">
          <button type="button" class="time-save" data-time-save data-id="${escapeHtml(item.id)}" data-time-field="${escapeHtml(field)}">変更を保存</button>
          <button type="button" data-time-cancel>キャンセル</button>
        </div>
      </div>`;
    }
    return `<div class="time-display-row">
      <span class="time-label">${escapeHtml(label)}</span>
      <time${value ? ` datetime="${escapeHtml(value)}"` : ''}>${escapeHtml(formatRouteTime(value))}</time>
      ${value ? `<button type="button" data-time-edit data-id="${escapeHtml(item.id)}" data-time-field="${escapeHtml(field)}">修正</button>` : ''}
    </div>`;
  }

  function renderRoute() {
    const openIds = new Set($$('.route-card[open]').map(card => card.dataset.itemId));
    const fullItems = Core.displayRoute(state);
    let items = fullItems;
    if (routeFilter === 'open') items = items.filter(item => !item.collectedAt && !item.skipped);
    if (routeFilter === 'done') items = items.filter(item => item.collectedAt);
    if (routeFilter === 'skipped') items = items.filter(item => item.skipped);
    $('#route-list').innerHTML = items.length ? items.map(item => routeCard(item, fullItems.findIndex(candidate => candidate.id === item.id))).join('') : '<div class="empty-state">該当する項目はありません。</div>';
    $$('.route-card').forEach(card => { if (openIds.has(card.dataset.itemId)) card.open = true; });
    $('#route-count').textContent = `${items.length}件`;
    $$('.filter-chip').forEach(button => button.classList.toggle('active', button.dataset.filter === routeFilter));
  }

  function renderData() {
    $('#session-label').textContent = `${state.date} / ${state.personLabel || state.executorId}`;
    const items=state.route.filter(isCircle);
    const visitRows=items.flatMap(i=>[i,...(i.previousVisits||[])]);
    const spent=visitRows.reduce((sum,i)=>sum+(Number.isSafeInteger(i.actualAmount)?i.actualAmount:0),0);
    const estimated=visitRows.reduce((sum,i)=>sum+(i.collectedAt&&i.actualAmount==null&&i.purchaseStatus==='as-planned'&&Number.isSafeInteger(i.plannedAmount)?i.plannedAmount:0),0);
    const unknown=visitRows.filter(i=>i.collectedAt&&i.actualAmount==null&&!(i.purchaseStatus==='as-planned'&&Number.isSafeInteger(i.plannedAmount))).length;
    $('#budget-label').textContent=`実額 ${spent.toLocaleString('ja-JP')}円${estimated?'＋予定どおり推定 '+estimated.toLocaleString('ja-JP')+'円':''}${unknown?'（不明 '+unknown+'件あり）':''}${state.budget==null?'': ' / 予算 '+state.budget.toLocaleString('ja-JP')+'円'}`;
    $('#session-existing').innerHTML=Object.entries(book.sessions).map(([k,v])=>`<option value="${escapeHtml(k)}"${k===book.active?' selected':''}>${escapeHtml(v.date+' / '+v.executorId+' / '+v.planId)}</option>`).join('');
    $('#session-plan').value=state.planId;$('#session-person').value=state.executorId;$('#session-day').value=state.date;$('#session-budget').value=state.budget??'';
    let previous=null;try{previous=localStorage.getItem(STORAGE_KEY+'-previous');}catch(e){}
    $('#export-recovery').disabled=!badStorage&&!book.recoveries.length&&!previous;

    const visibleRoute = Core.displayRoute(state);
    $('#summary-start').textContent = state.startedAt ? formatTime(state.startedAt, true) : '未開始';
    $('#summary-done').textContent = `${visibleRoute.filter(item => item.collectedAt).length}件`;
    $('#summary-skip').textContent = `${visibleRoute.filter(item => item.skipped).length}件`;
    $('#summary-open').textContent = `${visibleRoute.filter(item => !item.collectedAt && !item.skipped).length}件`;
    const branch = Core.branchInfo(state);
    $('#branch-review-card').hidden = !(branch && branch.selected);
    if (branch && branch.selected) $('#branch-review-summary').textContent = `${branch.eventName} / ${branch.selected.routeName}`;
  }

  function render() {
    updateClock();
    renderMain();
    renderRoute();
    renderData();
  }

  function updateClock() {
    $('#clock').textContent = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  }

  function perform(action, message) {
    try {
      if(loadError)throw Error('保存データの問題を先に解決してください。');
      Core.applyAction(state, action);
      const saved=saveState();
      render();
      if (saved && message) showNotice(message);
    } catch (error) {
      showNotice(error.message || '操作に失敗しました。', true);
    }
  }

  function switchView(view) {
    currentView = view;
    $$('.view').forEach(section => { section.hidden = section.id !== `view-${view}`; });
    $$('.nav-button').forEach(button => {
      const active = button.dataset.view === view;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
  }

  function download(name, contents, mime) {
    const blob = new Blob([contents], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function stamp() {
    const date = new Date();
    const pad = number => String(number).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}`;
  }

  async function readFile(file) {
    if (!file) throw new Error('ファイルが選択されていません。');
    return file.text();
  }

  document.addEventListener('click', event => {
    const viewButton = event.target.closest('[data-view]');
    if (viewButton) { switchView(viewButton.dataset.view); return; }
    const filter = event.target.closest('[data-filter]');
    if (filter) { routeFilter = filter.dataset.filter; renderRoute(); return; }
    const timeEdit = event.target.closest('[data-time-edit]');
    if (timeEdit) {
      editingTime = { id: timeEdit.dataset.id, field: timeEdit.dataset.timeField };
      renderRoute();
      return;
    }
    if (event.target.closest('[data-time-cancel]')) {
      editingTime = null;
      renderRoute();
      return;
    }
    const timeSave = event.target.closest('[data-time-save]');
    if (timeSave) {
      const editor = timeSave.closest('[data-time-editor]');
      const value = editor.querySelector('[data-time-edit-input]').value;
      if (!value) { showNotice('修正する時刻を入力してください。', true); return; }
      editingTime = null;
      perform({ type: 'set-time', id: timeSave.dataset.id, field: timeSave.dataset.timeField, value, label: '時刻修正' }, '時刻を修正しました。');
      return;
    }
    const branchOption = event.target.closest('[data-branch-option]');
    if (branchOption) {
      const info = Core.branchInfo(state);
      const option = info && info.branch.options.find(candidate => candidate.optionId === branchOption.dataset.branchOption);
      if (!option) { showNotice('選択したルートが見つかりません。', true); return; }
      const next = option.itemIds.map(id => state.route.find(item => item.id === id)).filter(item => item && !item.collectedAt && !item.skipped).slice(0, 3);
      const details = [`状況: ${option.conditionLabel || '指定なし'}`, `行動: ${option.actionLabel || option.label}`, `ルート: ${option.routeName}`, `次: ${next.length ? next.map(item => item.name).join(' → ') : '未処理項目なし'}`, '', 'これまでの記録は保持されます。', '未選択ルートの項目は自動処理されません。', '', 'このルートに決定しますか？'].join('\n');
      if (!window.confirm(details)) return;
      branchReviewOpen = false;
      perform({ type: 'select-branch', optionId: option.optionId, label: 'ルート判断' }, `${option.routeName}に切り替えました。`);
      return;
    }
    if (event.target.closest('[data-branch-cancel]')) {
      branchReviewOpen = false;
      renderMain();
      return;
    }
    const editExtra=event.target.closest('[data-extra-edit-save]');
    if(editExtra){const el=editExtra.closest('details.purchase-editor');perform({type:'set-details',id:editExtra.dataset.id,value:{name:el.querySelector('[data-extra-edit-name]').value,placement:el.querySelector('[data-extra-edit-placement]').value}},'補足を保存しました。');return;}
    const purchase=event.target.closest('[data-purchase-save]');
    if(purchase){const el=purchase.closest('.purchase-editor'),status=el.querySelector('[data-purchase-status]').value;
      const raw=el.querySelector('[data-purchase-amount]').value;
      perform({type:'set-purchase',id:purchase.dataset.id,status:status||null,amount:raw===''?null:Number(raw)},'購入記録を更新しました。');return;}
    const zero=event.target.closest('[data-queue-zero]');
    if(zero){perform({type:'set-queue',id:zero.dataset.id,value:0});return;}
    const itemAction = event.target.closest('[data-item-action]');
    if (itemAction) {
      const type = itemAction.dataset.itemAction;
      if (type === 'clear-arrival' && !window.confirm('到着記録を削除すると回収記録も削除されます。削除しますか？')) return;
      if (type === 'clear-collected' && !window.confirm('回収記録を削除しますか？')) return;
      perform({ type, id: itemAction.dataset.id, label: itemAction.textContent.trim() });
      return;
    }
    const jump = event.target.closest('[data-jump-id]');
    if (jump) {
      switchView('route');
      setTimeout(() => {
        const card = $(`.route-card summary`);
        const target = $$(`.route-card`).find(el => el.querySelector(`[data-id="${CSS.escape(jump.dataset.jumpId)}"]`));
        if (target) { target.open = true; target.scrollIntoView({ block: 'center' }); }
        else if (card) card.scrollIntoView({ block: 'center' });
      }, 0);
    }
  });

  document.addEventListener('input',event=>{
    if(event.target.matches('[data-queue-slider]')) {
      const label=event.target.closest('.queue-control').querySelector('[data-queue-label]');
      label.textContent=Core.QUEUE_STEPS[Number(event.target.value)]+'人（選択中）';
    }
  });
  document.addEventListener('change', event => {
    if(event.target.matches('[data-skip-reason]')){perform({type:'set-skip-reason',id:event.target.dataset.id,value:event.target.value});return;}
    if (event.target.matches('[data-queue-slider]')) {
      const value = Core.QUEUE_STEPS[Number(event.target.value)];
      perform({ type: 'set-queue', id: event.target.dataset.queueId, value, label: '列人数変更' });
    }
  });

  document.addEventListener('click', event => {
    const status = event.target.closest('[data-queue-status]');
    if (status) perform({ type: 'set-queue-status', id: status.dataset.id, value: status.dataset.queueStatus, label: '列人数状態変更' });
  });

  $('#add-unplanned').addEventListener('click', () => perform({ type: 'add-unplanned', label: '予定外到着' }, '予定外の到着を記録しました。'));
  $('#add-detailed-unplanned').addEventListener('click',()=>{
    const id=$('#extra-id').value.trim(),name=$('#extra-name').value.trim(),placement=$('#extra-placement').value.trim(),assignedTo=$('#extra-assigned').value.trim();
    if(id&&state.route.some(i=>i.id===id)){perform({type:'arrive',id},'既存の項目を再訪しました。');}
    else perform({type:'add-unplanned',item:{id:id||undefined,name:name||undefined,placement:placement||undefined,assignedTo:assignedTo||undefined,assignedDate:state.date},label:'予定外到着'},'予定外の到着を記録しました。');
  });
  $('#undo').addEventListener('click', () => {
    if(loadError){showNotice('保存データの問題を先に解決してください。',true);return;}
    const label = Core.undo(state);
    if (!label) return;
    const saved=saveState(); render(); if(saved)showNotice(`「${label}」を戻しました。`);
  });
  $('#review-branch').addEventListener('click', () => {
    branchReviewOpen = true;
    switchView('main');
    renderMain();
  });
  $('[data-action="start"]').addEventListener('click', () => perform({ type: 'start', label: '巡回開始' }, '巡回を開始しました。'));

  function sessionChanged(){
    branchReviewOpen=false;editingTime=null;routeFilter='all';saveState();render();switchView('main');
  }
  $('#session-settings').addEventListener('click',()=>switchView('data'));
  $('#session-existing').addEventListener('change',e=>{
    const selected=book.sessions[e.target.value];if(!selected)return;
    $('#session-plan').value=selected.planId;$('#session-person').value=selected.executorId;$('#session-day').value=selected.date;
  });
  $('#switch-session').addEventListener('click',()=>{
    try{if(loadError)throw Error('保存データの問題を先に解決してください。');
      state=Sessions.select(book,{planId:$('#session-plan').value,executorId:$('#session-person').value,date:$('#session-day').value});
      sessionChanged();
    }catch(e){showNotice(e.message,true);}
  });
  $('#save-budget').addEventListener('click',()=>{try{
    if(loadError)throw Error('保存データの問題を先に解決してください。');
    const raw=$('#session-budget').value;state.budget=Sessions.budget(raw===''?null:Number(raw));const saved=saveState();renderData();if(saved) showNotice('担当予算を保存しました。');
    }catch(e){showNotice(e.message,true);}});
  function exportName(prefix,ext){return `c109_${prefix}_${state.executorId.replace(/[^\p{L}\p{N}_-]/gu,'_')}_${state.date}_${stamp()}.${ext}`;}
  $('#export-csv').addEventListener('click', () => download(exportName('log','csv'), Core.exportCsv(state), 'text/csv;charset=utf-8'));
  $('#export-json').addEventListener('click', () => download(exportName('backup','json'), JSON.stringify(state, null, 2), 'application/json'));
  $('#export-all').addEventListener('click',()=>download(`c109_all_${stamp()}.json`,JSON.stringify(book,null,2),'application/json'));
  $('#export-recovery').addEventListener('click',()=>{
    const prior=badStorage||localStorage.getItem(STORAGE_KEY+'-previous');
    const last=book.recoveries[book.recoveries.length-1];
    const data=badStorage|| (last?JSON.stringify(last.state,null,2):prior);
    if(data)download(`c109_recovery_${stamp()}.json`,data,'application/json');
  });
  function handleLoadError(e){showNotice(e.message||'読み込めませんでした。',true);}
  function requireEmpty(){if(loadError)throw Error('保存データの問題を先に解決してください。');if(Sessions.hasRecords(state))throw Error('記録済みのセッションへの計画取込を拒否しました。新しい計画IDまたは空のセッションに切り替えてください。');}
  $('#person-plan-input').addEventListener('change',async event=>{
    try{if(loadError)throw Error('保存データの問題を先に解決してください。');
      const incoming=JSON.parse(await readFile(event.target.files[0]));const preview=Sessions.parsePersonPlan(incoming);
      if(!confirm(`担当 ${incoming.executorId} / ${preview.length} 日分 / 合計 ${preview.reduce((n,s)=>n+s.route.length,0)}件。計画を追加しますか？記録済みのセッションは置換しません。`))return;
      state=Sessions.installPlan(book,incoming);sessionChanged();
    }catch(e){handleLoadError(e);}finally{event.target.value='';}
  });
  $('#csv-input').addEventListener('change', async event => {
    try {
      requireEmpty();const route = Core.parseCsv(await readFile(event.target.files[0]));
      Sessions.validateRoute(route,true);
      if(route.some(i=>(i.assignedTo&&i.assignedTo!==state.executorId)||(i.assignedDate&&i.assignedDate!==state.date)))throw Error('CSV内の担当・日付が現在のセッションと一致しません。');
      if (!confirm(`${state.date}・${state.executorId}の空セッションに${route.length}件を読み込みますか？`)) return;
      state=Sessions.replaceActive(book,Sessions.stateFor(state,route,state.budget));sessionChanged();
    } catch (error) { handleLoadError(error); }
    finally { event.target.value = ''; }
  });
  $('#route-package-input').addEventListener('change', async event => {
    try {
      requireEmpty();const routePackage=Core.normalizeBranchPackage(JSON.parse(await readFile(event.target.files[0])));
      if(!confirm(`${state.date}・${state.executorId}の空セッションに分岐ルートを読み込みますか？`))return;
      state=Sessions.replaceActive(book,Sessions.decorate(Core.createBranchState(routePackage),state,state.budget));sessionChanged();
    }catch(error){handleLoadError(error);}finally{event.target.value='';}
  });
  $('#json-input').addEventListener('change', async event => {
    try {
      const input=JSON.parse(await readFile(event.target.files[0]));
      if(input.format===Sessions.FORMAT){
        const next=Sessions.normalizeBook(input);
        if(!confirm(`全日バックアップ（${Object.keys(next.sessions).length}セッション）で端末の記録を置き換えます。よろしいですか？`))return;
        localStorage.setItem(STORAGE_KEY+'-previous',badStorage||JSON.stringify(book));book=next;state=Sessions.active(book);
      }else{
        const next=Sessions.normalize(input,state);
        if(!loadError&&Sessions.key(next)!==book.active)throw Error('日付・担当・計画が一致しません。先に該当セッションへ切り替えてください。');
        if(!confirm('現在の記録をバックアップで置き換えます。よろしいですか？'))return;
        if(loadError){localStorage.setItem(STORAGE_KEY+'-previous',badStorage||JSON.stringify(book));book=Sessions.createBook(next);state=Sessions.active(book);}
        else state=Sessions.restoreSession(book,next);
      }
      loadError=null;badStorage=null;sessionChanged();
    }catch(error){handleLoadError(error);}finally{event.target.value='';}
  });

  window.addEventListener('pagehide', saveState);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
  setInterval(() => { updateClock(); if (currentView === 'main' && !document.activeElement?.matches('input,select,button')) renderMain(); }, 60000);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./service-worker.js').catch(error => console.error('Service Worker:', error)));
  }

  render();
  if(loadError){$('#save-status').textContent='保存停止';$('#save-status').classList.add('error');showNotice('保存データを読み込めませんでした。データ画面から元データを保存できます。',true);}
})();
