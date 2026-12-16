/**
 * 叩き台の自動作成とチェック。
 *
 * DOM にも GAS にも依存しない純粋関数。ブラウザと Node のどちらでも動く。
 * 仕様は docs/04_scheduler-logic.md。正解はデモ reference/shift-demo.html の generate() / checks()。
 *
 * 単位について（docs/04「単位のルール」）：
 *   内部はすべて「スロット番号」で計算する。分では計算しない。
 *   分で len を扱うと -0.6*(len-useful) が巨大なマイナスになり、
 *   全候補が 0 点以下になって誰も配置されなくなる（エラーも出ない）。
 *   分⇔スロットの変換は toInput() / fromOutput() の境界だけでやる。
 */

/** スコアの係数。大きくすると何が起きるかをコメントで添える。 */
export const WEIGHTS = {
  hit: 1,        // 人手不足の解消をどれだけ重視するか。上げると「とにかく頭数」になる
  leader: 1.2,   // 責任者の穴埋め。上げると責任者が優先的に長時間入る
  peak3: 0.8,    // ピーク帯のレベル3。上げるとベテランがピークに寄る
  close: 1.5,    // 締め要員。上げると closer が閉店まで入りやすくなる
  waste: 0.6,    // 役に立たない時間への罰。上げると勤務が短く刻まれる
  rookie: 0.4,   // 教育中を1人にする罰。上げると新人がベテランに張り付く
  teach: 0.3,    // レベル1とレベル3を同じ時間に組むごほうび。上げると教える人が新人に寄る
  usedDiv: 200   // week の偏り調整。小さくすると「よく働く人」を避けるようになる
};

/* ---------- 補助 ---------- */

/**
 * 担当業務から、入れる側を返す。
 *   ホール → hall ／ キッチン → kitchen ／ 両方・研修中 → 両方
 */
export function sidesOf(staff) {
  if (staff.duty === 'hall') return ['hall'];
  if (staff.duty === 'kitchen') return ['kitchen'];
  return ['hall', 'kitchen'];
}

/** 研修中か（担当業務が「研修中」）。 */
export const isTrainee = staff => staff.duty === 'trainee';

/**
 * スタッフレベル。1 半人前／2 一人前／3 ベテラン。
 * 入っていなければ一人前として扱う。
 */
export const LEVEL_LABEL = { 1: '半人前', 2: '一人前', 3: 'ベテラン' };
export const levelOf = staff => {
  const n = Number(staff.level);
  return n >= 1 && n <= 3 ? n : 2;
};

/** 一人で任せられないか（研修中、または半人前）。同じ側に一人前以上がいる時間にしか入れない。 */
export const needsHelp = staff => isTrainee(staff) || levelOf(staff) === 1;

/** 一人前以上か（研修中でなく、レベル2以上）。ピーク帯の「1人以上」や、半人前の付き添いに数える。 */
export const isCapable = staff => !isTrainee(staff) && levelOf(staff) >= 2;

/** ベテランか（研修中・半人前と同じ時間に入るよう優先する）。 */
const isVeteran = staff => !isTrainee(staff) && levelOf(staff) === 3;

/**
 * 週に入れる日数の上限（2026-12-09 オーナー要望：週の時間の上限をやめて日数にした）。
 * staff.daysMax が空・0なら上限なし。
 */
export const daysMaxOf = staff => { const n = Number(staff.daysMax); return n > 0 ? n : 7; };

/** 1日の上限を決めるときの曜日区分（平日／土日／祝日）。 */
export const dayKind = day => !day ? 'weekday' : day.dayType === 'holiday' ? 'holiday' : day.dayType === 'weekend' ? 'weekend' : 'weekday';

/**
 * その人の1日の勤務時間（分）。スタッフごとの設定（dayMin/dayMax）が無ければ全体の minLen/maxLen。
 * day を渡すと、平日・土日・祝日ごとの最長（staff.dayMaxBy）を使う（2026-12-04 オーナー要望）。
 * 最短が最長より長くなるときは、最短を最長に合わせる（上限を守る）。
 */
export function dayLenOf(staff, input, day) {
  let max = Number(staff.dayMax) || input.maxLen;
  const by = staff.dayMaxBy && Number(staff.dayMaxBy[dayKind(day)]);
  if (day && by) max = by;
  const min = Math.min(Number(staff.dayMin) || input.minLen, max);
  return { min, max };
}

