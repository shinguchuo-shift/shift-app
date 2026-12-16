/**
 * 店長画面。
 * タブ：提出状況／シフト表／自動作成／スキル。
 * データは mgr.load で一度に取り、自動作成はこのブラウザで動かす（GAS の時間を使わない）。
 */

import { call, callRetry, ApiError, isMock } from './api.js?v=7';
import * as liffAuth from './liff-auth.js?v=1';
import { generate, generateWithSeats, fillSeats, expandFrames, checksAll, sidesOf, isTrainee, endLimitOf, levelOf,
  needAt, busyOn, LEVEL_LABEL, dayLenOf, needsHelp, canOpen } from './scheduler.js?v=9';

const $ = id => document.getElementById(id);

/** シートの値を画面に出す前に必ず通す。名前・備考・メモは店長が自由に書ける。 */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 閉店の 24:00 を 00:00 と出すと分かりにくいので、24 を超えないかぎりそのまま出す
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const hourLabel = m => { const h = Math.floor(m / 60) % 24; return h === 0 ? 24 : h; };
const SIDE = { hall: 'ホール', kitchen: 'キッチン' };

let D = null;          // mgr.load の結果
let shifts = [];       // 画面上のシフト
let stale = false;     // 希望やルールが変わって作り直しが要る状態
let dirty = false;     // 手直ししたが、まだ保存していない
let showAll = false;   // 追加するとき、希望を出していない人も出す
let extraRows = {};    // シフト表で「＋行を追加」した数（日付 → 行数）。画面だけのもの
let tab = 'sub';

/* ---------- 起動 ---------- */

init();

async function init() {
  $('state').textContent = 'LINEにログインしています…';
  try {
    await liffAuth.start('manager');
  } catch (err) {
    $('state').className = 'state err';
    $('state').textContent = 'LINEとの連携に失敗しました：' + err.message;
    return;
  }

  // GAS は往復だけで1.5秒、シートを読むと5秒前後かかる。
  // 何も変わらないと「固まった」と思われるので、経過を出し続ける。
  const t0 = Date.now();
  const paint = () => {
    const el = $('state');
    if (!el) return false;
    const sec = Math.round((Date.now() - t0) / 1000);
    el.innerHTML = 'スプレッドシートを読んでいます…'
      + '<br><span style="font-size:12px;color:var(--sub)">'
      + (sec ? `${sec}秒経過` : '5秒ほどかかります')
      + (sec >= 8 ? '（初回は時間がかかります）' : '') + '</span>';
    return true;
  };
  paint();   // タイマーが絞られる環境でも、最初の1回は必ず出す
  const tick = setInterval(() => { if (!paint()) clearInterval(tick); }, 400);

  try {
    D = await call('mgr.load', {}, auth());
    shifts = D.shifts.slice();
    $('title').textContent = `${D.settings.storeName} シフト作成`;
    renderHeader();
    $('tabs').classList.remove('hidden');
    document.querySelectorAll('.tab').forEach(b => b.onclick = () => show(b.dataset.tab));
    show('sub');
    if (isMock()) mockScene();
  } catch (err) {
    const el = $('state');
    if (!el) return;
    el.className = 'state err';

    // 権限まわりは原因が分かるように出し分ける
    const guide = {
      needsLink: ['この画面を使う準備ができていません',
        'スタッフ画面で招待コードを入れて、LINEアカウントを結びつけてください。'],
      forbidden: ['権限がありません',
        'この画面は店長だけが使えます。スタッフ一覧の「権限」が「店長」になっているか確認してください。'],
      noToken: ['LINEからログインしてください',
        'LINEのトークに貼ったリンクから開いてください。'],
      invalidToken: ['ログインし直してください',
        'LINEのログインの期限が切れています。下のボタンでログインし直してください。']
    }[err.code];

    el.innerHTML = guide
      ? `<b>${esc(guide[0])}</b><br><span style="color:var(--sub)">${esc(guide[1])}</span>`
      : `<b>読み込めませんでした</b><br><span style="color:var(--sub)">${esc(err.message)}</span>`
        + `<div class="acts" style="justify-content:center;margin-top:14px">`
        + `<button class="btn ghost" id="retry">もう一度試す</button></div>`;
    if (err.code === 'invalidToken' && liffAuth.isReady()) {
      el.innerHTML += `<div class="acts" style="justify-content:center;margin-top:14px">`
        + `<button class="btn" id="relogin">ログインし直す</button></div>`;
      $('relogin').onclick = () => liffAuth.relogin();
    }
    if ($('retry')) $('retry').onclick = () => location.reload();
  } finally {
    clearInterval(tick);
  }
}

/**
 * 見出し。いま見ている週を文字で出す。
 * 週の切り替えは「スキル」タブの「対象の月と週」でする（上にプルダウンがあると分かりにくい、というオーナーの声）。
 */
function renderHeader() {
  $('sub').innerHTML = `いま見ている週：<b>${fmt(D.period.startDate)}〜${fmt(D.period.endDate)}</b>`
    + `（${statusLabel(D.period.status)}）`
    + ` <a href="#" id="toWeekPick" class="small">週を切り替える</a>`
    + ` <span class="small">スタッフ${D.staff.length}名</span>`;
  $('toWeekPick').onclick = e => { e.preventDefault(); show('skill'); };
}

/** 週のプルダウン（「対象の月と週」の欄に置く）。 */
function weekPicker() {
  const opts = (D.weeks || []).map(w =>
    `<option value="${w.id}"${w.id === D.period.id ? ' selected' : ''}>`
    + `${fmt(w.startDate)}〜${fmt(w.endDate)}（${statusLabel(w.status)}）</option>`).join('');
  return `<label>見る週<select id="weekSel">${opts}</select></label>`;
}

const fmt = d => { const a = String(d).split('-'); return `${+a[1]}/${+a[2]}`; };

/** 別の週に切り替える。手直しが未保存なら止める。 */
async function switchWeek(id) {
  if (id === D.period.id) return;
  if (dirty && !confirmLeave()) { if ($('weekSel')) $('weekSel').value = D.period.id; return; }
  const keep = tab;
  $('body').innerHTML = '<div class="state">切り替えています…</div>';
  try {
    D = await call('mgr.load', { periodId: id }, auth());
    shifts = D.shifts.slice();
    extraRows = {};
    dirty = false; stale = false;
    renderHeader();
    show(keep);
  } catch (err) {
    $('body').innerHTML = `<div class="state err">切り替えられませんでした：${esc(err.message)}</div>`;
  }
}

function confirmLeave() {
  toast('保存していない手直しがあります。もう一度選ぶと捨てて切り替えます');
  if (confirmLeave.armed) { confirmLeave.armed = false; return true; }
  confirmLeave.armed = true;
  setTimeout(() => { confirmLeave.armed = false; }, 6000);
  return false;
}

function fmtRange() {
  const a = D.days[0], b = D.days[6];
  return `${a.label}（${a.wd}）〜${b.label}（${b.wd}）`;
}
const statusLabel = s =>
  ({ draft: '準備中', open: '受付中', closed: '〆切後', published: '確定・配信済み' }[s] || s);

