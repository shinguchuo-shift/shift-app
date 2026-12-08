/**
 * docs/04「テストで確認すること」を実装したもの。
 * 実行： node --test test/
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { generate, checks, sidesOf, isTrainee, endLimitOf, levelOf, needAt, needsHelp, isCapable, dayLenOf, ranges, framesOf } from '../web/js/scheduler.js';
import { buildInput, buildInput30, DAYS, SLOTS, GRID, CLOSE_MIN, TYPE_END_LIMIT } from './fixtures.mjs';

const byId = (input, id) => input.staff.find(s => s.id === id);

test('サンプルデータで、誰かが必ず配置される', () => {
  const input = buildInput();
  const shifts = generate(input);
  // 単位を取り違えると全候補がマイナス点になり、静かに0件になる。その保険
  assert.ok(shifts.length > 0, '1件も配置されていない（スコアの単位を疑うこと）');
  assert.ok(shifts.length > 50, `配置が少なすぎる: ${shifts.length}件`);
});

test('同じ入力なら毎回同じ結果になる', () => {
  const a = generate(buildInput());
  const b = generate(buildInput());
  assert.deepEqual(a, b);
});

/** 人ごとの、週に入った日数。 */
const workDays = shifts => {
  const d = {};
  for (const x of shifts) if (x.staffId) (d[x.staffId] = d[x.staffId] || new Set()).add(x.date);
  return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.size]));
};

test('誰も週に入れる日数を超えない（週の時間の上限はない）', () => {
  const input = buildInput();
  for (const [id, n] of Object.entries(workDays(generate(input)))) {
    assert.ok(n <= byId(input, id).daysMax, `${id} が ${n}日（上限 ${byId(input, id).daysMax}日）`);
  }
});

test('希望時間の外には入らない', () => {
  const input = buildInput();
  for (const s of generate(input)) {
    const req = input.requests[s.staffId][s.date];
    assert.ok(req, `${s.staffId} は ${s.date} に希望を出していない`);
    assert.ok(s.start >= req.start && s.end <= req.end,
      `${s.staffId} ${s.date}: ${s.start}-${s.end} が希望 ${req.start}-${req.end} の外`);
  }
});

test('1日1人1回まで', () => {
  const seen = new Set();
  for (const s of generate(buildInput())) {
    const key = s.date + '/' + s.staffId;
    assert.ok(!seen.has(key), `${key} が重複している`);
    seen.add(key);
  }
});

test('勤務の長さが min〜max に収まる', () => {
  const input = buildInput();
  for (const s of generate(input)) {
    const len = s.end - s.start;
    assert.ok(len >= input.minLen, `${s.staffId} ${s.date}: ${len}分 < 最短${input.minLen}分`);
    assert.ok(len <= input.maxLen, `${s.staffId} ${s.date}: ${len}分 > 最長${input.maxLen}分`);
  }
});

test('営業時間の外には出ない', () => {
  const input = buildInput();
  for (const s of generate(input)) {
    assert.ok(s.start >= SLOTS[0], `${s.staffId}: 開始が営業前`);
    assert.ok(s.end <= CLOSE_MIN, `${s.staffId}: 終了が営業後`);
  }
});

test('rules.ng が ON なら NG 同士が重ならない', () => {
  const input = buildInput();
  const shifts = generate(input);
  const pairs = input.staff.flatMap(a => (a.ng || []).map(b => [a.id, b]));
  assert.ok(pairs.length > 0, 'サンプルに NG の組が無い（前提が崩れている）');

  for (const [a, b] of pairs) {
    for (const d of DAYS) {
      const x = shifts.find(s => s.date === d.date && s.staffId === a);
      const y = shifts.find(s => s.date === d.date && s.staffId === b);
      if (x && y) {
        assert.ok(x.end <= y.start || y.end <= x.start,
          `${d.date}: ${a} と ${b} が重なっている`);
      }
    }
  }
});

test('必要人数を全部 0 にしたら誰も入らない', () => {
  const zero = SLOTS.map(() => 0);
  const input = buildInput({
    demand: { weekday: { hall: zero, kitchen: zero }, weekend: { hall: zero, kitchen: zero } },
    weekendPeakBoost: 0,
    rules: { leader: false, peak3: false, close: false, ng: true, rookie: false }
  });
  assert.equal(generate(input).length, 0);
});

test('ルールを全部 OFF にしたら、不足以外のチェックが出ない', () => {
  const input = buildInput({
    rules: { leader: false, peak3: false, close: false, ng: false, rookie: false }
  });
  const shifts = generate(input);
  for (const d of DAYS) {
    for (const c of checks(input, shifts, d.date)) {
      assert.equal(c.kind, '不足', `${d.date} に「${c.kind}」が出ている`);
    }
  }
});