/**
 * ファースト（開店から）に入れるか。オープン作業にチェックのある人が1人でもいれば、その人たちだけ。
 * まだ誰にもチェックが無いうちは、今までどおり誰でも入れる（チェックを付け忘れて朝が空になるのを防ぐ）。
 */
export const canOpen = (staff, input) => !!staff.opener || !(input.staff || []).some(x => x.opener);

/** 開店の時刻（営業開始）。 */
const openOf = input => input.openMin !== undefined ? input.openMin : input.slots[0];

/** その日の前日・翌日の 'YYYY-MM-DD'。 */
function shiftDate(date, n) {
  const d = new Date(date + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 前日にラスト（閉店まで）の人を、翌日のオープン（開店から）に入れない（2026-12-04 オーナー要望）。
 * list は {date, staffId, start, end} の配列。週の初日は input.prevClose（前の週の最終日にラストだった人）も見る。
 */
function closedDayBefore(input, list, staffId, date) {
  const prev = shiftDate(date, -1);
  if (input.days && input.days[0] && date === input.days[0].date && (input.prevClose || []).includes(staffId)) return true;
  return list.some(x => x.staffId === staffId && x.date === prev && x.end >= input.closeMin);
}
function opensDayAfter(input, list, staffId, date) {
  const next = shiftDate(date, 1);
  return list.some(x => x.staffId === staffId && x.date === next && x.start <= openOf(input));
}

/**
 * その人を入れてよい終了時刻の上限（分）。
 * 高校生は労働基準法により22時以降は働けないので、ここで止める。
 * 上限は入力（typeEndLimit）で渡す。店の都合でも足せるようにしてある。
 */
export function endLimitOf(staff, input) {
  const lim = (input.typeEndLimit || {})[staff.type];
  return lim === undefined ? input.closeMin : Math.min(lim, input.closeMin);
}

/** 組ませない相手かどうか。片方向だけ入っていても NG とみなす。 */
function isNG(a, b) {
  return (a.ng || []).includes(b.id) || (b.ng || []).includes(a.id);
}

/** slot がピーク帯に入っているか。peaks は分で持つ。 */
function inPeak(peaks, min) {
  return peaks.some(([a, b]) => min >= a && min < b);
}

/**
 * その日・その side・その slot に必要な人数。
 *  - 平日・土日・祝日の表から引く（祝日の表が無ければ土日の表を使う）
 *  - 土日・祝日のピーク帯なら weekendPeakBoost を足す
 *  - 繁忙期（input.busy）に入っていれば、その分を足す
 */
export function needAt(input, day, side, i) {
  // シフト表に置いた枠（空き枠・枠に入った人）があれば、その日はそれが必要人数
  const seats = (input.seats || []).filter(x => x.date === day.date && isSeat(x));
  if (seats.length) {
    const min = input.slots[i];
    return seats.filter(x => x.side === side && x.start <= min && min < x.end).length;
  }
  // シフト枠があれば、枠の人数がそのまま必要人数（ピーク帯の上乗せは枠の人数に含めて決める）
  if (input.frames && input.frames.length) {
    const min = input.slots[i];
    let base = 0;
    for (const f of framesOf(input, day)) if (f.start <= min && min < f.end) base += Number(f[side]) || 0;
    return base + busyExtra(input, day, side, min);
  }
  const table = input.demand[day.dayType] || input.demand.weekend || input.demand.weekday;
  const base = (table && table[side] && table[side][i]) || 0;
  const min = input.slots[i];
  const isHoliday = day.dayType === 'weekend' || day.dayType === 'holiday';
  const boost = (isHoliday && inPeak(input.peaks, min)) ? (input.weekendPeakBoost || 0) : 0;
  return base + boost + busyExtra(input, day, side, min);
}

/**
 * その日に使うシフト枠。祝日 → 日曜 → 土曜の順に、行のある区分を使う。
 * 土曜の行が無ければ日曜、日曜の行が無ければ土曜を使う。
 */
const FRAME_FALLBACK = {
  weekday: ['weekday'], sat: ['sat', 'sun'], sun: ['sun', 'sat'], holiday: ['holiday', 'sun', 'sat']
};
export function frameDayType(day) {
  if (day.dayType === 'holiday') return 'holiday';
  return day.dow === 5 ? 'sat' : day.dow === 6 ? 'sun' : 'weekday';
}
export function framesOf(input, day) {
  const all = input.frames || [];
  for (const t of FRAME_FALLBACK[frameDayType(day)]) {
    const list = all.filter(f => f.dayType === t);
    if (list.length) return list;
  }
  return [];
}

/** 繁忙期で増やす人数。日付は 'YYYY-MM-DD' の文字列どうしで比べる。 */
export function busyExtra(input, day, side, min) {
  let add = 0;
  for (const b of input.busy || []) {
    if (day.date < b.start || day.date > b.end) continue;
    if (b.ranges && b.ranges.length && !inPeak(b.ranges, min)) continue;
    add += Number(b[side]) || 0;
  }
  return add;
}

/**
 * シフト表に置く「枠」。人が入っていない枠（空き枠）は staffId が空。
 * 枠から入った人は frame（枠名）を持つ。手で足しただけの人は枠ではない。
 */
export const isSeat = x => !x.staffId || !!x.frame || x.source === 'seat';
export const isEmptySeat = x => !x.staffId;

/**
 * 曜日区分の枠（テンプレート）を、その週の日付ごとの空き枠に広げる。
 * 枠の人数が2なら空き枠を2つ置く。繁忙期は、枠の時間のどこかに掛かっていればその人数を足す。
 */
export function expandFrames(input) {
  const out = [];
  for (const day of input.days) {
    for (const f of framesOf(input, day)) {
      for (const side of ['hall', 'kitchen']) {
        let extra = 0;
        for (let m = f.start; m < f.end; m += input.grid) extra = Math.max(extra, busyExtra(input, day, side, m));
        const n = (Number(f[side]) || 0) + extra;
        for (let k = 0; k < n; k++) {
          out.push({ date: day.date, staffId: '', side, start: f.start, end: f.end, frame: f.name || '枠', source: 'auto' });
        }
      }
    }
  }
  return out;
}

/** その日が繁忙期に入っているか（画面の印用）。 */
export const busyOn = (input, date) =>
  (input.busy || []).filter(b => date >= b.start && date <= b.end);

const need = needAt;

/** 分を HH:MM にする。 */
const hhmm_ = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** 分を「10時」「10:30」のように短く書く（30分単位のときに半端が出る）。 */
const hShort = m => m % 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : `${m / 60}時`;

/** 連続する true を「10〜12時」「10:30〜12時」のような文字列にまとめる。 */
export function ranges(flags, slots, grid) {
  const out = [];
  let st = -1;
  for (let i = 0; i <= flags.length; i++) {
    if (i < flags.length && flags[i]) {
      if (st < 0) st = i;
    } else if (st >= 0) {
      const from = slots[st], to = slots[i - 1] + grid;
      // どちらも丁度の時刻なら従来どおり「10〜12時」
      out.push(from % 60 || to % 60 ? `${hShort(from)}〜${hShort(to)}` : `${from / 60}〜${to / 60}時`);
      st = -1;
    }
  }
  return out.join('、');
}

/* ---------- 自動作成 ---------- */

/**
 * 叩き台を作る（貪欲法）。
 * @returns {Array<{date,staffId,side,start,end}>} start/end は分
 */
export function generate(input) {
  if (input.frames && input.frames.length) return generateByFrames(input);
  const { staff, days, slots, grid } = input;
  const openMin = openOf(input);
  const rules = input.rules;
  const nSlots = slots.length;

  // 長さの計算はすべてスロット数で行う。勤務の長さは人ごと（レベル・個別設定）に決まる
  const lenOf = (s, day) => {
    const d = dayLenOf(s, input, day);
    const mn = Math.max(1, Math.round(d.min / grid));
    return { minLen: mn, maxLen: Math.max(mn, Math.round(d.max / grid)) };
  };

  const used = {};            // 週の使用スロット数（偏りを避けるのに使う）
  staff.forEach(s => { used[s.id] = 0; });
  const workDays = {};        // 週に入った日数
  const out = [];

  // 忙しい日から埋める（土→日→金→月→火→水→木）。上限時間を先に使い切らせる
  const order = [5, 6, 4, 0, 1, 2, 3];

  for (const di of order) {
    const day = days[di];
    const placed = [];                                   // この日の配置
    const cover = { hall: new Array(nSlots).fill(0), kitchen: new Array(nSlots).fill(0) };
    const lead = new Array(nSlots).fill(0);
    const v3 = { hall: new Array(nSlots).fill(0), kitchen: new Array(nSlots).fill(0) };   // 一人前以上の人数
    const t1 = { hall: new Array(nSlots).fill(0), kitchen: new Array(nSlots).fill(0) };   // 研修中・半人前の人数
    const t3 = { hall: new Array(nSlots).fill(0), kitchen: new Array(nSlots).fill(0) };   // ベテランの人数
    const done = new Set();                              // 1日1人1回まで
    let closerCount = 0;
    let openerCount = 0;

    for (;;) {
      let best = null;

      for (const s of staff) {
        if (done.has(s.id)) continue;
        const req = input.requests[s.id] && input.requests[s.id][day.date];
        if (!req) continue;

        // 週の上限の残り（スロット数）
        // 週に入れる日数を使い切った人は入れない（週の時間の上限はやめた）
        if ((workDays[s.id] || 0) >= daysMaxOf(s)) continue;
        const rem = Infinity;
        const { minLen, maxLen } = lenOf(s, day);
        if (rem < minLen) continue;

        const a0 = slots.indexOf(req.start);
        const a1 = slots.indexOf(req.end);
        // 希望の終わりが営業終了と同じなら slots に無いので末尾扱いにする
        let reqEnd = a1 >= 0 ? a1 : nSlots;
        if (a0 < 0) continue;
        // ファースト（開店から）は、オープン作業ができる人だけ。前日ラストの人も入れない
        let aFrom = a0;
        if (slots[aFrom] <= openMin && (!canOpen(s, input) || closedDayBefore(input, out, s.id, day.date))) aFrom = Math.max(aFrom, 1);

        // 高校生は22時まで。区分ごとの上限を超える候補は作らない
        const limit = endLimitOf(s, input);
        if (limit < input.closeMin) {
          const li = slots.indexOf(limit);
          reqEnd = Math.min(reqEnd, li >= 0 ? li : nSlots);
        }

        // ラスト（閉店まで）は締め作業ができる人だけ。できない人は閉店の1コマ前で終わらせる
        //（2026-11-25 オーナー要望。ルール「締め」を切っていても守る）
        if (!s.closer && reqEnd >= nSlots) reqEnd = nSlots - 1;
        // 翌日にオープンで入っている人は、この日のラストに入れない
        if (reqEnd >= nSlots && opensDayAfter(input, out, s.id, day.date)) reqEnd = nSlots - 1;

        const trainee = needsHelp(s);          // 研修中・半人前
        const veteran = isVeteran(s);
        for (const side of sidesOf(s)) {

          for (let a = aFrom; a + minLen <= reqEnd; a++) {
            const maxHere = Math.min(maxLen, reqEnd - a, rem);
            for (let len = minLen; len <= maxHere; len++) {
              const e = a + len;

              // NG相手と時間が重なる候補は捨てる
              if (rules.ng && placed.some(p =>
                isNG(p.staff, s) && p.a < e && a < p.e)) continue;

              // 研修中・半人前は、同じ側に一人前以上がいる時間にしか入れない
              if (rules.rookie && trainee) {
                let ok = true;
                for (let i = a; i < e; i++) if (v3[side][i] === 0) { ok = false; break; }
                if (!ok) continue;
              }

              let hit = 0, lh = 0, ph = 0, alone = 0, useful = 0, teach = 0;
              for (let i = a; i < e; i++) {
                let u = false;
                const nd = need(input, day, side, i);
                if (cover[side][i] < nd) { hit++; u = true; }
                // need>0 の時間に限る（デモには無い条件。docs/04 参照）
                if (rules.leader && s.leader && lead[i] === 0 && nd > 0) { lh++; u = true; }
                // ピーク帯に「一人前以上の人」を置きたい
                if (rules.peak3 && !trainee && inPeak(input.peaks, slots[i]) && v3[side][i] === 0 && nd > 0) { ph++; u = true; }
                // 研修中・半人前を1人にしない
                if (rules.rookie && trainee && v3[side][i] === 0) alone++;
                // 研修中・半人前とベテランを同じ時間に組む
                if (trainee && t3[side][i] > 0) teach++;
                if (veteran && t1[side][i] > 0) teach++;
                if (u) useful++;
              }
              let ch = 0;
              const endMin = a + len < nSlots ? slots[a + len] : slots[nSlots - 1] + grid;
              if (rules.close && s.closer && endMin === input.closeMin && closerCount === 0) ch = 1;
              // オープン作業の人がまだいなければ、開店から入れるオープン作業の人を優先
              if (rules.open && s.opener && a === 0 && openerCount === 0) ch += 1;

              if (!useful) continue;

              const score = WEIGHTS.hit * hit
                + WEIGHTS.leader * lh
                + WEIGHTS.peak3 * ph
                + WEIGHTS.close * ch * (60 / grid)     // 締めのごほうびは1回きりなので、刻みが細かいときは釣り合うように増やす
                - WEIGHTS.waste * (len - useful)
                - WEIGHTS.rookie * alone
                + WEIGHTS.teach * teach
                - (used[s.id] * grid / 60) / WEIGHTS.usedDiv;

              if (!best || score > best.score) best = { score, staff: s, side, a, e, trainee, veteran };
            }
          }
        }
      }

      if (!best || best.score <= 0) break;

      placed.push(best);
      done.add(best.staff.id);
      used[best.staff.id] += best.e - best.a;
      workDays[best.staff.id] = (workDays[best.staff.id] || 0) + 1;
      for (let i = best.a; i < best.e; i++) {
        cover[best.side][i]++;
        if (best.staff.leader) lead[i]++;
        if (!best.trainee) v3[best.side][i]++;   // 一人前以上の人数
        if (best.trainee) t1[best.side][i]++;
        if (best.veteran) t3[best.side][i]++;
      }
      const endMin = best.e < nSlots ? slots[best.e] : slots[nSlots - 1] + grid;
      if (best.staff.closer && endMin === input.closeMin) closerCount++;
      if (best.staff.opener && best.a === 0) openerCount++;

      out.push({
        date: day.date,
        staffId: best.staff.id,
        side: best.side,
        start: slots[best.a],
        end: endMin
      });
    }
  }

  return out;
}

/**
 * シフト枠で叩き台を作る（2026-11-29 オーナー要望／2026-12-04 日付ごとの枠に作り直し）。
 * 曜日区分の枠を、その週の日付ごとの空き枠に広げ（expandFrames）、空き枠に人を当てはめる（fillSeats）。
 * @returns 人が入った枠だけ（{date,staffId,side,start,end,frame}）
 */
export function generateByFrames(input) {
  return fillSeats(input, expandFrames(input)).filter(x => x.staffId);
}

/** 曜日区分の枠から空き枠を置いて当てはめる。空き枠（入る人がいなかった枠）も返す。 */
export function generateWithSeats(input) {
  return fillSeats(input, expandFrames(input));
}

/**
 * 空き枠に人を当てはめる（2026-12-04 オーナー要望）。すでに人が入っている枠・手で足した人はそのまま。
 *
 *  1. 希望が枠をまるごと含む人を入れる（9時間の希望でも、6時間の枠に収まれば入る）。
 *     順番は ベテラン → 一人前 → 半人前 → 研修中。同じなら、その週にまだ入っていない人から
 *     ただし、その時間にまだ責任者・オープン・締めがいないときは、それができる人を先に入れる（必須のルール）
 *  2. それでも空いている枠だけ、一部しか入れない人をその時間だけ入れる。残りの時間は空き枠のまま残す
 *  3. 1日1人1枠。週の上限・1日の最長（平日/土日/祝日）・高校生の22時・研修中/半人前は一人前以上と一緒・NG組み合わせ を守る
 *  4. ラスト（閉店まで）は締め、ファースト（開店から）はオープン作業ができる人だけ。
 *     前日ラストの人は翌日のオープンに入れない
 *  閉店までの枠 → 開店からの枠 → 朝から順、の順に埋める（締め・オープン・夜の責任者を先に確保するため）
 *
 * @param seats {date, staffId('' なら空き), side, start, end, frame?, source?} の配列
 * @returns 新しい配列（元の配列は変えない）
 */
export function fillSeats(input, seats) {
  const { staff, days, grid } = input;
  const rules = input.rules || {};
  const closeMin = input.closeMin, openMin = openOf(input);
  const byId = Object.fromEntries(staff.map(x => [x.id, x]));
  const result = seats.map(x => ({ ...x }));
  const used = {};                                   // 週の勤務（分）。偏りを避けるのに使う
  staff.forEach(x => { used[x.id] = 0; });
  result.forEach(x => { if (x.staffId && used[x.staffId] !== undefined) used[x.staffId] += x.end - x.start; });
  // 週に入った日（同じ日に2つ入っていても1日）
  const daysOf = id => new Set(result.filter(x => x.staffId === id).map(x => x.date)).size;
  const rankOf = x => (isTrainee(x) ? 0 : levelOf(x));

  for (const di of [5, 6, 4, 0, 1, 2, 3]) {          // 忙しい日から
    const day = days[di];
    if (!day) continue;
    const filledToday = () => result.filter(x => x.date === day.date && x.staffId && byId[x.staffId])
      .map(x => ({ staff: byId[x.staffId], side: x.side, start: x.start, end: x.end }));
    const done = new Set(filledToday().map(p => p.staff.id));    // 1日1人1枠

    const capableAll = (placed, side, a, b) => {
      for (let m = a; m < b; m += grid) {
        if (!placed.some(p => p.side === side && isCapable(p.staff) && p.start <= m && m < p.end)) return false;
      }
      return true;
    };
    const leaderAll = (placed, a, b) => {
      for (let m = a; m < b; m += grid) if (!placed.some(p => p.staff.leader && p.start <= m && m < p.end)) return false;
      return true;
    };

    const candidate = (seat, phase, only) => {
      const placed = filledToday();
      const side = seat.side;
      let best = null;
      for (const x of (only ? [only] : staff)) {
        if (done.has(x.id) || !sidesOf(x).includes(side)) continue;
        const req = input.requests[x.id] && input.requests[x.id][day.date];
        if (!req) continue;
        const d = dayLenOf(x, input, day);
        const limit = endLimitOf(x, input);
        const last = x.closer ? closeMin : closeMin - grid;                 // ラストは締めができる人だけ
        const noOpen = !canOpen(x, input) || closedDayBefore(input, result, x.id, day.date);
        const first = noOpen ? openMin + grid : openMin;                     // ファーストはオープン作業の人だけ
        const lastOk = opensDayAfter(input, result, x.id, day.date) ? Math.min(last, closeMin - grid) : last;
        let a, b;
        if (phase === 'full') {
          a = seat.start; b = seat.end;
          if (req.start > a || req.end < b || b > limit || b > lastOk || a < first || b - a > d.max) continue;
        } else {
          a = Math.max(seat.start, req.start, first);
          b = Math.min(seat.end, req.end, limit, lastOk);
          // 1日の最長より長いときは、閉店までの枠なら後ろ（ラスト）を、それ以外は前を取る。
          // 前から取ると、締めの人が「17〜22時」に入ってラストの22〜24時が空いたままになる（2026-12-09）
          if (b - a > d.max) {
            if (seat.end === closeMin && b === closeMin) a = b - d.max; else b = a + d.max;
          }
          if (b <= a || b - a < Math.min(d.min, seat.end - seat.start)) continue;
        }
        if (daysOf(x.id) >= daysMaxOf(x)) continue;          // 週に入れる日数を使い切った
        if (rules.ng && placed.some(p => isNG(p.staff, x) && p.start < b && a < p.end)) continue;
        if (rules.rookie && needsHelp(x) && !capableAll(placed, side, a, b)) continue;

        // 必須のルールで、まだ誰もいないもの（責任者・締め・オープン）を満たせる人は先に入れる
        const needLeader = rules.leader && x.leader && !leaderAll(placed, a, b) ? 1 : 0;
        const needCloser = rules.close && x.closer && b === closeMin
          && !placed.some(p => p.end === closeMin && p.staff.closer) ? 1 : 0;
        const needOpener = rules.open && x.opener && a === openMin
          && !placed.some(p => p.start === openMin && p.staff.opener) ? 1 : 0;
        const key = [
          seat.end === closeMin && b === closeMin ? 1 : 0,   // 閉店までの枠は、閉店まで入れる人（締めの人）を先に
          needCloser + needLeader + needOpener,
          rankOf(x),                                  // ベテランから
          phase === 'part' ? b - a : 0,               // 一部のときは長く入れる人から
          -used[x.id],                                // その週にまだ入っていない人から
          sidesOf(x).length === 1 ? 1 : 0,            // 片方しかできない人を先に（両方できる人を残す）
          x.leader ? 1 : 0
        ];
        if (!best || cmpDesc(key, best.key) < 0) best = { key, staff: x, a, b };
      }
      return best;
    };

    // 入れられる人が少ない枠から埋める（2026-12-09）。
    // 順番が決め打ちだと、ホールもキッチンもできる人が先に埋めた側（キッチンなど）に取られ、もう片方が空く
    const countFor = (seat, phase) => staff.filter(x => !done.has(x.id) && candidate(seat, phase, x)).length;
    for (const phase of ['full', 'part']) {
      const tried = new Set();
      for (;;) {
        const empties = result.filter(x => x.date === day.date && !x.staffId && !tried.has(x));
        if (!empties.length) break;
        let seat = null, fewest = Infinity;
        for (const e of empties) {
          const n = countFor(e, phase);
          if (!n) continue;
          // 同じ人数なら、閉店までの枠 → 開店からの枠 → 早い枠
          const tie = seat && ((e.end === closeMin) - (seat.end === closeMin)
            || (e.start === openMin) - (seat.start === openMin) || seat.start - e.start || seat.end - e.end) > 0;
          if (n < fewest || (n === fewest && tie)) { seat = e; fewest = n; }
        }
        if (!seat) break;                                  // どの空き枠にも入れる人がいない
        tried.add(seat);
        const pick = candidate(seat, phase);
        if (!pick) continue;
        // 一部だけ入るときは、残りの時間を空き枠として残す
        if (pick.a > seat.start) result.push({ ...seat, end: pick.a, staffId: '' });
        if (pick.b < seat.end) result.push({ ...seat, start: pick.b, staffId: '' });
        seat.staffId = pick.staff.id;
        seat.start = pick.a; seat.end = pick.b;
        seat.source = seat.source === 'seat' ? 'seat' : 'auto';
        done.add(pick.staff.id);
        used[pick.staff.id] += pick.b - pick.a;
      }
    }
  }
  // 1コマに満たない切れ端の空き枠は捨てる
  return result.filter(x => x.staffId || x.end - x.start >= grid);
}

/** 並べ替えのキーを大きい順に比べる（a が先なら負）。 */
function cmpDesc(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
}

/* ---------- チェック ---------- */

/**
 * 1日分のチェック。
 * @returns {Array<{kind,level,message}>}
 */
export function checks(input, shifts, date) {
  const { staff, slots, grid, rules } = input;
  const day = input.days.find(d => d.date === date);
  const nSlots = slots.length;
  const byId = Object.fromEntries(staff.map(s => [s.id, s]));
  // 空き枠（人が入っていない枠）は人として数えない。必要人数のほうに数える（needAt）
  const all = shifts.filter(x => x.staffId && byId[x.staffId]);
  const list = all.filter(x => x.date === date)
    .map(x => ({ ...x, staff: byId[x.staffId] }));
  const out = [];
  input = { ...input, seats: input.seats || shifts };

  // その slot に入っている人
  const at = i => list.filter(x => x.start <= slots[i] && slots[i] < x.end);

  // 不足
  let short = 0;
  for (const side of ['hall', 'kitchen']) {
    for (let i = 0; i < nSlots; i++) {
      const c = at(i).filter(x => x.side === side).length;
      short += Math.max(0, need(input, day, side, i) - c);
    }
  }
  if (short) {
    // 表示は「人×h」。スロット数そのままではなく grid で時間に直す
    const hours = short * grid / 60;
    out.push({ kind: '不足', level: lv('不足'), message: `人手が足りない時間 合計${hours}人×h` });
  }

  // 責任者
  if (rules.leader) {
    const f = Array.from({ length: nSlots }, (_, i) =>
      need(input, day, 'hall', i) + need(input, day, 'kitchen', i) > 0 &&
      !at(i).some(x => x.staff.leader));
    const t = ranges(f, slots, grid);
    if (t) out.push({ kind: '責任者', level: lv('責任者'), message: `責任者がいない：${t}` });
  }

  // ピーク帯のレベル3
  if (rules.peak3) {
    for (const side of ['hall', 'kitchen']) {
      const f = Array.from({ length: nSlots }, (_, i) =>
        inPeak(input.peaks, slots[i]) && need(input, day, side, i) > 0 &&
        !at(i).some(x => x.side === side && isCapable(x.staff)));
      const t = ranges(f, slots, grid);
      if (t) {
        const label = side === 'hall' ? 'ホール' : 'キッチン';
        out.push({ kind: 'ピーク', level: lv('ピーク'), message: `${label}に一人前以上の人がいない：${t}` });
      }
    }
  }

  // 締め
  if (rules.close && !list.some(x => x.end === input.closeMin && x.staff.closer)) {
    out.push({ kind: '締め', level: lv('締め'), message: '閉店時に締め作業ができる人がいない' });
  }

  // 同じ人が同じ日に2回入っている（手直しで枠の人を入れ替えている途中など）。どちらかを外してもらう
  const seen = {};
  list.forEach(x => {
    if (seen[x.staffId]) {
      if (seen[x.staffId] === 1) out.push({ kind: '重複', level: 'error', message: `${x.staff.name}さんがこの日に2回入っています。どちらかを外してください` });
      seen[x.staffId]++;
    } else seen[x.staffId] = 1;
  });

  // オープン（開店時）にオープン作業ができる人がいない
  const openMin = openOf(input);
  if (rules.open && list.length && (input.staff || []).some(x => x.opener)
      && !list.some(x => x.start <= openMin && x.staff.opener)) {
    out.push({ kind: 'オープン', level: lv('オープン'), message: '開店時にオープン作業ができる人がいない' });
  }

  // ファースト（開店から）にオープン作業ができない人が入っている
  list.forEach(x => {
    if (x.start <= openMin && !canOpen(x.staff, input)) {
      out.push({ kind: 'ファースト', level: 'error', message: `${x.staff.name}さんはオープン作業ができないので、開店（${hhmm_(openMin)}）からは入れません` });
    }
  });

  // 前日ラストの人が、この日のオープンに入っている
  list.forEach(x => {
    if (x.start <= openMin && closedDayBefore(input, all, x.staffId, date)) {
      out.push({ kind: '前日ラスト', level: 'warn', message: `${x.staff.name}さんは前日ラストまでなので、オープンは避けてください` });
    }
  });

  // ラスト（閉店まで）に締め作業ができない人が入っている（手直しで入れたとき）
  list.forEach(x => {
    if (x.end >= input.closeMin && !x.staff.closer) {
      out.push({ kind: 'ラスト', level: 'error', message: `${x.staff.name}さんは締め作業ができないので、ラスト（${hhmm_(input.closeMin)}まで）には入れません` });
    }
  });

  // 区分の時間制限（高校生は22時まで）
  list.forEach(x => {
    const limit = endLimitOf(x.staff, input);
    if (x.end > limit) {
      out.push({
        kind: '時間外', level: 'error',
        message: `${x.staff.name}さん（${x.staff.type}）は${hhmm_(limit)}までです：${hhmm_(x.start)}〜${hhmm_(x.end)}`
      });
    }
  });

  // 担当業務の外の側に入っている。手直しでは担当外の人も選べるので「注意」（2026-12-16）
  list.forEach(x => {
    if (!sidesOf(x.staff).includes(x.side)) {
      const label = x.side === 'hall' ? 'ホール' : 'キッチン';
      out.push({ kind: '担当外', level: 'warn', message: `${x.staff.name}さんは${label}の担当ではありません` });
    }
  });

  // 1日の勤務時間（レベル・個別設定）から外れている
  list.forEach(x => {
    const d = dayLenOf(x.staff, input, day);
    const len = x.end - x.start;
    if (len < d.min || len > d.max) {
      const want = d.min === d.max ? `${d.min / 60}時間` : `${d.min / 60}〜${d.max / 60}時間`;
      out.push({ kind: '勤務時間', level: 'warn', message: `${x.staff.name}さんの勤務が${len / 60}時間です（決まりは${want}）` });
    }
  });

  // NG
  if (rules.ng) {
    list.forEach((a, i) => list.slice(i + 1).forEach(b => {
      if (isNG(a.staff, b.staff) && a.start < b.end && b.start < a.end) {
        out.push({ kind: 'NG', level: lv('NG'), message: `${a.staff.name}さんと${b.staff.name}さんが同じ時間` });
      }
    }));
  }

  // 教育中
  if (rules.rookie) {
    list.forEach(x => {
      if (!needsHelp(x.staff)) return;
      const f = Array.from({ length: nSlots }, (_, i) =>
        slots[i] >= x.start && slots[i] < x.end &&
        !at(i).some(y => y.side === x.side && isCapable(y.staff)));
      const t = ranges(f, slots, grid);
      if (t) out.push({ kind: '研修中', level: lv('研修中'), message: `${x.staff.name}さん（${isTrainee(x.staff) ? '研修中' : '半人前'}）が1人になる時間：${t}` });
    });
  }

  return out;

  // level は Rules シートの level 列から読む。無ければ既定値
  function lv(kind) {
    const key = { '不足': null, '責任者': 'leader', 'ピーク': 'peak3', '締め': 'close', 'NG': 'ng', '研修中': 'rookie', '時間外': null, '担当外': null, '勤務時間': null, 'ラスト': null,
      'オープン': 'open', 'ファースト': null, '前日ラスト': null, '重複': null }[kind];
    if (!key) return 'error';
    return (input.ruleLevels && input.ruleLevels[key]) || (key === 'rookie' ? 'warn' : 'error');
  }
}

/** 全日分のチェックをまとめて返す。 */
export function checksAll(input, shifts) {
  return input.days.map(d => ({ date: d.date, items: checks(input, shifts, d.date) }));
}