function show(t) {
  tab = t;
  document.querySelectorAll('.tab').forEach(b =>
    b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  ({ sub: renderSub, sheet: renderSheet, auto: renderAuto, skill: renderSkill }[t])();
  window.scrollTo({ top: 0 });
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

/* ---------- 入力をつくる ---------- */

/** scheduler に渡す形に整える。 */
function schedulerInput() {
  return {
    days: D.days, slots: D.slots, grid: D.settings.grid,
    staff: D.staff, requests: D.requests,
    demand: D.demand, frames: D.frames || [], busy: D.busy || [], peaks: D.settings.peaks,
    seats: shifts,                       // シフト表に置いた枠（空き枠を含む）。その日の必要人数になる
    prevClose: D.prevClose || [],        // 前の週の最終日にラストだった人（初日のオープンに入れない）
    openMin: D.settings.openMin,
    weekendPeakBoost: D.settings.weekendPeakBoost,
    rules: D.rules, ruleLevels: D.ruleLevels,
    minLen: D.settings.minLen, maxLen: D.settings.maxLen,
    closeMin: D.settings.closeMin,
    typeEndLimit: D.settings.typeEndLimit || {}
  };
}

const staffById = id => D.staff.find(s => s.id === id);

/** API に添える認証情報。LIFF を使っていなければ null が入るだけ。 */
const auth = () => ({ idToken: liffAuth.getIdToken() });

/** その人が、その日に出られると言っている時間。無ければ null。 */
const requestOf = (staffId, date) => (D.requests[staffId] || {})[date] || null;

/** その人が今週入っている日数（同じ日に2つでも1日）。exceptDate の日は数えない。 */
const workDaysOf = (staffId, exceptDate) =>
  new Set(shifts.filter(x => x.staffId === staffId && x.date !== exceptDate).map(x => x.date)).size;

/** 週に入れる日数（空・0なら上限なし）。 */
const daysMaxText = s => Number(s.daysMax) > 0 ? `週${s.daysMax}日まで` : '';

/** 人が入っているシフトだけ（空き枠を除く）。 */
const filled = () => shifts.filter(x => x.staffId);

/** 希望の外に入っているか（店長が意図して入れた分と、事故を見分けるため）。 */
function isOutOfRequest(s) {
  if (!s.staffId) return false;                      // 空き枠
  const r = requestOf(s.staffId, s.date);
  return !r || s.start < r.start || s.end > r.end;
}

/** 担当業務の表示名。 */
const DUTY = { hall: 'ホール', kitchen: 'キッチン', both: '両方', trainee: '研修中' };

/** 1日の勤務時間の短い表示（「4時間」「3〜8時間」）。 */
const dayLenText = (s, day) => {
  const d = dayLenOf(s, schedulerInput(), day);
  return d.min === d.max ? `${d.min / 60}時間` : `${d.min / 60}〜${d.max / 60}時間`;
};

/** 平日・土日・祝日で最長が違えば「平日8・土日6・祝日6」のように出す。同じなら空。 */
const dayMaxByText = s => {
  const by = s.dayMaxBy || {};
  const v = ['weekday', 'weekend', 'holiday'].map(k => Number(by[k]) || s.dayMax);
  return v[0] === v[1] && v[1] === v[2] ? '' : `平日${v[0] / 60}・土日${v[1] / 60}・祝日${v[2] / 60}時間まで`;
};

/** スキルの短い表示。「両方・一人前」のように。 */
const skillText = s => `${DUTY[s.duty] || s.duty}・${LEVEL_LABEL[levelOf(s)]}`;

/** スキルの札（担当業務＋レベル。レベルで色を変える）。 */
const skillTags = s => `<span class="lv${isTrainee(s) ? ' l1' : ''}">${DUTY[s.duty] || s.duty}</span>`
  + `<span class="lv l${levelOf(s)}">${LEVEL_LABEL[levelOf(s)]}</span>`;

/** 土・日・祝日の色分け。祝日は日曜と同じ赤。 */
const dayClass = d => d.dow === 6 || d.dayType === 'holiday' ? 'sun' : d.dow === 5 ? 'sat' : '';

/** その日・その side・その slot の必要人数（平日／土日／祝日の表＋ピーク加算＋繁忙期）。 */
const need = (day, side, i) => needAt(schedulerInput(), day, side, i);

/** その日の不足（人×コマ）と必要総数。 */
function dayShort(day) {
  let short = 0, total = 0;
  for (const side of ['hall', 'kitchen']) {
    for (let i = 0; i < D.slots.length; i++) {
      const n = need(day, side, i);
      total += n;
      const c = shifts.filter(x => x.staffId && x.date === day.date && x.side === side
        && x.start <= D.slots[i] && D.slots[i] < x.end).length;
      short += Math.max(0, n - c);
    }
  }
  return { short, total };
}

/* ---------- ① 提出状況 ---------- */

function renderSub() {
  const submitted = D.staff.filter(s => D.submissions[s.id]);
  const missing = D.staff.filter(s => !D.submissions[s.id]);
  const byWeek = submitted.filter(s => D.submissions[s.id].source !== 'month');
  const byMonth = submitted.filter(s => D.submissions[s.id].source === 'month');
  const pct = Math.round(submitted.length / D.staff.length * 100);
  const chip = (s, cls, tag) => `<span class="chip ${cls}">${esc(s.name)}${tag ? `<small>${tag}</small>` : ''}</span>`;

  $('body').innerHTML = `
    <div class="card">
      <h2>提出状況</h2>
      <p class="lead">〆切までに希望を出した人。未提出の人にだけリマインドを送ります。</p>
      <div class="kpis">
        <div class="kpi"><span>提出済み</span><b>${submitted.length} / ${D.staff.length}</b></div>
        <div class="kpi"><span>うち週を出した</span><b>${byWeek.length}</b></div>
        <div class="kpi"><span>うち月の希望のまま</span><b>${byMonth.length}</b></div>
        <div class="kpi"><span>未提出</span><b>${missing.length}</b></div>
      </div>
      <div class="bar"><i style="width:${pct}%"></i></div>
    </div>

    <div class="card">
      <h2>提出した人（${submitted.length}人）</h2>
      <p class="lead">「月」の印は、週の確認は出していないが月の希望を出している人です（月の希望がそのまま使われます）。</p>
      <div class="people">${
        submitted.length
          ? byWeek.map(s => chip(s, 'ok', D.submissions[s.id].method === 'proxy' ? '店長' : '')).join('')
            + byMonth.map(s => chip(s, 'ok', '月')).join('')
          : '<p class="lead">まだ誰も出していません。</p>'}</div>
    </div>

    <div class="card">
      <h2>未提出の人（${missing.length}人）</h2>
      <p class="lead">${missing.length ? '声をかける、またはリマインドを送ってください。電話などで聞いた人は、名前を押すと代わりに入力できます。' : '全員から届いています。'}</p>
      <div class="people">${
        missing.length
          ? missing.map(s => `<span class="chip no tap" data-wish="${esc(s.id)}" role="button">${esc(s.name)}</span>`).join('')
          : '<p class="okline">全員提出済みです。</p>'}</div>
    </div>

    <div class="card">
      <h2>出された希望</h2>
      <p class="lead">誰が、どの日の何時から何時まで出られるか。名前の下の「月」は、月の希望をそのまま使っている人、「店長入力」は店長が代わりに入れた人です。
        <b>名前を押すと、その人の希望を代わりに入力・修正できます</b>（電話で聞いた人など）。</p>
      <div class="sheet">${requestTable()}</div>
    </div>`;

  // 名前を押すと、その人の希望を店長が代わりに入れるパネル
  document.querySelectorAll('[data-wish]').forEach(el => el.onclick = () => openWishPanel(el.dataset.wish));
}

/**
 * 店長がスタッフの代わりに希望を入れる（電話などで聞いた人の分。2026-12-13 オーナー要望）。
 * 今の希望（週・月）を初期値に出し、保存すると週の希望として「店長が入力」で記録する。
 */
function openWishPanel(staffId) {
  const who = staffById(staffId);
  if (!who) return;
  const { openMin, grid } = D.settings;
  const limit = endLimitOf(who, schedulerInput());       // 高校生は22時まで
  const req = D.requests[staffId] || {};

  const rows = D.days.map(d => {
    const r = req[d.date];
    const a = r ? r.start : openMin, b = r ? Math.min(r.end, limit) : limit;
    return `<tr data-day="${d.date}">
      <th class="${dayClass(d)}">${d.label}（${d.wd}）</th>
      <td><label class="wchk"><input type="checkbox" data-on${r ? ' checked' : ''}>出られる</label></td>
      <td><select data-s${r ? '' : ' disabled'}>${timeOptions(openMin, limit - grid, a)}</select>
        〜 <select data-e${r ? '' : ' disabled'}>${timeOptions(openMin + grid, limit, b)}</select></td>
    </tr>`;
  }).join('');

  openPanel(`${who.name}さんの希望を代わりに入力`, `
    <p class="lead">電話などで聞いた希望を入れます。保存すると「提出済み（店長が入力）」になり、自動作成に使われます。</p>
    <table class="wishtbl">${rows}</table>
    <p class="lead" id="wWarn"></p>
    <div class="acts"><button class="btn" id="wOk">この希望で保存</button></div>`);

  const panel = $('panel');
  panel.querySelectorAll('tr[data-day]').forEach(tr => {
    tr.querySelector('[data-on]').onchange = e => {
      tr.querySelectorAll('select').forEach(x => x.disabled = !e.target.checked);
    };
  });

  $('wOk').onclick = async () => {
    const days = [];
    let bad = false;
    panel.querySelectorAll('tr[data-day]').forEach(tr => {
      if (!tr.querySelector('[data-on]').checked) return;
      const start = Number(tr.querySelector('[data-s]').value), end = Number(tr.querySelector('[data-e]').value);
      if (end <= start) bad = true;
      days.push({ date: tr.dataset.day, start, end });
    });
    if (bad) { $('wWarn').innerHTML = '<span class="warn">終了は開始より後にしてください</span>'; return; }
    $('wOk').disabled = true;
    $('wOk').textContent = '保存しています…';
    try {
      await callRetry('mgr.submitFor', { periodId: D.period.id, staffId, days }, auth());
      D.requests[staffId] = Object.fromEntries(days.map(x => [x.date, { start: x.start, end: x.end }]));
      D.submissions[staffId] = { method: 'proxy', at: new Date().toISOString(), source: 'week' };
      if (shifts.length) stale = true;                 // 希望が変わったので作り直しの案内を出す
      closePanel();
      renderSub();
      toast(`${who.name}さんの希望を保存しました（${days.length}日）`);
    } catch (err) {
      $('wOk').disabled = false;
      $('wOk').textContent = 'この希望で保存';
      toast('保存できませんでした：' + err.message);
    }
  };
}

/**
 * 希望の一覧。行＝スタッフ、列＝曜日。
 * 店長が「この日は誰が出られるんやったっけ」を一目で見るための表。
 */
function requestTable() {
  // 出られる日が多い人を上に。未提出は最後にまとめる
  const order = D.staff.slice().sort((a, b) => {
    const sa = D.submissions[a.id] ? 1 : 0, sb = D.submissions[b.id] ? 1 : 0;
    if (sa !== sb) return sb - sa;
    return Object.keys(D.requests[b.id] || {}).length - Object.keys(D.requests[a.id] || {}).length;
  });

  const head = '<tr><th class="who">名前</th>'
    + D.days.map(d => {
      const cls = dayClass(d);
      return `<th class="${cls}">${d.label}<br><small>${d.wd}</small></th>`;
    }).join('')
    + '<th class="tot">合計</th></tr>';

  const rows = order.map(s => {
    const sub = D.submissions[s.id];
    const req = D.requests[s.id] || {};

    const nameCell = `<td class="who tap" data-wish="${esc(s.id)}" role="button">${esc(s.name)}`;
    if (!sub) {
      return `<tr class="unsub">${nameCell}</td>`
        + `<td colspan="${D.days.length}">未提出</td><td class="tot">−</td></tr>`;
    }

    let totalMin = 0, wishDays = 0;
    const cells = D.days.map(d => {
      const r = req[d.date];
      if (!r) return '<td class="off">休み</td>';
      totalMin += r.end - r.start;
      wishDays++;
      const cls = d.dow >= 5 ? 'we' : '';
      return `<td class="on ${cls}">${hm(r.start)}<br>${hm(r.end)}</td>`;
    }).join('');

    // 合計は「出られる日数（週に入れる日数）」。時間は参考
    return `<tr>${nameCell}`
      + `<small>${esc(s.type)}${sub.source === 'month' ? '・月' : ''}${sub.method === 'proxy' ? '・店長入力' : ''}</small></td>${cells}`
      + `<td class="tot">${wishDays}日${Number(s.daysMax) > 0 ? `<small>/週${s.daysMax}日</small>` : ''}`
      + `<br><small>${totalMin / 60}h</small></td></tr>`;
  }).join('');

  // 日ごとに何人出られるか
  const foot = '<tr class="sum"><td class="who">出られる人</td>'
    + D.days.map(d =>
      `<td>${D.staff.filter(s => (D.requests[s.id] || {})[d.date]).length}人</td>`).join('')
    + '<td class="tot"></td></tr>';

  return `<table class="req">${head}${rows}${foot}</table>`;
}

/* ---------- ② シフト表（紙の形） ---------- */

function renderSheet() {
  // シフトが空でも表は出す。空きマスを押して手で組めるようにするため
  // （ここで早く返してしまうと「全部消して手で組む」が成立しない）
  const empty = !shifts.length;

  const checks = checksAll(schedulerInput(), shifts);
  const errs = checks.reduce((a, c) => a + c.items.filter(i => i.level === 'error').length, 0);
  const warns = checks.reduce((a, c) => a + c.items.filter(i => i.level === 'warn').length, 0);

  const out = shifts.filter(isOutOfRequest).length;
  const empties = shifts.filter(x => !x.staffId).length;
  const hasFrames = (D.frames || []).length > 0;

  $('body').innerHTML = `
    ${stale ? `<div class="notice"><span>希望やルールが変わりました。作り直すと反映されます。</span>
      <button class="btn ghost sm" id="regen">作り直す</button></div>` : ''}
    ${dirty ? `<div class="notice"><span><b>手直しが保存されていません。</b>このまま閉じると元に戻ります。</span>
      <button class="btn sm" id="saveTop">保存する</button></div>` : ''}
    ${empty ? `<div class="notice"><span>シフトがありません。空いているマスを押して人を入れるか、自動作成で叩き台を作ってください。</span>
      <button class="btn sm" id="goAuto">自動作成へ</button></div>` : ''}
    <div class="card">
      <h2>週間シフト表</h2>
      <p class="lead">★は時間帯責任者。<b>バーを押すと時間を変えたり外したりできます。空いているマスを押すと人や空き枠を入れられます。</b>
        点線の「空き」は、まだ人が入っていない枠です（押すと入れる人を選べます）。
        各日の下の色の付いた行は手入力用です（手で足した人はここに入ります）。足りなければ「＋行を追加」。</p>
      <div class="acts seat-acts">
        ${hasFrames ? '<button class="btn ghost sm" id="placeSeats">曜日区分の枠を置き直す</button>' : ''}
        <button class="btn sm" id="fillSeats"${empties ? '' : ' disabled'}>空き枠に当てはめる</button>
      </div>
      <div class="kpis">
        <div class="kpi"><span>配置</span><b>${shifts.length - empties}件</b></div>
        ${empties ? `<div class="kpi warnbox"><span>空き枠</span><b>${empties}</b></div>` : ''}
        <div class="kpi"><span>要対応</span><b>${errs}</b></div>
        <div class="kpi"><span>注意</span><b>${warns}</b></div>
        ${out ? `<div class="kpi warnbox"><span>希望の外</span><b>${out}件</b></div>` : ''}
      </div>
      <div class="sheet">${weekTable()}</div>
      ${empty ? '' : `<div class="acts" style="margin-top:12px">
        <button class="btn ghost sm" id="clearAll">全部消して手で組む</button>
      </div>`}
    </div>
    <div class="card">
      <h2>個人別の勤務（この週）</h2>
      <p class="lead">いまのシフト表で、一人ずつ何日・何時間入っているか。「指定の日数」（週に入れる日数）を超えた人は赤で出します。
        「1日の時間」はスタッフシートの1日の最短〜最長です。</p>
      <div class="sheet">${personTotals()}</div>
    </div>
    <div class="card">
      <h2>チェック</h2>
      <p class="lead">「スキル」タブのルールと、各人のスキルカードをもとに確認しています。</p>
      ${checkList(checks)}
    </div>
    <div class="card">
      <h2>確定</h2>
      <p class="lead">確定すると、紙と同じ形のシートを出力します（印刷・PDFはそこから）。</p>
      <div class="acts">
        <button class="btn ghost" id="save">保存する</button>
        <button class="btn" id="publish">確定してシフト表を出力</button>
      </div>
    </div>`;

  if ($('regen')) $('regen').onclick = () => { runGenerate(); show('sheet'); };
  $('save').onclick = saveShifts;
  $('publish').onclick = publish;
  if ($('clearAll')) $('clearAll').onclick = clearAll;
  if ($('saveTop')) $('saveTop').onclick = saveShifts;
  if ($('goAuto')) $('goAuto').onclick = () => show('auto');

  document.querySelectorAll('td.nm').forEach(td => td.onclick = () => {
    const i = Number(td.dataset.i);
    if (shifts[i] && !shifts[i].staffId) openSeatPanel(i); else openBarPanel(i);
  });
  if ($('fillSeats')) $('fillSeats').onclick = () => {
    const before = shifts.filter(x => !x.staffId).length;
    shifts = fillSeats(schedulerInput(), shifts);
    const after = shifts.filter(x => !x.staffId).length;
    changed();
    toast(after ? `空き枠に当てはめました（${before - after}枠。まだ空き${after}枠）` : `空き枠に当てはめました（${before}枠）`);
  };
  if ($('placeSeats')) $('placeSeats').onclick = () => {
    const btn = $('placeSeats');
    if (btn.dataset.ok !== '1') {
      btn.dataset.ok = '1';
      btn.textContent = 'もう一度押すと、枠と枠に入った人を置き直します';
      setTimeout(() => { if ($('placeSeats')) { btn.dataset.ok = '0'; btn.textContent = '曜日区分の枠を置き直す'; } }, 5000);
      return;
    }
    // 枠（空き枠・枠に入った人）は置き直し、手で足した人（枠でない人）はそのまま残す
    shifts = shifts.filter(x => x.staffId && !x.frame && x.source !== 'seat').concat(expandFrames(schedulerInput()));
    changed();
    toast('曜日区分の枠を置きました。「空き枠に当てはめる」で人を入れられます');
  };
  document.querySelectorAll('td.blank.add').forEach(td =>
    td.onclick = () => openAddPanel(td.dataset.date, Number(td.dataset.min)));
  document.querySelectorAll('button.addrow').forEach(b => b.onclick = () => {
    extraRows[b.dataset.date] = (extraRows[b.dataset.date] || 0) + 1;
    const y = window.scrollY;
    renderSheet();
    window.scrollTo({ top: y });                   // 押した場所から動かさない
  });
}

/**
 * 個人別の勤務日数と勤務時間の合計（2026-12-13 オーナー要望）。
 * 同じ日に2回入っていても1日と数える。時間は両方足す。シフトの無い人は下にまとめる。
 */
function personTotals() {
  const hours = m => `${Math.round(m / 60 * 10) / 10}時間`;
  const tot = D.staff.map(s => {
    const mine = filled().filter(x => x.staffId === s.id);
    return { s, days: new Set(mine.map(x => x.date)).size, min: mine.reduce((a, x) => a + x.end - x.start, 0) };
  }).sort((a, b) => (b.min > 0) - (a.min > 0));
  const rows = tot.map(({ s, days, min }) => {
    const over = Number(s.daysMax) > 0 && days > Number(s.daysMax);
    return `<tr${min ? '' : ' class="none"'}><td class="who">${esc(s.name)}<small>${esc(s.type)}</small></td>`
      + `<td${over ? ' class="over"' : ''}>${min ? days + '日' : '−'}</td>`
      + `<td>${min ? hours(min) : '−'}</td>`
      + `<td>${Number(s.daysMax) > 0 ? `週${s.daysMax}日` : '<small>上限なし</small>'}</td>`
      + `<td>${dayLenText(s)}${dayMaxByText(s) ? `<br><small>${dayMaxByText(s)}</small>` : ''}</td></tr>`;
  }).join('');
  const all = tot.reduce((a, x) => a + x.min, 0);
  return `<table class="req ptot"><tr><th class="who">名前</th><th>勤務日数</th><th>勤務時間</th><th>指定の日数</th><th>1日の時間</th></tr>`
    + rows
    + `<tr class="sum"><td class="who">合計</td><td></td><td>${hours(all)}</td><td></td><td></td></tr></table>`;
}

/**
 * 説明書のスクショ用。見本モード（localhost の ?mock=）でだけ、
 * URL でタブやパネルを開けるようにする。公開ページでは動かない。
 *   ?tab=sheet|auto|skill  …タブを開く
 *   ?gen=1                 …自動作成を走らせて結果を出す
 *   ?panel=bar&i=0         …バーの編集パネル
 *   ?panel=add&date=2026-11-04&min=1140 …人を入れるパネル
 *   ?panel=seat&date=2026-11-04          …空き枠のパネル
 *   ?scroll=600            …下にずらす
 */
function mockScene() {
  const q = new URLSearchParams(location.search);
  if (q.get('tab')) show(q.get('tab'));
  if (q.get('gen') === '1') { const ms = runGenerate(); renderResult(ms); }
  if (q.get('panel') === 'bar') openBarPanel(Number(q.get('i') || 0));
  if (q.get('panel') === 'add') openAddPanel(q.get('date'), Number(q.get('min')));
  // 空き枠のパネル（i を省くと、指定した日の最初の空き枠）
  if (q.get('panel') === 'seat') {
    const i = q.get('i') !== null ? Number(q.get('i'))
      : shifts.findIndex(x => !x.staffId && (!q.get('date') || x.date === q.get('date')));
    if (i >= 0) openSeatPanel(i);
  }
  if (q.get('open') === 'checks') document.querySelectorAll('details.chk-day').forEach((d, i) => { if (i === 2) d.open = true; });
  if (q.get('scroll')) window.scrollTo(0, Number(q.get('scroll')));
}

/* ---------- 手直し ---------- */

/** 変更したら呼ぶ。保存していない印を立てて、表とチェックを描き直す。 */
function changed() {
  dirty = true;
  closePanel();
  renderSheet();
}

/** 全部消して、空から手で組み始める。 */
function clearAll() {
  if (!shifts.length) return;
  const btn = $('clearAll');
  if (btn.dataset.ok !== '1') {
    btn.dataset.ok = '1';
    btn.textContent = 'もう一度押すと全部消えます';
    setTimeout(() => { if ($('clearAll')) { btn.dataset.ok = '0'; btn.textContent = '全部消して手で組む'; } }, 5000);
    return;
  }
  shifts = [];
  changed();
  toast('全部消しました。空きマスを押して人を入れてください');
}

function closePanel() {
  const p = $('panel');
  if (p) p.remove();
}

/** パネルの入れ物を出す。 */
function openPanel(title, inner) {
  closePanel();
  const el = document.createElement('div');
  el.id = 'panel';
  el.className = 'panel-wrap';
  el.innerHTML = `<div class="panel-bg"></div>
    <div class="panel" role="dialog" aria-label="${esc(title)}">
      <div class="panel-h"><b>${esc(title)}</b>
        <button class="x" id="panelClose" aria-label="閉じる">×</button></div>
      ${inner}
    </div>`;
  document.body.appendChild(el);
  el.querySelector('.panel-bg').onclick = closePanel;
  $('panelClose').onclick = closePanel;
  return el;
}

/** 時刻の選択肢。営業時間のあいだを grid 刻みで。 */
function timeOptions(from, to, sel) {
  let o = '';
  for (let m = from; m <= to; m += D.settings.grid) {
    o += `<option value="${m}"${m === sel ? ' selected' : ''}>${hm(m)}</option>`;
  }
  return o;
}

/** バーを押したとき：時間を変える・ホール/キッチンを変える・外す。 */
function openBarPanel(i) {
  const s = shifts[i];
  if (!s) return;
  const who = staffById(s.staffId);
  const day = D.days.find(d => d.date === s.date);
  const req = requestOf(s.staffId, s.date);
  const { openMin, closeMin, grid } = D.settings;
  // ラスト（閉店まで）は締め作業ができる人だけ。できない人は閉店の1コマ前までしか選べない
  const lastEnd = who.closer ? closeMin : closeMin - grid;
  // ファースト（開店から）はオープン作業ができる人だけ
  const firstStart = canOpen(who, schedulerInput()) ? openMin : openMin + grid;

  const can = sidesOf(who);
  const sideBtns = ['hall', 'kitchen'].map(x =>
    `<button class="btn sm ${s.side === x ? '' : 'ghost'}" data-side="${x}"
      ${can.includes(x) ? '' : 'disabled title="担当業務が違います"'}>${SIDE[x]}</button>`).join('');

  // この人のこの週の勤務（2026-12-16 オーナー要望）
  const mine = filled().filter(x => x.staffId === who.id);
  const wDays = new Set(mine.map(x => x.date)).size;
  const wMin = mine.reduce((a, x) => a + x.end - x.start, 0);
  const wOver = Number(who.daysMax) > 0 && wDays > Number(who.daysMax);
  openPanel(`${who.name}　${day.label}（${day.wd}）`, `
    <p class="lead">この週：<b${wOver ? ' class="warn"' : ''}>${wDays}日</b>・<b>${Math.round(wMin / 6) / 10}時間</b>
      <small>（${Number(who.daysMax) > 0 ? `週${who.daysMax}日まで` : '日数の上限なし'}・1日${dayLenText(who)}）</small></p>
    <p class="lead">${req ? `希望：${hm(req.start)}〜${hm(req.end)}` : '<b class="warn">この日は希望を出していません</b>'}</p>
    <div class="frow">
      <label>開始<select id="pStart">${timeOptions(firstStart, lastEnd - grid, Math.max(firstStart, Math.min(s.start, lastEnd - grid)))}</select></label>
      <label>終了<select id="pEnd">${timeOptions(openMin + grid, lastEnd, Math.min(s.end, lastEnd))}</select></label>
    </div>
    <div class="frow">${sideBtns}</div>
    <p class="lead" id="pWarn"></p>
    <div class="acts">
      <button class="btn" id="pOk">この内容にする</button>
      <button class="btn ghost" id="pSwap">人を入れ替える</button>
      ${s.frame ? '<button class="btn ghost" id="pVacate">空き枠に戻す</button>' : ''}
      <button class="btn ghost danger" id="pDel">${s.frame ? '枠ごと外す' : '外す'}</button>
    </div>`);

  let side = s.side;
  document.querySelectorAll('[data-side]').forEach(b => b.onclick = () => {
    side = b.dataset.side;
    document.querySelectorAll('[data-side]').forEach(x =>
      x.className = 'btn sm' + (x.dataset.side === side ? '' : ' ghost'));
    check();
  });
  $('pStart').onchange = check;
  $('pEnd').onchange = check;
  check();

  function check() {
    const a = Number($('pStart').value), b = Number($('pEnd').value);
    const msgs = [];
    if (b <= a) msgs.push('終了は開始より後にしてください');
    else {
      const dl = dayLenOf(who, schedulerInput(), day);
      if (b - a < dl.min || b - a > dl.max) msgs.push(`${who.name}さんのこの日の勤務時間は${dayLenText(who, day)}です`);
      if (req && (a < req.start || b > req.end)) msgs.push('希望の外に入っています');
      if (!req) msgs.push('希望を出していない日です');
    }
    $('pWarn').innerHTML = msgs.length
      ? msgs.map(m => `<span class="warn">${m}</span>`).join('<br>') : '';
    $('pOk').disabled = b <= a;
  }

  $('pOk').onclick = () => {
    s.start = Number($('pStart').value);
    s.end = Number($('pEnd').value);
    s.side = side;
    if (s.source !== 'added') s.source = 'manual';   // 手で足した人は手入力の行のまま
    changed();
    toast(`${who.name}さんを ${hm(s.start)}〜${hm(s.end)} ${SIDE[side]} にしました`);
  };
  $('pDel').onclick = () => {
    shifts.splice(i, 1);
    changed();
    toast(`${who.name}さんを外しました`);
  };
  $('pSwap').onclick = () => openSeatPanel(i);   // 枠（時間・側）はそのまま、人だけ選び直す
  if ($('pVacate')) $('pVacate').onclick = () => {
    s.staffId = '';                                // 枠は残して、人だけ外す
    changed();
    toast(`${who.name}さんを外して、空き枠に戻しました`);
  };
}

/** 空き枠を押したとき：入れる人を選ぶ・時間や側を変える・枠を消す。 */
function openSeatPanel(i) {
  const seat = shifts[i];
  if (!seat) return;
  const swap = !!seat.staffId;               // 人が入っている枠：人だけ入れ替える（枠の時間・側はそのまま）
  const current = swap ? staffById(seat.staffId) : null;
  const day = D.days.find(d => d.date === seat.date);
  const { openMin, closeMin, grid } = D.settings;
  const input = schedulerInput();
  const already = new Set(shifts.filter(x => x.date === seat.date && x.staffId).map(x => x.staffId));
  const used = {};
  shifts.forEach(x => { if (x.staffId) used[x.staffId] = (used[x.staffId] || 0) + (x.end - x.start); });

  // 0＝希望が枠をまるごと含む 1＝一部だけ重なる 2＝希望なし
  const fit = s => {
    const r = requestOf(s.id, seat.date);
    if (!r) return 2;
    return r.start <= seat.start && seat.end <= r.end ? 0 : (r.start < seat.end && seat.start < r.end ? 1 : 2);
  };
  // 同じ日にもう入っている人も選べる（入れ替えの途中で重なってもよい。あとでどちらかを外す。2026-12-09）
  // ホール/キッチンの担当が違う人も選べる（2026-12-16 オーナー要望）。印を付けて下に並べる
  const ok = s => (!current || s.id !== current.id)
    && (seat.end < closeMin || s.closer) && (seat.start > openMin || canOpen(s, input));
  const rankOf = s => (isTrainee(s) ? 0 : levelOf(s));
  const list = D.staff.filter(ok).map(s => ({ s, fit: fit(s), dup: already.has(s.id), other: !sidesOf(s).includes(seat.side) }))
    .filter(x => showAll || x.fit < 2)
    .sort((a, b) => a.dup - b.dup || a.other - b.other || a.fit - b.fit || rankOf(b.s) - rankOf(a.s) || (used[a.s.id] || 0) - (used[b.s.id] || 0));

  const rows = list.map(({ s, fit, dup, other }) => {
    const r = requestOf(s.id, seat.date);
    // 週に入れる日数を超えるか（その日にもう入っていれば日数は増えない）
    const over = Number(s.daysMax) > 0 && !dup && workDaysOf(s.id, seat.date) + 1 > Number(s.daysMax);
    const d = dayLenOf(s, input, day);
    const long = seat.end - seat.start > d.max;
    return `<button class="cand${fit || dup || other ? ' off' : ''}" data-id="${s.id}">
      <span class="c1">${s.leader ? '★' : ''}${esc(s.name)}<small>${esc(s.type)}</small></span>
      <span class="c2">${r ? `希望 ${hm(r.start)}〜${hm(r.end)}` : '<b class="warn">希望なし</b>'}
        ${dup ? '<b class="warn">この日もう入っている</b>' : ''}${other ? `<b class="warn">${SIDE[seat.side]}の担当外</b>` : ''}${fit === 1 ? '<b class="warn">枠の一部だけ</b>' : ''}${over ? '<b class="warn">週の日数を超える</b>' : ''}${long ? '<b class="warn">この日の最長を超える</b>' : ''}</span>
      <span class="c3">${skillTags(s)}</span>
    </button>`;
  }).join('');

  const sideBtns = ['hall', 'kitchen'].map(x =>
    `<button class="btn sm ${seat.side === x ? '' : 'ghost'}" data-sside="${x}">${SIDE[x]}</button>`).join('');
  openPanel(`${swap ? `入れ替え（いまは${current ? current.name : ''}さん）` : '空き枠'}　${day.label}（${day.wd}）${seat.frame ? `（${seat.frame}）` : ''}`, `
    <div class="box seat-time">
      <p class="eyebrow">枠の時間（変えるとすぐ表に入ります）</p>
      <div class="frow">
        <label>開始<select id="sStart">${timeOptions(openMin, closeMin - grid, seat.start)}</select></label>
        <label>終了<select id="sEnd">${timeOptions(openMin + grid, closeMin, seat.end)}</select></label>
        <span class="sidepick">${sideBtns}</span>
      </div>
      <p class="lead" id="sWarn"></p>
      <button class="btn sm ghost danger" id="sDel">${swap ? '枠ごと消す' : '枠を消す'}</button>
    </div>
    <p class="lead">${swap ? '代わりに入れる人を選んでください（枠の時間・ホール/キッチンはそのまま）。' : '枠に入れる人を選んでください。'}
      希望が枠をまるごと含む人を、ベテランから順に出しています。この日もう入っている人も選べます（あとでどちらかを外してください）。</p>
    <label class="switch"><input type="checkbox" id="pAll" ${showAll ? 'checked' : ''}>
      希望が合わない人・出していない人も出す</label>
    <div class="cands">${rows || '<p class="state">この枠に入れる人がいません。上のチェックを入れると全員から選べます。</p>'}</div>`);

  $('pAll').onchange = e => { showAll = e.target.checked; openSeatPanel(i); };
  document.querySelectorAll('.cand').forEach(b => b.onclick = () => {
    const s = staffById(b.dataset.id);
    const dupNow = shifts.some(x => x !== seat && x.date === seat.date && x.staffId === s.id);
    seat.staffId = s.id;
    if (seat.source !== 'seat') seat.source = 'manual';
    changed();
    toast(dupNow
      ? `${s.name}さんを入れました。この日に2回入っているので、どちらかを外してください`
      : `${s.name}さんを ${hm(seat.start)}〜${hm(seat.end)} の枠に入れました`);
  });
  // 時間・ホール/キッチンを変えたら、すぐ枠に入れて、表と入れる人の候補を描き直す
  const apply = () => {
    const a = Number($('sStart').value), b = Number($('sEnd').value);
    if (b <= a) { $('sWarn').innerHTML = '<span class="warn">終了は開始より後にしてください</span>'; return; }
    seat.start = a; seat.end = b;
    changed();
    openSeatPanel(i);
  };
  $('sStart').onchange = apply;
  $('sEnd').onchange = apply;
  document.querySelectorAll('[data-sside]').forEach(b => b.onclick = () => {
    if (seat.side === b.dataset.sside) return;
    seat.side = b.dataset.sside;
    changed();
    openSeatPanel(i);
  });
  $('sDel').onclick = () => { shifts.splice(i, 1); changed(); toast('枠を消しました'); };
}

/** 空きマスを押したとき：その日・その時間に入れる人から選んで追加する。 */
function openAddPanel(date, min) {
  const day = D.days.find(d => d.date === date);
  const already = new Set(shifts.filter(s => s.date === date).map(s => s.staffId));

  const rank = s => {
    const r = requestOf(s.id, date);
    if (!r) return 2;
    return (r.start <= min && min < r.end) ? 0 : 1;   // 0=その時間に出られる 1=別の時間なら
  };

  const list = D.staff
    .filter(s => !already.has(s.id) && sidesOf(s).length)
    // 閉店の1コマ前から入れると必ずラストになるので、締め作業ができる人だけ
    .filter(s => s.closer || min < D.settings.closeMin - D.settings.grid)
    // 開店から入れるのはオープン作業ができる人だけ
    .filter(s => min > D.settings.openMin || canOpen(s, schedulerInput()))
    .map(s => ({ s, rank: rank(s) }))
    .filter(x => showAll || x.rank === 0)
    .sort((a, b) => a.rank - b.rank
      || (needsHelp(a.s) ? 1 : 0) - (needsHelp(b.s) ? 1 : 0)
      || (b.s.leader ? 1 : 0) - (a.s.leader ? 1 : 0));

  const used = {};
  shifts.forEach(x => { if (x.staffId) used[x.staffId] = (used[x.staffId] || 0) + (x.end - x.start); });

  const rows = list.map(({ s, rank }) => {
    const r = requestOf(s.id, date);
    const over = Number(s.daysMax) > 0 && workDaysOf(s.id, date) + 1 > Number(s.daysMax);
    const lv = skillTags(s) + `<span class="lv zero">${dayLenText(s, day)}</span>`;
    return `<button class="cand${rank ? ' off' : ''}" data-id="${s.id}">
      <span class="c1">${s.leader ? '★' : ''}${esc(s.name)}<small>${esc(s.type)}</small></span>
      <span class="c2">${r ? `希望 ${hm(r.start)}〜${hm(r.end)}` : '<b class="warn">希望なし</b>'}
        ${over ? '<b class="warn">週の日数いっぱい</b>' : ''}</span>
      <span class="c3">${lv}</span>
    </button>`;
  }).join('');

  openPanel(`${day.label}（${day.wd}）${hm(min)} に入れる`, `
    <p class="lead">押すと ${hm(min)} から、その人の1日の勤務時間（短いほう）で入ります。時間はあとで直せます。</p>
    <div class="box seat-put">
      <p class="eyebrow">人を決めずに枠だけ置く</p>
      <div class="frow">
        <label>開始<b class="tfix">${hm(min)}</b></label>
        <label>終了<select id="putEnd">${timeOptions(min + D.settings.grid, D.settings.closeMin,
          Math.min(min + D.settings.minLen, D.settings.closeMin))}</select></label>
      </div>
      <div class="acts">
        <button class="btn sm ghost" data-put="hall">ホールの空き枠を置く</button>
        <button class="btn sm ghost" data-put="kitchen">キッチンの空き枠を置く</button>
      </div>
    </div>
    <label class="switch"><input type="checkbox" id="pAll" ${showAll ? 'checked' : ''}>
      希望を出していない人も出す</label>
    <div class="cands">${rows || '<p class="state">この時間に出られる人がいません。上のチェックを入れると全員から選べます。</p>'}</div>`);

  $('pAll').onchange = e => { showAll = e.target.checked; openAddPanel(date, min); };
  document.querySelectorAll('[data-put]').forEach(b => b.onclick = () => {
    // 空き枠を置く（終了は選んだ時刻。あとで枠を押して直せる）
    const end = Number($('putEnd').value);
    shifts.push({ date, staffId: '', side: b.dataset.put, start: min, end, frame: '', source: 'seat' });
    changed();
    toast(`${SIDE[b.dataset.put]}の空き枠を ${hm(min)}〜${hm(end)} に置きました`);
  });

  document.querySelectorAll('.cand').forEach(b => b.onclick = () => {
    const s = staffById(b.dataset.id);
    const r = requestOf(s.id, date);
    let end = min + dayLenOf(s, schedulerInput(), day).min;  // その人のこの日の勤務時間（最短）
    if (r && r.end < end) end = r.end;                       // 希望の終わりを越えない
    // 閉店を越えない。締め作業ができない人はラストに入れない（閉店の1コマ前まで）
    const lastEnd = s.closer ? D.settings.closeMin : D.settings.closeMin - D.settings.grid;
    if (end > lastEnd) end = lastEnd;
    if (end <= min) end = Math.min(min + D.settings.grid, lastEnd);

    // 入れる側：その時間に足りていない側を優先
    const gap = side => {
      const si = D.slots.indexOf(min);
      const c = shifts.filter(x => x.date === date && x.side === side && x.start <= min && min < x.end).length;
      return si < 0 ? 0 : need(day, side, si) - c;
    };
    const side = sidesOf(s).slice().sort((a, b) => gap(b) - gap(a))[0];

    shifts.push({
      date, staffId: s.id, side,
      start: min, end, source: 'added'      // 手で足した人は、シフト表の下の「手入力の行」に出す
    });
    changed();
    toast(`${s.name}さんを ${hm(min)}〜${hm(end)} に入れました`);
  });
}

/**
 * 時刻の見出し。1時間に1つ「8・9・10…」を出し、30分刻みなら2マスをまとめる。
 */
function hourHeads(cols, axisStart, grid) {
  let html = '';
  for (let i = 0; i < cols; i++) {
    const m = axisStart + i * grid;
    if (m % 60) { html += '<th class="hr"></th>'; continue; }      // 軸が30分始まりのときの端
    const span = Math.min(Math.round(60 / grid), cols - i);
    html += `<th class="hr"${span > 1 ? ` colspan="${span}"` : ''}>${hourLabel(m)}</th>`;
    i += span - 1;
  }
  return html;
}

/** 紙と同じ並びの表を組み立てる。 */
function weekTable() {
  const { axisStart, axisEnd, grid, lanes } = D.settings;
  const cols = Math.round((axisEnd - axisStart) / grid);
  const colOf = min => Math.round((min - axisStart) / grid);

  // 画面では、その日に本当に要る行数だけ描く。
  // 紙（ShiftSheet）は A4 に合わせて Settings.sheet_lanes 行で固定だが、
  // 画面で同じことをすると空行だらけで縦に長くなり、週全体が見渡せなくなる。

  let html = '<table class="wk">';
  for (const day of D.days) {
    const list = shifts
      .map((s, i) => ({ ...s, i }))
      .filter(s => s.date === day.date)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    const people = list.filter(x => x.staffId).length;

    // 重ならない人は同じ行の右側に詰める
    const pack = items => {
      const L = [];
      for (const x of items) {
        let k = L.findIndex(l => l.end <= x.start);
        if (k < 0) { L.push({ end: 0, items: [] }); k = L.length - 1; }
        L[k].items.push(x); L[k].end = x.end;
      }
      return L;
    };
    // 上：自動作成で入った人（時間を直した人も含む）／下：手で足した人＋空白行
    const autoL = pack(list.filter(x => x.source !== 'added'));
    const handL = pack(list.filter(x => x.source === 'added'));
    const handRows = Math.max(2 + (extraRows[day.date] || 0), handL.length);
    while (handL.length < handRows) handL.push({ items: [] });
    const L = autoL.map(l => ({ ...l, hand: false })).concat(handL.map(l => ({ ...l, hand: true })));
    const over = autoL.length + handL.filter(l => l.items.length).length > lanes;   // 紙に収まらない日は印

    const dcls = dayClass(day);
    const rows = L.length + 1;
    const busy = busyOn(schedulerInput(), day.date);

    // 時刻の見出し（日ごとに繰り返す）
    html += `<tr><th class="day ${dcls}" rowspan="${rows + 1}">${day.label}<br><small>${day.wd}</small>`
      + (day.holiday ? `<br><small class="hol">${esc(day.holiday)}</small>` : '')
      + busy.map(b => `<br><small class="busy" title="繁忙期：${esc(b.name)}">${esc(b.name)}</small>`).join('')
      + `<br><small class="cnt">${people}人</small>`
      + (over ? `<br><small class="over" title="紙は${lanes}行までです">紙に収まりません</small>` : '')
      + `<br><button class="addrow" data-date="${day.date}" title="手入力の行を1つ増やします">＋行を追加</button>`
      + '</th>'
      + hourHeads(cols, axisStart, grid)
      + `<td class="memo" rowspan="${rows + 1}">${esc(D.notes[day.date] || '')}</td></tr>`;

    // 空きマス。営業時間内なら押して人を追加できる。30分の境目は点線にする
    const blank = (ci) => {
      const min = axisStart + ci * grid;
      const half = min % 60 ? ' half' : '';
      const inOpen = min >= D.settings.openMin && min < D.settings.closeMin;
      return inOpen
        ? `<td class="blank add${half}" data-date="${day.date}" data-min="${min}"></td>`
        : `<td class="blank${half}"></td>`;
    };

    // バーの行（手入力の行は色を変え、最初の行の上に区切り線）
    L.forEach((l, li) => {
      let row = '', c = 0;
      for (const x of l.items) {
        const a = Math.max(0, colOf(x.start)), b = Math.min(cols, colOf(x.end));
        if (b <= a) continue;
        for (; c < a; c++) row += blank(c);
        if (!x.staffId) {
          // 空き枠：まだ人が入っていない枠（点線）
          row += `<td class="nm seat ${x.side}" colspan="${b - a}" data-i="${x.i}"`
            + ` title="空き枠${x.frame ? `（${esc(x.frame)}）` : ''} ${hm(x.start)}〜${hm(x.end)} ${SIDE[x.side]}">`
            + `空き・${SIDE[x.side].slice(0, 1)}${x.frame ? `<small>${esc(x.frame)}</small>` : ''}</td>`;
          c = b;
          continue;
        }
        const who = staffById(x.staffId);
        if (!who) { c = a; continue; }
        const out = isOutOfRequest(x);
        row += `<td class="nm${out ? ' out' : ''}" colspan="${b - a}" data-i="${x.i}"`
          + ` title="${esc(who.name)}（${skillText(who)}・${esc(who.type)}） ${hm(x.start)}〜${hm(x.end)} ${SIDE[x.side]}`
          + `${out ? '（希望の外）' : ''}"`
          + ` style="background:hsl(${who.colorHue} 62% 84%)">`
          + (who.leader ? '★' : '') + esc(who.name) + (out ? '<span class="mk">!</span>' : '')
          + '</td>';
        c = b;
      }
      for (; c < cols; c++) row += blank(c);
      const first = l.hand && (li === 0 || !L[li - 1].hand);
      html += `<tr class="${l.hand ? 'hand' : ''}${first ? ' hand1' : ''}">${row}</tr>`;
    });

    // 最下段：その時間の不足
    html += '<tr class="sum">' + Array.from({ length: cols }, (_, i) => {
      const min = axisStart + i * grid;
      const si = D.slots.indexOf(min);
      if (si < 0) return '<td></td>';
      const s = ['hall', 'kitchen'].reduce((a, side) => {
        const c2 = shifts.filter(x => x.staffId && x.date === day.date && x.side === side
          && x.start <= min && min < x.end).length;
        return a + Math.max(0, need(day, side, si) - c2);
      }, 0);
      return `<td class="${s ? 'sh' : ''}${min % 60 ? ' half' : ''}">${s ? '−' + s : ''}</td>`;
    }).join('') + '</tr>';
  }
  return html + '</table>';
}

/**
 * チェックは27件くらい出るので、全部並べると画面が縦に長くなりすぎる。
 * 日ごとにたたんでおき、件数だけ見せて、気になる日を開いてもらう。
 */
function checkList(checks) {
  const body = checks.map(c => {
    if (!c.items.length) return '';
    const day = D.days.find(d => d.date === c.date);
    const dcls = dayClass(day);
    const errs = c.items.filter(i => i.level === 'error').length;
    const warns = c.items.length - errs;
    const counts = [
      errs ? `<span class="tag">要対応 ${errs}</span>` : '',
      warns ? `<span class="tag w">注意 ${warns}</span>` : ''
    ].join('');
    return `<details class="chk-day">
      <summary><b class="${dcls}">${day.label}（${day.wd}）</b> ${counts}</summary>
      <ul>${c.items.map(i =>
        `<li><span class="tag ${i.level === 'warn' ? 'w' : ''}">${esc(i.kind)}</span>
          <span>${esc(i.message)}</span></li>`).join('')}</ul>
    </details>`;
  }).join('');
  return body || '<p class="okline">ルール違反はありません。</p>';
}

/* ---------- ③ 自動作成 ---------- */

/* シフト枠（朝・昼・夕方・夜など）。2026-11-29 オーナー要望で必要人数の表から置き換え */
const FRAME_TYPES = [['weekday', '平日'], ['sat', '土曜'], ['sun', '日曜'], ['holiday', '祝日']];
const FRAME_FALLBACK_TEXT = { sat: '日曜', sun: '土曜', holiday: '日曜（無ければ土曜）' };
const FRAME_NAMES = ['朝', '昼', '夕方', '夜'];   // 枠名の選択肢。ほかの名前は「その他」で書く
let frameDraft = null;    // 画面で直している途中の枠（消した枠は deleted: true で残し、保存のときシートから消す）

function framesCard() {
  // orig は開いたときの中身。保存のとき、シートの行がまだそのままかをGASが確かめる
  if (!frameDraft) frameDraft = (D.frames || []).map(f => ({
    ...f, count: f.count !== undefined ? f.count : (Number(f[f.side]) || 0),
    orig: { name: f.name, dayType: f.dayType, start: f.start, end: f.end }
  }));
  const { openMin, closeMin, grid } = D.settings;
  const nameCell = (f, i) => {
    const other = f.other || !FRAME_NAMES.includes(f.name);
    return `<select class="fr-sel" data-i="${i}">
        ${FRAME_NAMES.map(n => `<option${!other && n === f.name ? ' selected' : ''}>${n}</option>`).join('')}
        <option value="" ${other ? 'selected' : ''}>その他</option>
      </select>${other ? `<input class="fr-name" data-i="${i}" maxlength="20" placeholder="枠名" value="${esc(f.name)}">` : ''}`;
  };
  const table = (t, side) => {
    const rows = frameDraft.map((f, i) => ({ f, i })).filter(x => x.f.dayType === t && x.f.side === side && !x.f.deleted)
      .sort((a, b) => a.f.start - b.f.start);
    const body = rows.map(({ f, i }) => `<tr>
        <td class="fr-nm">${nameCell(f, i)}</td>
        <td><select class="fr-t" data-i="${i}" data-k="start">${timeOptions(openMin, closeMin - grid, f.start)}</select></td>
        <td><select class="fr-t" data-i="${i}" data-k="end">${timeOptions(openMin + grid, closeMin, f.end)}</select></td>
        <td><input class="fr-n" type="number" min="0" max="20" inputmode="numeric" data-i="${i}" value="${Number(f.count) || 0}"></td>
        <td><button class="btn sm ghost danger fr-del" data-i="${i}">消す</button></td>
      </tr>`).join('');
    return `<div class="fr-side"><b class="fr-sl ${side}">${SIDE[side]}</b>
      ${rows.length ? `<div class="sheet"><table class="wk fr">
        <tr><th class="hr">枠名</th><th class="hr">開始</th><th class="hr">終了</th><th class="hr">人数</th><th class="hr"></th></tr>
        ${body}</table></div>` : '<p class="lead">枠がありません。</p>'}
      <button class="btn sm ghost fr-add" data-t="${t}" data-side="${side}">＋${SIDE[side]}の枠を足す</button></div>`;
  };
  const groups = FRAME_TYPES.map(([t, label]) => {
    const any = frameDraft.some(f => f.dayType === t && !f.deleted);
    return `<h3 class="fr-h">${label}</h3>
      ${any ? '' : `<p class="lead">枠がありません。${FRAME_FALLBACK_TEXT[t] ? FRAME_FALLBACK_TEXT[t] + 'の枠を使います。' : ''}</p>`}
      ${table(t, 'hall')}${table(t, 'kitchen')}`;
  }).join('');
  return `
    <div class="card">
      <h2>シフト枠</h2>
      <p class="lead">曜日区分ごとの枠と人数（ホールとキッチンは別）。叩き台を作ると、その週の日付ごとに空き枠を置き、
        枠をまるごと出られる人をベテランから順に入れます（1日1枠）。シフト表で日ごとに枠を足したり消したりもできます。
        「シフト枠を保存」を押すと、スプレッドシートの「シフト枠（ホール）」「シフト枠（キッチン）」シートにも入ります。</p>
      ${groups}
      <div class="acts" style="margin-top:10px">
        <button class="btn" id="saveFrames" disabled>シフト枠を保存</button>
        <span class="lead" id="frameMsg"></span>
      </div>
    </div>`;
}

function wireFrames() {
  const dirtyMsg = () => { $('saveFrames').disabled = false; $('frameMsg').textContent = '保存していない変更があります'; };
  const redraw = () => { const keep = window.scrollY; renderAuto(); window.scrollTo(0, keep); dirtyMsg(); };
  document.querySelectorAll('.fr-sel').forEach(el => el.onchange = () => {
    const f = frameDraft[el.dataset.i];
    if (el.value) { f.name = el.value; f.other = false; }
    else { f.other = true; if (FRAME_NAMES.includes(f.name)) f.name = ''; }
    redraw();
    if (!el.value) { const inp = document.querySelector(`.fr-name[data-i="${el.dataset.i}"]`); if (inp) inp.focus(); }
  });
  document.querySelectorAll('.fr-del').forEach(el => el.onclick = () => {
    // 押し間違いで消えないよう、2回押しで消す
    if (el.dataset.ok !== '1') {
      el.dataset.ok = '1';
      el.textContent = 'もう一度で消す';
      setTimeout(() => { if (el.isConnected) { el.dataset.ok = '0'; el.textContent = '消す'; } }, 4000);
      return;
    }
    const i = Number(el.dataset.i);
    if (frameDraft[i].row) frameDraft[i].deleted = true;   // シートにある枠は、保存のとき行ごと消す
    else frameDraft.splice(i, 1);                           // まだ保存していない枠は、そのまま無くす
    redraw();
  });
  document.querySelectorAll('.fr-name').forEach(el => el.oninput = () => { frameDraft[el.dataset.i].name = el.value; dirtyMsg(); });
  document.querySelectorAll('.fr-t').forEach(el => el.onchange = () => { frameDraft[el.dataset.i][el.dataset.k] = Number(el.value); dirtyMsg(); });
  document.querySelectorAll('.fr-n').forEach(el => el.oninput = () => { frameDraft[el.dataset.i].count = el.value; dirtyMsg(); });
  document.querySelectorAll('.fr-add').forEach(el => el.onclick = () => {
    const side = el.dataset.side;
    const same = frameDraft.filter(f => f.dayType === el.dataset.t && f.side === side && !f.deleted);
    const start = same.length ? Math.min(Math.max(...same.map(f => f.end)), D.settings.closeMin - D.settings.grid) : D.settings.openMin;
    // 枠名は、その曜日・その側でまだ使っていない名前から。全部使っていれば「その他」
    const name = FRAME_NAMES.find(n => !same.some(f => f.name === n)) || '';
    frameDraft.push({ name, other: !name, side, dayType: el.dataset.t, start, end: Math.min(start + 180, D.settings.closeMin), count: 1 });
    redraw();
  });
  $('saveFrames').onclick = saveFrames;
}

/** シフト枠を保存する（画面 → スプレッドシート）。 */
async function saveFrames() {
  const btn = $('saveFrames');
  let bad = '';
  document.querySelectorAll('.fr-n').forEach(el => el.classList.remove('bad'));
  frameDraft.forEach((f, i) => {
    if (f.deleted) return;
    if (!String(f.name || '').trim()) bad = bad || '「その他」の枠名を入れてください';
    const v = Number(f.count);
    if (String(f.count).trim() === '' || !Number.isInteger(v) || v < 0 || v > 20) {
      bad = '人数は0〜20の数字で入れてください';
      const el = document.querySelector(`.fr-n[data-i="${i}"]`);
      if (el) el.classList.add('bad');
    }
    if (f.end <= f.start) bad = bad || `「${f.name}」の終了が開始より前です`;
  });
  if (bad) { $('frameMsg').textContent = bad; return; }

  btn.disabled = true;
  $('frameMsg').textContent = '保存しています…';
  try {
    const live = frameDraft.filter(f => !f.deleted);
    const r = await callRetry('mgr.saveFrames', {
      frames: live.map(f => ({
        row: f.row, orig: f.orig, side: f.side, name: String(f.name).trim(), dayType: f.dayType,
        start: f.start, end: f.end, count: Number(f.count)
      })),
      deleted: frameDraft.filter(f => f.deleted && f.row).map(f => ({ row: f.row, side: f.side, orig: f.orig }))
    }, auth());
    D.frames = r.frames;
    frameDraft = null;
    stale = shifts.length > 0;             // 叩き台を作り直すと新しい枠で組める
    const keep = window.scrollY;
    renderAuto();
    window.scrollTo(0, keep);
    $('frameMsg').textContent = '保存しました。叩き台を作り直すと、新しい枠で組みます。';
    toast(r.deleted ? `シフト枠を保存しました（${r.deleted}件消しました）` : 'シフト枠を保存しました');
  } catch (err) {
    btn.disabled = false;
    $('frameMsg').textContent = '保存できませんでした：' + err.message;
  }
}

function renderAuto() {
  const useFrames = (D.frames || []).length > 0;
  const hol = D.demand.holiday || D.demand.weekend;
  const tables = { weekday: D.demand.weekday, weekend: D.demand.weekend, holiday: hol };
  const cell = (dt, side, i) => `<td><input class="dm" type="number" min="0" max="20" inputmode="numeric"
      data-dt="${dt}" data-side="${side}" data-i="${i}" value="${Number((tables[dt][side] || [])[i]) || 0}"></td>`;
  const rows = D.slots.map((min, i) => `<tr>
      <td>${hm(min)}</td>
      ${cell('weekday', 'hall', i)}${cell('weekday', 'kitchen', i)}
      ${cell('weekend', 'hall', i)}${cell('weekend', 'kitchen', i)}
      ${cell('holiday', 'hall', i)}${cell('holiday', 'kitchen', i)}
    </tr>`).join('');
  const lh = D.settings.levelHours || {};
  const lhText = [1, 2, 3].map(lv => {
    const d = lh[lv];
    if (!d) return '';
    return `${LEVEL_LABEL[lv]} ${d.min === d.max ? d.min / 60 : `${d.min / 60}〜${d.max / 60}`}時間`;
  }).filter(Boolean).join('／');

  // この週の祝日と繁忙期
  const hols = D.days.filter(d => d.holiday).map(d => `${d.label}（${d.wd}）${esc(d.holiday)}`);
  const busyList = (D.busy || []).map(b => `<li><b>${esc(b.name)}</b>　${fmt(b.start)}〜${fmt(b.end)}　`
    + `ホール+${b.hall}・キッチン+${b.kitchen}　${b.hours ? esc(b.hours) + '時' : '一日中'}</li>`).join('');

  $('body').innerHTML = `
    <div class="card">
      <h2>叩き台を自動作成</h2>
      <p class="lead">希望とスキルカード、必要人数、ルールをもとに作ります。作ったあと手直しできます。</p>
      <div class="acts"><button class="btn" id="gen">叩き台を自動作成</button></div>
      <div id="result"></div>
    </div>

    ${useFrames ? framesCard() : ''}
    <div class="card"${useFrames ? ' hidden' : ''}>
      <h2>必要人数</h2>
      <p class="lead"><b class="warn">「シフト枠」シートがまだありません。</b>スプレッドシートのメニュー「シフトアプリ」→
        「アプリの更新に合わせてシートを直す」を押すと作られ、自動作成は枠で組むようになります。</p>
      <p class="lead">時間帯ごとの人数。数字を直して「必要人数を保存」を押すと、スプレッドシートにも入ります。
        土日・祝日のピーク帯は自動で +${D.settings.weekendPeakBoost}人します。</p>
      <div class="sheet"><table class="wk">
        <tr><th class="hr">時刻</th><th class="hr">平日ホール</th><th class="hr">平日キッチン</th>
            <th class="hr">土日ホール</th><th class="hr">土日キッチン</th>
            <th class="hr">祝日ホール</th><th class="hr">祝日キッチン</th></tr>
        ${rows}
      </table></div>
      <div class="acts" style="margin-top:10px">
        <button class="btn" id="saveDemand" disabled>必要人数を保存</button>
        <span class="lead" id="demandMsg"></span>
      </div>
    </div>

    <div class="card">
      <h2>祝日と1日の勤務時間</h2>
      <p class="lead">この週の祝日：${hols.length ? hols.join('、') : 'なし'}
        <small>（祝日は「祝日」シートで足したり消したりできます）</small></p>
      <p class="lead" style="margin-top:9px">1日の勤務時間：${lhText || `${D.settings.minLen / 60}〜${D.settings.maxLen / 60}時間`}
        <small>（レベルごとの時間は「設定」シート、人ごとの時間は「スタッフ」シートの「1日の最短・最長」で）</small></p>
    </div>

    <div class="card">
      <h2>繁忙期</h2>
      <p class="lead">期間中は、${useFrames ? 'その時間に掛かる枠' : '上'}の人数に足して作ります。スプレッドシートの「繁忙期」シートに
        名前・開始日・終了日・増やす人数・時間帯（例：11-14,17-20。空なら一日中）を書きます。</p>
      ${busyList ? `<ul class="busylist">${busyList}</ul>` : '<p class="lead">登録されている繁忙期はありません。</p>'}
    </div>`;

  // 必要人数：直したら保存ボタンを押せるようにする
  document.querySelectorAll('input.dm').forEach(inp => inp.oninput = () => {
    $('saveDemand').disabled = false;
    $('demandMsg').textContent = '保存していない変更があります';
  });
  $('saveDemand').onclick = saveDemand;
  if (useFrames) wireFrames();

  $('gen').onclick = () => {
    const btn = $('gen');
    btn.disabled = true;
    btn.textContent = '作成中…';
    // 同期で回るので、1フレーム遅らせて「作成中」を先に描かせる
    setTimeout(() => {
      const ms = runGenerate();
      btn.disabled = false;
      btn.textContent = '叩き台を自動作成';
      renderResult(ms);
    }, 0);
  };
}

/** 必要人数を保存する（画面の入力欄 → スプレッドシート）。 */
async function saveDemand() {
  const btn = $('saveDemand');
  const next = { weekday: { hall: [], kitchen: [] }, weekend: { hall: [], kitchen: [] }, holiday: { hall: [], kitchen: [] } };
  let bad = false;
  document.querySelectorAll('input.dm').forEach(inp => {
    const v = Number(inp.value);
    if (!Number.isInteger(v) || v < 0 || v > 20) { bad = true; inp.classList.add('bad'); return; }
    inp.classList.remove('bad');
    next[inp.dataset.dt][inp.dataset.side][Number(inp.dataset.i)] = v;
  });
  if (bad) { $('demandMsg').textContent = '0〜20の数字で入れてください'; return; }

  btn.disabled = true;
  $('demandMsg').textContent = '保存しています…';
  try {
    await callRetry('mgr.saveDemand', { demand: next }, auth());
    D.demand = next;
    stale = shifts.length > 0;             // 叩き台を作り直すと新しい人数で組める
    $('demandMsg').textContent = '保存しました。叩き台を作り直すと、新しい人数で組みます。';
    toast('必要人数を保存しました');
  } catch (err) {
    btn.disabled = false;
    $('demandMsg').textContent = '保存できませんでした：' + err.message;
  }
}

function runGenerate() {
  const t0 = performance.now();
  // シフト枠があれば、日付ごとに空き枠を置いて当てはめる（入る人がいなかった枠は空き枠のまま残る）
  shifts = ((D.frames || []).length ? generateWithSeats({ ...schedulerInput(), seats: [] }) : generate(schedulerInput()))
    .map(s => ({ ...s, source: s.source === 'seat' ? 'seat' : 'auto' }));
  stale = false;
  dirty = true;
  // 叩き台はその場で保存する（閉じても残るように。2026-11-29 オーナー要望）。
  // スタッフに見えるのは確定した週だけ。確定済みの週は勝手に書き換えず、保存ボタンに任せる
  if (D.period.status !== 'published') saveShifts();
  return Math.round(performance.now() - t0);
}

function renderResult(ms) {
  let short = 0, total = 0;
  for (const day of D.days) { const d = dayShort(day); short += d.short; total += d.total; }
  const checks = checksAll(schedulerInput(), shifts);
  const errs = checks.reduce((a, c) => a + c.items.filter(i => i.level === 'error').length, 0);
  const warns = checks.reduce((a, c) => a + c.items.filter(i => i.level === 'warn').length, 0);

  const used = {};
  shifts.forEach(s => { if (s.staffId) used[s.staffId] = (used[s.staffId] || 0) + (s.end - s.start); });
  const over = D.staff.filter(s => Number(s.daysMax) > 0 && workDaysOf(s.id) > Number(s.daysMax));
  const empties = shifts.filter(s => !s.staffId).length;

  $('result').innerHTML = `
    <div class="kpis" style="margin-top:13px">
      <div class="kpi"><span>充足率</span><b>${Math.round((1 - short / total) * 100)}%</b></div>
      <div class="kpi"><span>不足</span><b>${short * D.settings.grid / 60}人×h</b></div>
      <div class="kpi"><span>要対応</span><b>${errs}</b></div>
      <div class="kpi"><span>注意</span><b>${warns}</b></div>
      <div class="kpi"><span>配置</span><b>${shifts.length - empties}件</b></div>
      ${empties ? `<div class="kpi warnbox"><span>空き枠</span><b>${empties}</b></div>` : ''}
    </div>
    <p class="lead">${ms}ミリ秒で作成しました。${
      over.length ? `<b style="color:var(--err)">週の日数を超えた人 ${over.length}名</b>` : '週に入れる日数を超えた人はいません。'}</p>
    <div class="acts">
      <button class="btn" id="toSheet">シフト表で見る</button>
      <button class="btn ghost" id="saveHere">保存する</button>
    </div>`;
  $('toSheet').onclick = () => show('sheet');
  $('saveHere').onclick = saveShifts;
}

/* ---------- ④ スキル ---------- */

function renderSkill() {
  const ruleRows = Object.keys(D.rules).map(k => `
    <label><input type="checkbox" data-rule="${k}" ${D.rules[k] ? 'checked' : ''}>
      <span>${esc(D.ruleLabels[k])}${D.ruleLevels[k] === 'warn' ? '（注意）' : ''}</span></label>`).join('');

  const people = D.staff.map(s => {
    const limit = endLimitOf(s, schedulerInput());
    const ngNames = (s.ng || []).map(id => staffById(id)?.name).filter(Boolean);
    return `<details class="sk">
      <summary><span class="nm">${esc(s.name)}
        <small>${skillText(s)}・${esc(s.type)}${daysMaxText(s) ? '・' + daysMaxText(s) : ''}${
          s.leader ? '・責任者' : ''}${s.opener ? '・オープン可' : ''}${s.closer ? '・締め可' : ''}</small>
      </span></summary>
      <div class="ed">
        <div class="lvrow">
          ${skillTags(s)}
          <span class="lv zero">${esc(s.type)}</span>
          <span class="lv zero">1日 ${dayLenText(s)}${s.dayHours ? '（個別）' : ''}</span>
          ${dayMaxByText(s) ? `<span class="lv zero">${dayMaxByText(s)}</span>` : ''}
          ${limit < D.settings.closeMin
            ? `<span class="lv warnlv">${hm(limit)}まで</span>` : ''}
        </div>
        ${ngNames.length ? `<p style="margin:8px 0 0">組ませない：${esc(ngNames.join('、'))}</p>` : ''}
        ${s.memo ? `<p style="margin:6px 0 0">メモ：${esc(s.memo)}</p>` : ''}
        <div class="acts" style="margin-top:10px">
          <button class="btn ghost sm danger" data-retire="${esc(s.id)}">辞めた（スタッフから外す）</button>
        </div>
      </div>
    </details>`;
  }).join('');

  $('body').innerHTML = `
    <div class="card">
      <h2>店のルール</h2>
      <p class="lead">チェックを外すと、自動作成とチェックの両方で見なくなります。</p>
      <div class="rules">${ruleRows}</div>
      <div class="acts" style="margin-top:12px"><button class="btn ghost" id="saveRules">ルールを保存</button></div>
    </div>
    <div class="card">
      <h2>対象の月と週</h2>
      <p class="lead">見る週をここで切り替えます。提出状況・シフト表・自動作成は、ここで選んだ週のものになります。</p>
      <div class="frow">${weekPicker()}</div>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <p class="lead">毎月はじめにここで次の月を開きます。月の暫定とその月の週がまとめて作られます。</p>
      <div class="frow">
        <label>開く月<input type="month" id="newMonth" value="${nextMonthValue()}"></label>
        <button class="btn" id="openMonth">この月を開く</button>
      </div>
      <p class="lead" id="openMsg"></p>
      <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
      <p class="lead">いま見ている週（${fmt(D.period.startDate)}〜${fmt(D.period.endDate)}）の受付</p>
      <div class="acts">
        <button class="btn ghost sm" data-st="open">受付中にする</button>
        <button class="btn ghost sm" data-st="closed">締め切る</button>
      </div>
    </div>

    <div class="card">
      <h2>スキルカード</h2>
      <p class="lead">担当業務（ホール／キッチン／両方／研修中）とスタッフレベル（半人前／一人前／ベテラン）、1日の勤務時間。高校生は22時までしか入りません。直すときはスプレッドシートの「スタッフ」シートで。
        辞めた人は名前を開いて「辞めた（スタッフから外す）」を押すと、自動作成や希望の一覧に出なくなります（戻すときはスプレッドシートのメニュー「復帰させる」）。</p>
      ${people}
    </div>`;

  document.querySelectorAll('[data-rule]').forEach(el => el.onchange = () => {
    D.rules[el.dataset.rule] = el.checked;
    if (shifts.length) stale = true;
  });
  $('openMonth').onclick = openMonth;
  document.querySelectorAll('[data-retire]').forEach(b => b.onclick = () => retireStaff(b));
  document.querySelectorAll('[data-st]').forEach(b => b.onclick = () => setStatus(b.dataset.st));
  if ($('weekSel')) $('weekSel').onchange = e => switchWeek(e.target.value);
  $('saveRules').onclick = async () => {
    try {
      await callRetry('mgr.saveRules', { rules: D.rules }, auth());
      toast('ルールを保存しました');
    } catch (err) { toast('保存できませんでした：' + err.message); }
  };
}

/**
 * 辞めたスタッフを外す（2026-12-13 オーナー要望）。2回押しで確定。
 * シートの行は消さず「在籍」を外す。確定していない週のシフトに入っていた分は、枠を残して空き枠に戻す。
 */
async function retireStaff(btn) {
  const id = btn.dataset.retire;
  const who = staffById(id);
  if (!who) return;
  if (btn.dataset.ok !== '1') {
    btn.dataset.ok = '1';
    btn.textContent = `もう一度押すと${who.name}さんを外します（過去のシフトは残ります）`;
    setTimeout(() => { if (btn.isConnected) { btn.dataset.ok = '0'; btn.textContent = '辞めた（スタッフから外す）'; } }, 5000);
    return;
  }
  btn.disabled = true;
  try {
    await callRetry('mgr.retire', { staffId: id }, auth());
    D.staff = D.staff.filter(s => s.id !== id);
    delete D.submissions[id];
    delete D.requests[id];
    // 確定していない週は、その人の分を空き枠に戻す（サーバー側も同じことをしている）
    let freed = 0;
    if (D.period.status !== 'published') {
      shifts.forEach(x => { if (x.staffId === id) { x.staffId = ''; freed++; } });
    }
    renderHeader();
    renderSkill();
    toast(`${who.name}さんをスタッフから外しました${freed ? `（この週の${freed}件は空き枠に戻しました）` : ''}`);
  } catch (err) {
    btn.disabled = false;
    toast('外せませんでした：' + err.message);
  }
}

/** 次の月を既定値にする（たいてい次の月を開くので） */
function nextMonthValue() {
  const d = new Date(D.period.startDate + 'T00:00:00');
  d.setMonth(d.getMonth() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 新しい月を開く。月の暫定と、その月の週をまとめて作る。 */
async function openMonth() {
  const month = $('newMonth').value;
  if (!month) return toast('月を選んでください');
  const btn = $('openMonth');
  btn.disabled = true;
  $('openMsg').textContent = '作っています…';
  try {
    const r = await callRetry('mgr.openPeriod', { month }, auth());
    $('openMsg').innerHTML =
      `<b style="color:var(--ok)">${esc(r.monthId)} を開きました</b>（週 ${r.weeks.length}件）<br>`
      + `<span class="small">スタッフの画面に「暫定を出してください」が出ます。`
      + `週は「準備中」なので、その週が近づいたら上の［受付中にする］で開けてください。</span>`;
    D = await call('mgr.load', { periodId: D.period.id }, auth());
    renderHeader();
  } catch (err) {
    $('openMsg').innerHTML = `<span class="warn">${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

/** いま見ている週の受付を開ける／締める。 */
async function setStatus(status) {
  try {
    await callRetry('mgr.setStatus', { periodId: D.period.id, status }, auth());
    D.period.status = status;
    const w = (D.weeks || []).find(x => x.id === D.period.id);
    if (w) w.status = status;
    renderHeader();
    toast(status === 'open' ? '受付中にしました' : '締め切りました');
  } catch (err) {
    toast('変えられませんでした：' + err.message);
  }
}

/* ---------- 保存・確定 ---------- */

async function saveShifts() {
  try {
    const r = await callRetry('mgr.saveShifts', {
      periodId: D.period.id, revision: D.period.revision, shifts
    }, auth());
    D.period.revision = r.revision;
    dirty = false;
    if (tab === 'sheet') renderSheet();
    toast(`保存しました（${r.saved}件）`);
  } catch (err) {
    toast(err.code === 'conflict'
      ? '別の端末で変更されています。読み込み直してください'
      : '保存できませんでした：' + err.message);
  }
}

async function publish() {
  if (!confirmInline()) return;
  try {
    await saveShifts();
    const r = await callRetry('mgr.publish', { periodId: D.period.id }, auth());
    const extra = r.overflow && r.overflow.length
      ? `（${r.overflow.length}日分、行が足りず表に出ていない人がいます）` : '';
    toast(`確定しました：${r.sheet}${extra}`);
    D.period.status = 'published';
    $('sub').textContent = `${fmtRange()} ／ スタッフ${D.staff.length}名 ／ ${statusLabel('published')}`;
  } catch (err) {
    toast('確定できませんでした：' + err.message);
  }
}

/** confirm() は使わず、ページ内で確認する（docs/03）。 */
function confirmInline() {
  const box = $('body').querySelector('.card:last-child');
  if (box.dataset.confirming === '1') { box.dataset.confirming = '0'; return true; }
  box.dataset.confirming = '1';
  toast('もう一度押すと確定します');
  setTimeout(() => { box.dataset.confirming = '0'; }, 6000);
  return false;
}