test('チェックが日ごとに返り、既知の種類だけを含む', () => {
  const input = buildInput();
  const shifts = generate(input);
  const kinds = new Set(['不足', '責任者', 'ピーク', '締め', 'NG', '研修中', '時間外', '担当外', '勤務時間']);
  for (const d of DAYS) {
    for (const c of checks(input, shifts, d.date)) {
      assert.ok(kinds.has(c.kind), `知らない種類: ${c.kind}`);
      assert.ok(['error', 'warn'].includes(c.level), `level が変: ${c.level}`);
      assert.ok(c.message.length > 0);
    }
  }
});

test('研修中のチェックは warn、他は error', () => {
  const input = buildInput();
  const shifts = generate(input);
  for (const d of DAYS) {
    for (const c of checks(input, shifts, d.date)) {
      assert.equal(c.level, c.kind === '研修中' ? 'warn' : 'error');
    }
  }
});

test('自動作成した結果に「時間外」のチェックは出ない', () => {
  const input = buildInput();
  const shifts = generate(input);
  for (const d of DAYS) {
    for (const c of checks(input, shifts, d.date)) {
      assert.notEqual(c.kind, '時間外', `${d.date}: ${c.message}`);
    }
  }
});

test('担当業務どおりの side にしか入らない', () => {
  const input = buildInput();
  for (const s of generate(input)) {
    const staff = byId(input, s.staffId);
    assert.ok(sidesOf(staff).includes(s.side), `${staff.name}（${staff.duty}）が ${s.side} に入っている`);
  }
});

test('高校生は22時を超えて入らない', () => {
  const input = buildInput();
  const limit = TYPE_END_LIMIT['高校生'];
  const hs = input.staff.filter(s => s.type === '高校生');
  assert.ok(hs.length > 0, 'サンプルに高校生がいない（前提が崩れている）');

  for (const s of generate(input)) {
    const staff = byId(input, s.staffId);
    if (staff.type !== '高校生') continue;
    assert.ok(s.end <= limit,
      `${staff.name}（高校生）が ${s.end / 60}時まで入っている（上限 ${limit / 60}時）`);
  }
});

test('endLimitOf() が区分ごとの上限を返す', () => {
  const input = buildInput();
  for (const s of input.staff) {
    const want = s.type === '高校生' ? TYPE_END_LIMIT['高校生'] : input.closeMin;
    assert.equal(endLimitOf(s, input), want, `${s.name} の上限が合わない`);
  }
});

test('研修中・半人前は、同じ側に一人前以上がいる時間にしか入らない（rookie が ON のとき）', () => {
  const input = buildInput();
  const shifts = generate(input);
  assert.ok(input.staff.some(s => isTrainee(s)), 'サンプルに研修中がいない（前提が崩れている）');
  assert.ok(input.staff.some(s => !isTrainee(s) && levelOf(s) === 1), 'サンプルに半人前がいない（前提が崩れている）');

  for (const x of shifts) {
    const staff = byId(input, x.staffId);
    if (!needsHelp(staff)) continue;
    for (let m = x.start; m < x.end; m += GRID) {
      const ok = shifts.some(y => y !== x && y.date === x.date && y.side === x.side
        && y.start <= m && m < y.end && isCapable(byId(input, y.staffId)));
      assert.ok(ok, `${staff.name} が ${x.date} ${m / 60}時に1人`);
    }
  }
  for (const d of DAYS) {
    for (const c of checks(input, shifts, d.date)) assert.notEqual(c.kind, '研修中', c.message);
  }
});

test('担当業務の外の側に手で入れるとチェックで出る', () => {
  const input = buildInput();
  const shifts = [{ date: DAYS[0].date, staffId: 's01', side: 'kitchen', start: 600, end: 900 }];   // 佐藤：ホールだけ
  assert.ok(checks(input, shifts, DAYS[0].date).some(c => c.kind === '担当外'));
});

test('1日の勤務時間：人ごとの設定どおりの長さで入る', () => {
  const input = buildInput();
  // 全員を「ちょうど4時間」にする
  input.staff = input.staff.map(s => ({ ...s, dayMin: 240, dayMax: 240 }));
  const shifts = generate(input);
  assert.ok(shifts.length > 0);
  for (const x of shifts) assert.equal(x.end - x.start, 240, `${x.staffId} ${x.date} が ${(x.end - x.start) / 60}時間`);
});

test('1日の勤務時間：設定が無ければ全体の min〜max', () => {
  const input = buildInput();
  const d = dayLenOf(input.staff[0], input);
  assert.deepEqual(d, { min: input.minLen, max: input.maxLen });
});

