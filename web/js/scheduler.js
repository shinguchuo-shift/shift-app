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
 * その人の1日の勤務時間（分）。スタッフごとの設定（dayMin/dayMax）が無ければ全体の minLen/maxLen。
 */
export function dayLenOf(staff, input) {
  const min = Number(staff.dayMin) || input.minLen;
  const max = Math.max(min, Number(staff.dayMax) || input.maxLen);
  return { min, max };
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
  const rules = input.rules;
  const nSlots = slots.length;

  // 長さの計算はすべてスロット数で行う。勤務の長さは人ごと（レベル・個別設定）に決まる
  const lenOf = s => {
    const d = dayLenOf(s, input);
    const mn = Math.max(1, Math.round(d.min / grid));
    return { minLen: mn, maxLen: Math.max(mn, Math.round(d.max / grid)) };
  };

  const used = {};            // 週の使用スロット数
  staff.forEach(s => { used[s.id] = 0; });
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

    for (;;) {
      let best = null;

      for (const s of staff) {
        if (done.has(s.id)) continue;
        const req = input.requests[s.id] && input.requests[s.id][day.date];
        if (!req) continue;

        // 週の上限の残り（スロット数）
        const capSlots = Math.floor(s.capMin / grid);
        const rem = capSlots - used[s.id];
        const { minLen, maxLen } = lenOf(s);
        if (rem < minLen) continue;

        const a0 = slots.indexOf(req.start);
        const a1 = slots.indexOf(req.end);
        // 希望の終わりが営業終了と同じなら slots に無いので末尾扱いにする
        let reqEnd = a1 >= 0 ? a1 : nSlots;
        if (a0 < 0) continue;

        // 高校生は22時まで。区分ごとの上限を超える候補は作らない
        const limit = endLimitOf(s, input);
        if (limit < input.closeMin) {
          const li = slots.indexOf(limit);
          reqEnd = Math.min(reqEnd, li >= 0 ? li : nSlots);
        }

        // ラスト（閉店まで）は締め作業ができる人だけ。できない人は閉店の1コマ前で終わらせる
        //（2026-11-25 オーナー要望。ルール「締め」を切っていても守る）
        if (!s.closer && reqEnd >= nSlots) reqEnd = nSlots - 1;

        const trainee = needsHelp(s);          // 研修中・半人前
        const veteran = isVeteran(s);
        for (const side of sidesOf(s)) {

          for (let a = a0; a + minLen <= reqEnd; a++) {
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
      for (let i = best.a; i < best.e; i++) {
        cover[best.side][i]++;
        if (best.staff.leader) lead[i]++;
        if (!best.trainee) v3[best.side][i]++;   // 一人前以上の人数
        if (best.trainee) t1[best.side][i]++;
        if (best.veteran) t3[best.side][i]++;
      }
      const endMin = best.e < nSlots ? slots[best.e] : slots[nSlots - 1] + grid;
      if (best.staff.closer && endMin === input.closeMin) closerCount++;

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
 * シフト枠で叩き台を作る（2026-11-29 オーナー要望）。
 *
 *  1. 枠ごとに、希望が枠をまるごと含む人を ベテラン → 一人前 → 半人前 → 研修中 の順に入れる
 *     （同じレベルなら、その週にまだ入っていない人から。偏らないように）
 *     ただし、その時間にまだ責任者がいない・閉店の締めがいないときは、それができる人を先に入れる（必須のルール）
 *  2. それでも足りない枠だけ、一部しか入れない人をその時間だけ入れる
 *  3. 1日1枠まで。週の上限・1日の最長・高校生の22時・研修中/半人前は一人前以上と一緒・NG組み合わせ は守る
 *  閉店までの枠を先に埋め、そのあと朝から順に埋める（夜の責任者・締めを先に確保するため）
 *  4. 閉店まで（ラスト）は締め作業ができる人だけ。できない人は閉店の1コマ前まで（2.で入る）
 *
 * 枠の時刻は分で持つが、30分刻み（grid）にそろっている前提。
 * @returns {Array<{date,staffId,side,start,end}>} start/end は分
 */
export function generateByFrames(input) {
  const { staff, days, grid } = input;
  const rules = input.rules || {};
  const closeMin = input.closeMin;
  const used = {};                      // 週の勤務（分）
  staff.forEach(s => { used[s.id] = 0; });
  const out = [];
  const rankOf = s => (isTrainee(s) ? 0 : levelOf(s));

  for (const di of [5, 6, 4, 0, 1, 2, 3]) {          // 忙しい日から
    const day = days[di];
    if (!day) continue;
    // 閉店までの枠を先に埋める。1日1枠なので、朝から順に埋めると、夜まで出られるベテランや
    // 締めの人が夕方の枠で使われてしまい、夜に責任者・締めがいなくなる
    const frames = framesOf(input, day).slice().sort((a, b) =>
      (b.end === closeMin) - (a.end === closeMin) || a.start - b.start || a.end - b.end);
    const placed = [];                  // { staff, side, start, end, frame }
    const done = new Set();             // 1日1枠

    // 繁忙期は、枠の時間のどこかに掛かっていれば、その人数を足す
    const needOf = (f, side) => {
      let extra = 0;
      for (let m = f.start; m < f.end; m += grid) extra = Math.max(extra, busyExtra(input, day, side, m));
      return (Number(f[side]) || 0) + extra;
    };
    const capableAll = (side, a, b) => {
      for (let m = a; m < b; m += grid) {
        if (!placed.some(p => p.side === side && isCapable(p.staff) && p.start <= m && m < p.end)) return false;
      }
      return true;
    };

    const leaderAll = (a, b) => {
      for (let m = a; m < b; m += grid) if (!placed.some(p => p.staff.leader && p.start <= m && m < p.end)) return false;
      return true;
    };

    const candidate = (f, side, phase) => {
      let best = null;
      for (const s of staff) {
        if (done.has(s.id) || !sidesOf(s).includes(side)) continue;
        const req = input.requests[s.id] && input.requests[s.id][day.date];
        if (!req) continue;
        const d = dayLenOf(s, input);
        const limit = endLimitOf(s, input);
        const last = s.closer ? closeMin : closeMin - grid;     // ラストは締めができる人だけ
        let a, b;
        if (phase === 'full') {
          a = f.start; b = f.end;
          if (req.start > a || req.end < b || b > limit || b > last || b - a > d.max) continue;
        } else {
          a = Math.max(f.start, req.start);
          b = Math.min(f.end, req.end, limit, last);
          if (b - a > d.max) b = a + d.max;
          if (b - a < Math.min(d.min, f.end - f.start) || b <= a) continue;
        }
        if (used[s.id] + (b - a) > s.capMin) continue;
        if (rules.ng && placed.some(p => isNG(p.staff, s) && p.start < b && a < p.end)) continue;
        if (rules.rookie && needsHelp(s) && !capableAll(side, a, b)) continue;

        // 必須のルールで、まだ誰もいないもの（責任者・締め）を満たせる人は先に入れる
        const needLeader = rules.leader && s.leader && !leaderAll(a, b) ? 1 : 0;
        const needCloser = rules.close && s.closer && b === closeMin
          && !placed.some(p => p.end === closeMin && p.staff.closer) ? 1 : 0;
        const key = [
          needCloser + needLeader,
          rankOf(s),                                  // ベテランから
          phase === 'part' ? b - a : 0,               // 一部のときは長く入れる人から
          -used[s.id],                                // その週にまだ入っていない人から
          sidesOf(s).length === 1 ? 1 : 0,            // 片方しかできない人を先に（両方できる人を残す）
          s.leader ? 1 : 0
        ];
        if (!best || cmpDesc(key, best.key) < 0) best = { key, staff: s, side, a, b };
      }
      return best;
    };

    for (const phase of ['full', 'part']) {
      for (const f of frames) {
        for (;;) {
          const short = ['hall', 'kitchen']
            .map(side => ({ side, n: needOf(f, side) - placed.filter(p => p.frame === f && p.side === side).length }))
            .filter(x => x.n > 0)
            .sort((x, y) => y.n - x.n);
          if (!short.length) break;
          let pick = null;
          for (const x of short) { pick = candidate(f, x.side, phase); if (pick) break; }
          if (!pick) break;
          placed.push({ staff: pick.staff, side: pick.side, start: pick.a, end: pick.b, frame: f });
          done.add(pick.staff.id);
          used[pick.staff.id] += pick.b - pick.a;
          out.push({ date: day.date, staffId: pick.staff.id, side: pick.side, start: pick.a, end: pick.b });
        }
      }
    }
  }
  return out;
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
  const list = shifts.filter(x => x.date === date)
    .map(x => ({ ...x, staff: byId[x.staffId] }));
  const out = [];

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

  // 担当業務の外の側に入っている
  list.forEach(x => {
    if (!sidesOf(x.staff).includes(x.side)) {
      const label = x.side === 'hall' ? 'ホール' : 'キッチン';
      out.push({ kind: '担当外', level: 'error', message: `${x.staff.name}さんは${label}の担当ではありません` });
    }
  });

  // 1日の勤務時間（レベル・個別設定）から外れている
  list.forEach(x => {
    const d = dayLenOf(x.staff, input);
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
    const key = { '不足': null, '責任者': 'leader', 'ピーク': 'peak3', '締め': 'close', 'NG': 'ng', '研修中': 'rookie', '時間外': null, '担当外': null, '勤務時間': null, 'ラスト': null }[kind];
    if (!key) return 'error';
    return (input.ruleLevels && input.ruleLevels[key]) || (key === 'rookie' ? 'warn' : 'error');
  }
}

/** 全日分のチェックをまとめて返す。 */
export function checksAll(input, shifts) {
  return input.days.map(d => ({ date: d.date, items: checks(input, shifts, d.date) }));
}