test('1日の勤務時間から外れると「勤務時間」の注意が出る', () => {
  const input = buildInput();
  input.staff = input.staff.map(s => s.id === 's02' ? { ...s, dayMin: 300, dayMax: 360 } : s);
  const shifts = [{ date: DAYS[0].date, staffId: 's02', side: 'kitchen', start: 540, end: 1020 }];   // 8時間
  const c = checks(input, shifts, DAYS[0].date).find(x => x.kind === '勤務時間');
  assert.ok(c && c.level === 'warn');
});

test('1日の勤務時間：最長だけ決めた人は、最長より短い枠にも入る', () => {
  const input = buildInput();
  // 全員「最長7時間」。最短は全体の既定（3時間）
  input.staff = input.staff.map(s => ({ ...s, dayMin: input.minLen, dayMax: 420 }));
  const shifts = generate(input);
  assert.ok(shifts.length > 0);
  for (const x of shifts) {
    const len = x.end - x.start;
    assert.ok(len >= input.minLen && len <= 420, `${x.staffId} ${x.date} が ${len / 60}時間`);
  }
  assert.ok(shifts.some(x => x.end - x.start < 420), '7時間より短い勤務が1件も無い');
});

test('ラスト（閉店まで）には締め作業ができる人しか入らない', () => {
  for (const input of [buildInput(), buildInput30()]) {
    for (const x of generate(input)) {
      if (x.end === input.closeMin) {
        assert.ok(byId(input, x.staffId).closer, `${x.staffId} ${x.date} は締めができないのにラストに入った`);
      }
    }
  }
});

test('ラスト：閉店まで人が要る日でも、締めができない人は入らない（直す前は5人入った）', () => {
  const input = buildInput();
  const d = DAYS[0].date;
  // 全員が17時〜閉店で出られて、閉店まで各3人ずつ要る日
  input.staff.forEach(s => { input.requests[s.id] = { ...(input.requests[s.id] || {}), [d]: { start: 17 * 60, end: input.closeMin } }; });
  for (const t of Object.keys(input.demand)) {
    for (const side of ['hall', 'kitchen']) input.demand[t][side] = input.demand[t][side].map(() => 3);
  }
  const last = generate(input).filter(x => x.end === input.closeMin);
  assert.ok(last.length > 0, 'ラストに誰も入っていない');
  for (const x of last) assert.ok(byId(input, x.staffId).closer, `${x.staffId} ${x.date}`);
});

test('ラスト：ルール「締め」を切っていても、締めができない人は入らない', () => {
  const input = buildInput();
  input.rules = { ...input.rules, close: false };
  for (const x of generate(input)) {
    if (x.end === input.closeMin) assert.ok(byId(input, x.staffId).closer, `${x.staffId} ${x.date}`);
  }
});

test('ラストに締めができない人を手で入れるとチェックで出る', () => {
  const input = buildInput();
  const s = input.staff.find(x => !x.closer && endLimitOf(x, input) >= input.closeMin);
  const shifts = [{ date: DAYS[0].date, staffId: s.id, side: sidesOf(s)[0], start: input.closeMin - 240, end: input.closeMin }];
  assert.ok(checks(input, shifts, DAYS[0].date).some(c => c.kind === 'ラスト'));
});

test('祝日は祝日の表を使う（土日と同じくピーク加算も付く）', () => {
  const holidayTable = { hall: SLOTS.map(() => 5), kitchen: SLOTS.map(() => 5) };
  const input = buildInput();
  input.demand = { ...input.demand, holiday: holidayTable };
  const hol = DAYS.find(d => d.dayType === 'holiday');
  const wd = DAYS.find(d => d.dayType === 'weekday');
  const peakI = SLOTS.indexOf(12 * 60), offI = SLOTS.indexOf(9 * 60);
  assert.equal(needAt(input, hol, 'hall', offI), 5);
  assert.equal(needAt(input, hol, 'hall', peakI), 5 + input.weekendPeakBoost);
  assert.equal(needAt(input, wd, 'hall', peakI), input.demand.weekday.hall[peakI]);
});

test('祝日の表が無ければ土日の表を使う', () => {
  const input = buildInput();
  const { holiday, ...rest } = input.demand;
  input.demand = rest;
  const hol = DAYS.find(d => d.dayType === 'holiday');
  assert.equal(needAt(input, hol, 'hall', 0), input.demand.weekend.hall[0]);
});

test('繁忙期は期間と時間帯の中だけ人数を足す', () => {
  const input = buildInput({
    busy: [{ name: 'テスト', start: '2026-11-05', end: '2026-11-06', hall: 2, kitchen: 1, ranges: [[11 * 60, 14 * 60]] }]
  });
  const thu = DAYS[3], fri = DAYS[4], wed = DAYS[2];
  const i12 = SLOTS.indexOf(12 * 60), i15 = SLOTS.indexOf(15 * 60);
  const base = buildInput();
  assert.equal(needAt(input, thu, 'hall', i12), needAt(base, thu, 'hall', i12) + 2);
  assert.equal(needAt(input, fri, 'kitchen', i12), needAt(base, fri, 'kitchen', i12) + 1);
  assert.equal(needAt(input, thu, 'hall', i15), needAt(base, thu, 'hall', i15));   // 時間帯の外
  assert.equal(needAt(input, wed, 'hall', i12), needAt(base, wed, 'hall', i12));   // 期間の外
});

test('繁忙期の時間帯を空にすると一日中足す', () => {
  const input = buildInput({ busy: [{ start: '2026-11-02', end: '2026-11-02', hall: 1, kitchen: 0, ranges: [] }] });
  const base = buildInput();
  for (let i = 0; i < SLOTS.length; i++) {
    assert.equal(needAt(input, DAYS[0], 'hall', i), needAt(base, DAYS[0], 'hall', i) + 1);
  }
});

test('スロットの境界に合っている（grid の倍数）', () => {
  const input = buildInput();
  for (const s of generate(input)) {
    assert.equal((s.start - SLOTS[0]) % GRID, 0, `${s.staffId}: 開始がスロット境界でない`);
    assert.equal((s.end - SLOTS[0]) % GRID, 0, `${s.staffId}: 終了がスロット境界でない`);
  }
});

/* ---------- 30分刻み ---------- */

test('30分刻み：配置され、すべて30分の境界・希望の中・上限内に収まる', () => {
  // 佐藤（s01）に 9:30〜14:30 の希望を足す
  const input = buildInput30({}, { s01: { '2026-11-06': { start: 570, end: 870 } } });
  const shifts = generate(input);
  assert.ok(shifts.length > 50, `配置が少なすぎる: ${shifts.length}件`);
  const used = {};
  for (const x of shifts) {
    assert.equal(x.start % 30, 0); assert.equal(x.end % 30, 0);
    const r = input.requests[x.staffId][x.date];
    assert.ok(r && x.start >= r.start && x.end <= r.end, `${x.staffId} ${x.date} が希望の外`);
    used[x.staffId] = (used[x.staffId] || 0) + (x.end - x.start);
    const d = dayLenOf(byId(input, x.staffId), input);
    assert.ok(x.end - x.start >= d.min && x.end - x.start <= d.max);
  }
  for (const [id, n] of Object.entries(workDays(shifts))) assert.ok(n <= byId(input, id).daysMax);
});

test('30分刻み：30分始まりの希望の人を、30分始まりで入れられる', () => {
  // 金曜は佐藤（ホール）だけが 9:30〜12:30（ちょうど3時間）に出られる、という状況を作る
  const input = buildInput30({}, { s01: { '2026-11-06': { start: 570, end: 750 } } });
  for (const sid of Object.keys(input.requests)) if (sid !== 's01') delete input.requests[sid]['2026-11-06'];
  const x = generate(input).find(s => s.staffId === 's01' && s.date === '2026-11-06');
  assert.ok(x, '佐藤が金曜に入っていない');
  assert.equal(x.start, 570);
});

test('30分刻み：高校生は22時を超えない', () => {
  const input = buildInput30();
  for (const s of generate(input)) {
    if (byId(input, s.staffId).type === '高校生') assert.ok(s.end <= 22 * 60);
  }
});

test('時間帯の文字は、30分の半端があれば「10:30〜12時」の形になる', () => {
  const slots = [600, 630, 660, 690, 720];
  assert.equal(ranges([false, true, true, true, false], slots, 30), '10:30〜12時');
  assert.equal(ranges([true, true, false, false, false], [600, 660, 720, 780, 840], 60), '10〜12時');
});

/* ---------- シフト枠（2026-11-29） ---------- */

// 10〜24時の店に、昼・夕方・夜の枠（平日・土曜・日曜）
const FRAMES = ['weekday', 'sat', 'sun'].flatMap(t => [
  { name: '昼', dayType: t, start: 600, end: 960, hall: 2, kitchen: 2 },
  { name: '夕方', dayType: t, start: 960, end: 1200, hall: 2, kitchen: 2 },
  { name: '夜', dayType: t, start: 1200, end: 1440, hall: 1, kitchen: 1 }
]);
const withFrames = (o = {}) => buildInput({ frames: FRAMES, ...o });
const frameOf = (input, x) => framesOf(input, DAYS.find(d => d.date === x.date))
  .find(f => f.start <= x.start && x.end <= f.end);

test('シフト枠：配置され、どれも1つの枠の中・希望の中・上限内', () => {
  const input = withFrames();
  const out = generate(input);
  assert.ok(out.length > 30, `配置が少なすぎる: ${out.length}件`);
  const used = {};
  for (const x of out) {
    assert.ok(frameOf(input, x), `${x.staffId} ${x.date} ${x.start}-${x.end} がどの枠にも収まらない`);
    const r = input.requests[x.staffId][x.date];
    assert.ok(r && x.start >= r.start && x.end <= r.end, `${x.staffId} ${x.date} が希望の外`);
    used[x.staffId] = (used[x.staffId] || 0) + (x.end - x.start);
  }
  for (const [id, n] of Object.entries(workDays(out))) assert.ok(n <= byId(input, id).daysMax, `${id} が日数超過`);
});

test('シフト枠：1日1枠まで・高校生は22時まで・ラストは締めができる人だけ', () => {
  const input = withFrames();
  const seen = new Set();
  for (const x of generate(input)) {
    const k = x.date + '/' + x.staffId;
    assert.ok(!seen.has(k), `${k} が1日に2枠`); seen.add(k);
    const s = byId(input, x.staffId);
    if (s.type === '高校生') assert.ok(x.end <= 22 * 60);
    if (x.end === input.closeMin) assert.ok(s.closer, `${x.staffId} ${x.date} は締めができないのにラスト`);
  }
});

test('シフト枠：枠をまるごと入れる人が、ベテランから順に入る', () => {
  const input = withFrames();
  const d = DAYS[0].date;
  // 月曜の昼（10〜16時）に、全員がまるごと出られる。昼のホールは2人
  input.staff.forEach(s => { input.requests[s.id] = { [d]: { start: 600, end: 960 } }; });
  input.frames = [{ name: '昼', dayType: 'weekday', start: 600, end: 960, hall: 2, kitchen: 0 }];
  input.staff.forEach(s => { s.dayMax = 480; s.capMin = 2400; });
  const got = generate(input).filter(x => x.date === d);
  assert.equal(got.length, 2);
  const hallLv = input.staff.filter(s => sidesOf(s).includes('hall') && !isTrainee(s)).map(levelOf);
  const top = Math.max(...hallLv);
  for (const x of got) {
    assert.equal(x.start, 600); assert.equal(x.end, 960);
    assert.equal(levelOf(byId(input, x.staffId)), top, `${x.staffId} はいちばん上のレベルではない`);
  }
});

test('シフト枠：まるごと入れる人が足りなければ、一部の人をその時間だけ入れる', () => {
  const input = withFrames();
  const d = DAYS[0].date;
  const hallOnly = input.staff.filter(s => s.duty === 'hall' && !needsHelp(s) && s.type !== '高校生');
  const a = hallOnly[0], b = hallOnly[1];
  input.staff.forEach(s => { input.requests[s.id] = {}; s.capMin = 2400; s.dayMin = 120; s.dayMax = 480; });
  input.requests[a.id][d] = { start: 960, end: 1200 };      // 夕方まるごと
  input.requests[b.id][d] = { start: 960, end: 1080 };      // 夕方の前半だけ
  input.frames = [{ name: '夕方', dayType: 'weekday', start: 960, end: 1200, hall: 2, kitchen: 0 }];
  const got = generate(input).filter(x => x.date === d);
  assert.deepEqual(got.find(x => x.staffId === a.id) && [got.find(x => x.staffId === a.id).start, got.find(x => x.staffId === a.id).end], [960, 1200]);
  const xb = got.find(x => x.staffId === b.id);
  assert.ok(xb, '一部しか出られない人が入っていない');
  assert.deepEqual([xb.start, xb.end], [960, 1080]);
});

test('シフト枠：夜の枠（閉店まで）に締めができない人は閉店の1コマ前まで', () => {
  const input = withFrames();
  const d = DAYS[0].date;
  input.staff.forEach(s => { input.requests[s.id] = { [d]: { start: 1200, end: 1440 } }; s.capMin = 2400; s.dayMin = 120; });
  input.frames = [{ name: '夜', dayType: 'weekday', start: 1200, end: 1440, hall: 3, kitchen: 3 }];
  const got = generate(input).filter(x => x.date === d);
  assert.ok(got.some(x => x.end === 1440), '締めができる人が最後まで入っていない');
  for (const x of got) {
    if (!byId(input, x.staffId).closer) assert.ok(x.end <= 1440 - input.grid, `${x.staffId} が締めできないのにラスト`);
  }
});

test('シフト枠：枠の人数がそのまま必要人数になる（繁忙期は足す）', () => {
  const input = withFrames({ busy: [{ start: DAYS[0].date, end: DAYS[0].date, hall: 1, kitchen: 0, ranges: [] }] });
  const i17 = SLOTS.indexOf(17 * 60), i21 = SLOTS.indexOf(21 * 60);
  assert.equal(needAt(input, DAYS[1], 'hall', i17), 2);      // 火曜 夕方
  assert.equal(needAt(input, DAYS[1], 'hall', i21), 1);      // 火曜 夜
  assert.equal(needAt(input, DAYS[0], 'hall', i21), 2);      // 月曜は繁忙期で +1
});

test('シフト枠：祝日の枠が無ければ日曜の枠を使う', () => {
  const input = withFrames();
  const hol = { ...DAYS[2], dayType: 'holiday' };
  assert.deepEqual(framesOf(input, hol).map(f => f.dayType), ['sun', 'sun', 'sun']);
  assert.deepEqual(framesOf(input, DAYS[5]).map(f => f.dayType), ['sat', 'sat', 'sat']);
});

test('シフト枠：閉店までの枠を先に埋める（夜まで出られる締めの人を夕方で使い切らない）', () => {
  const input = withFrames();
  const d = DAYS[0].date;
  const vet = input.staff.find(s => s.closer && levelOf(s) === 3 && sidesOf(s).includes('hall') && s.type !== '高校生');
  const other = input.staff.find(s => !s.closer && !needsHelp(s) && sidesOf(s).includes('hall') && s.type !== '高校生');
  input.staff.forEach(s => { input.requests[s.id] = {}; s.capMin = 2400; s.dayMin = 120; s.dayMax = 480; });
  input.requests[vet.id][d] = { start: 960, end: 1440 };       // 夕方も夜も出られるベテラン（締めができる）
  input.requests[other.id][d] = { start: 960, end: 1440 };     // 締めができない人
  input.frames = [
    { name: '夕方', dayType: 'weekday', start: 960, end: 1200, hall: 1, kitchen: 0 },
    { name: '夜', dayType: 'weekday', start: 1200, end: 1440, hall: 1, kitchen: 0 }
  ];
  const got = generate(input).filter(x => x.date === d);
  const v = got.find(x => x.staffId === vet.id);
  assert.ok(v && v.end === 1440, '締めができるベテランが夜（閉店まで）に入っていない');
  const o = got.find(x => x.staffId === other.id);
  assert.ok(o && o.start === 960 && o.end === 1200, '締めができない人が夕方に入っていない');
});

/* ---------- 2026-12-04 オーナー要望：日付ごとの枠・オープン・前日ラスト・曜日区分の上限 ---------- */
const OPEN = SLOTS[0];

import { fillSeats, expandFrames, generateWithSeats, canOpen, dayKind } from '../web/js/scheduler.js';

const seat = (date, side, start, end, frame = '昼') => ({ date, staffId: '', side, start, end, frame, source: 'auto' });

test('枠：希望が枠をまるごと含めば入る（9時間の希望でも6時間の枠に入る）', () => {
  const input = buildInput();
  // 金曜 10-16 のホール枠。清水（s20 社員・ベテラン・ホール）の希望は 8-16
  input.requests.s20['2026-11-06'] = { start: 8 * 60, end: 17 * 60 };
  const out = fillSeats(input, [seat('2026-11-06', 'hall', 600, 960)]);
  const x = out.find(s => s.staffId);
  assert.ok(x, '誰も入っていない');
  assert.equal(x.start, 600); assert.equal(x.end, 960);
  const r = input.requests[x.staffId]['2026-11-06'];
  assert.ok(r.start <= 600 && r.end >= 960);
});

test('枠：同じように入れるならベテランが先', () => {
  const input = buildInput();
  // 月曜 9-15 のホール枠。佐藤（一人前・ホール）と清水（ベテラン・ホール）の両方が出られる
  input.requests.s01['2026-11-02'] = { start: 540, end: 900 };
  input.requests.s20['2026-11-02'] = { start: 480, end: 960 };
  for (const id of Object.keys(input.requests)) if (!['s01', 's20'].includes(id)) delete input.requests[id]['2026-11-02'];
  const out = fillSeats(input, [seat('2026-11-02', 'hall', 540, 900)]);
  assert.equal(out.find(s => s.staffId).staffId, 's20');
});

test('枠：一部しか入れないときは、残りの時間を空き枠のまま残す', () => {
  const input = buildInput();
  for (const id of Object.keys(input.requests)) delete input.requests[id]['2026-11-04'];
  input.requests.s20['2026-11-04'] = { start: 600, end: 840 };          // 10-14 しか出られない
  const out = fillSeats(input, [seat('2026-11-04', 'hall', 600, 1020)]); // 10-17 の枠
  const got = out.filter(s => s.date === '2026-11-04');
  assert.ok(got.some(s => s.staffId === 's20' && s.start === 600 && s.end === 840));
  assert.ok(got.some(s => !s.staffId && s.start === 840 && s.end === 1020), '残りの 14-17 が空き枠で残っていない');
});

test('枠：曜日区分の枠を日付ごとの空き枠に広げ、人数ぶん置く', () => {
  const input = buildInput({ frames: [{ name: '朝', dayType: 'weekday', start: 480, end: 660, hall: 2, kitchen: 1 }] });
  const seats = expandFrames(input).filter(s => s.date === '2026-11-02');
  assert.equal(seats.filter(s => s.side === 'hall').length, 2);
  assert.equal(seats.filter(s => s.side === 'kitchen').length, 1);
  assert.ok(seats.every(s => !s.staffId && s.frame === '朝'));
});

test('枠：シフト表に置いた枠がその日の必要人数になる', () => {
  const input = buildInput();
  input.seats = [seat('2026-11-02', 'hall', 600, 720), seat('2026-11-02', 'hall', 600, 660)];
  const i10 = SLOTS.indexOf(600), i11 = SLOTS.indexOf(660), i12 = SLOTS.indexOf(720);
  assert.equal(needAt(input, DAYS[0], 'hall', i10), 2);
  assert.equal(needAt(input, DAYS[0], 'hall', i11), 1);
  assert.equal(needAt(input, DAYS[0], 'hall', i12), 0);
  assert.equal(needAt(input, DAYS[0], 'kitchen', i10), 0);
});

test('オープン：チェックのある人がいれば、開店から入るのはその人たちだけ', () => {
  const input = buildInput();
  input.staff = input.staff.map(s => ({ ...s, opener: ['s02', 's10', 's12', 's20'].includes(s.id) }));
  for (const x of generate(input)) {
    if (x.start === OPEN) assert.ok(byId(input, x.staffId).opener, `${x.staffId} が ${x.date} 開店から入っている`);
  }
  const seats = generateWithSeats({ ...input, frames: [{ name: '朝', dayType: 'weekday', start: 480, end: 720, hall: 1, kitchen: 1 }] });
  for (const x of seats) if (x.staffId && x.start === OPEN) assert.ok(byId(input, x.staffId).opener);
});

test('オープン：まだ誰にもチェックが無ければ、誰でも開店から入れる', () => {
  const input = buildInput();
  assert.ok(input.staff.every(s => canOpen(s, input)));
});

test('前日ラストの人は、翌日のオープンに入らない', () => {
  const input = buildInput();
  const sh = generate(input);
  const byDay = d => sh.filter(x => x.date === d);
  for (let i = 1; i < DAYS.length; i++) {
    const closers = byDay(DAYS[i - 1].date).filter(x => x.end === CLOSE_MIN).map(x => x.staffId);
    for (const x of byDay(DAYS[i].date)) {
      if (x.start === OPEN) assert.ok(!closers.includes(x.staffId), `${x.staffId} が ${DAYS[i - 1].date} ラスト → ${x.date} オープン`);
    }
  }
});

test('前日ラスト：前の週の最終日にラストだった人は、週の初日のオープンに入らない', () => {
  const input = buildInput();
  // 月曜の 8時から出られる人を作っておく
  input.requests.s12[DAYS[0].date] = { start: OPEN, end: 960 };
  input.requests.s02[DAYS[0].date] = { start: OPEN, end: 960 };
  const all = input.staff.map(s => s.id);
  // 全員が前の週の日曜にラストだったことにすると、月曜の開店から入る人はいない
  for (const x of generate({ ...input, prevClose: all })) assert.ok(!(x.date === DAYS[0].date && x.start === OPEN), `${x.staffId} が月曜オープン`);
  // 前の週の情報が無ければ入る
  assert.ok(generate(input).some(x => x.date === DAYS[0].date && x.start === OPEN));
});

test('前日ラスト→翌日オープンを手で入れると、チェックに注意が出る', () => {
  const input = buildInput();
  const shifts = [
    { date: DAYS[0].date, staffId: 's02', side: 'kitchen', start: 1200, end: CLOSE_MIN },
    { date: DAYS[1].date, staffId: 's02', side: 'kitchen', start: OPEN, end: 720 }
  ];
  const c = checks(input, shifts, DAYS[1].date).find(x => x.kind === '前日ラスト');
  assert.ok(c && c.level === 'warn');
});

test('1日の最長：平日・土日・祝日で違う上限を守る', () => {
  const input = buildInput();
  // 全員、平日8時間・土日4時間・祝日5時間まで
  input.staff = input.staff.map(s => ({ ...s, dayMin: 180, dayMax: 480, dayMaxBy: { weekday: 480, weekend: 240, holiday: 300 } }));
  for (const x of generate(input)) {
    const d = DAYS.find(y => y.date === x.date);
    const lim = { weekday: 480, weekend: 240, holiday: 300 }[dayKind(d)];
    assert.ok(x.end - x.start <= lim, `${x.staffId} ${x.date} が ${(x.end - x.start) / 60}時間（上限 ${lim / 60}）`);
  }
});

test('1日の最長：土日の上限が最短より短ければ、最短を上限に合わせる', () => {
  const input = buildInput();
  const s = { ...input.staff[0], dayMin: 300, dayMax: 480, dayMaxBy: { weekday: 480, weekend: 240, holiday: 480 } };
  assert.deepEqual(dayLenOf(s, input, DAYS[5]), { min: 240, max: 240 });
  assert.deepEqual(dayLenOf(s, input, DAYS[0]), { min: 300, max: 480 });
});

/* ---------- 2026-12-09 オーナー要望：ラスト・ホール/キッチンの偏り・週の日数・入れ替え ---------- */

test('ラスト：閉店までの長い枠でも、締めの人は閉店まで入る（1日の最長が短くても後ろから取る）', () => {
  const input = buildInput();
  const sat = DAYS[5];
  input.staff = input.staff.map(s => ({ ...s, dayMin: 180, dayMax: 480, dayMaxBy: { weekday: 480, weekend: 300, holiday: 300 } }));
  for (const s of input.staff) input.requests[s.id][sat.date] = { start: 900, end: 1440 };
  const seats = [seat(sat.date, 'hall', 1020, 1440, '夜'), seat(sat.date, 'kitchen', 1020, 1440, '夜')];
  const out = fillSeats(input, seats).filter(x => x.date === sat.date);
  for (const side of ['hall', 'kitchen']) {
    const last = out.find(x => x.side === side && x.end === CLOSE_MIN && x.staffId);
    assert.ok(last, `${side} のラストが空いている`);
    assert.ok(byId(input, last.staffId).closer, `${side} のラストが締めの人ではない`);
  }
});

test('ホール・キッチン：両方できる人を、片方しかできない人で埋まる側に取られないようにする', () => {
  const input = buildInput();
  const d = DAYS[0].date;
  const both = input.staff.find(s => s.duty === 'both' && levelOf(s) === 3 && s.type !== '高校生');
  const kit = input.staff.find(s => s.duty === 'kitchen' && levelOf(s) === 2 && s.type !== '高校生');
  for (const s of input.staff) input.requests[s.id] = {};
  input.requests[both.id][d] = { start: 600, end: 960 };
  input.requests[kit.id][d] = { start: 600, end: 960 };
  const out = fillSeats(input, [seat(d, 'kitchen', 600, 960), seat(d, 'hall', 600, 960)]);
  assert.equal(out.find(x => x.side === 'hall').staffId, both.id, '両方できる人がホールに入っていない');
  assert.equal(out.find(x => x.side === 'kitchen').staffId, kit.id, 'キッチンしかできない人がキッチンに入っていない');
});

test('週に入れる日数：日数を使い切った人は、ほかの日の枠に入らない', () => {
  const input = buildInput();
  const v = input.staff.find(s => s.duty === 'hall' && s.type === '社員');
  for (const s of input.staff) input.requests[s.id] = {};
  input.staff = input.staff.map(s => s.id === v.id ? { ...s, daysMax: 2 } : s);
  const seats = DAYS.map(d => { input.requests[v.id][d.date] = { start: 600, end: 960 }; return seat(d.date, 'hall', 600, 960); });
  const out = fillSeats(input, seats);
  assert.equal(out.filter(x => x.staffId === v.id).length, 2);
});

test('同じ人が同じ日に2回入っていると、チェックに「重複」が出る', () => {
  const input = buildInput();
  const d = DAYS[0].date;
  const shifts = [
    { date: d, staffId: 's02', side: 'kitchen', start: 600, end: 900, frame: '昼' },
    { date: d, staffId: 's02', side: 'kitchen', start: 900, end: 1200, frame: '夕方' }
  ];
  const c = checks(input, shifts, d).filter(x => x.kind === '重複');
  assert.equal(c.length, 1);
  assert.equal(c[0].level, 'error');
});
