/**
 * シートの名前と列の対応表。ここだけ見れば「コードの名前」と「シートの見出し」が分かる。
 *
 * 考え方：
 *  - 店長が見るスプレッドシートは **日本語**
 *  - コードの中は短い英語のキー（staff_id など）のまま
 *  - その橋渡しをこのファイルがやる
 *
 * 列を増やす・名前を変えるときは、ここだけ直せばよい。
 * シートの見出しを店長が手で書き換えると読めなくなるので、見出しの行は触らないよう伝えること。
 */

/** シート名：コードのキー → スプレッドシートのタブ名 */
var SHEET_NAME = {
  Settings:     '設定',
  Staff:        'スタッフ',
  UsualPattern: 'いつもの勤務',
  Periods:      '期間',
  Submissions:  '提出',
  Requests:     '希望',
  Demand:       '必要人数',
  Frames:       'シフト枠',
  FramesHall:   'シフト枠（ホール）',
  FramesKitchen:'シフト枠（キッチン）',
  Rules:        'ルール',
  Shifts:       'シフト',
  DayNotes:     '備考',
  Holidays:     '祝日',
  BusyPeriods:  '繁忙期',
  Log:          'ログ'
};

/** 出力するシフト表シートの名前（確定するたびに作る） */
function shiftSheetName(periodId) {
  return 'シフト表_' + periodId;
}

/** 印刷設定済みのテンプレート（あれば複製して使う） */
var TEMPLATE_SHEET = '_シフト表テンプレート';

/**
 * 列：コードのキー → シートの見出し。並び順がそのまま列の順番。
 */
var COLUMNS = {
  Settings: [
    ['key',   '設定名'],
    ['value', '値'],
    ['note',  '説明']
  ],

  Staff: [
    ['staff_id',          'スタッフID'],
    ['name',              '名前'],
    ['type',              '区分'],
    ['role',              '権限'],
    ['active',            '在籍'],
    ['line_user_id',      'LINEユーザーID'],
    ['invite_code',       '招待コード'],
    ['invite_expires_at', '招待コードの期限'],
    ['weekly_cap_min',    '週の上限（時間・使っていません）'],   // 2026-12-09 から使わない（週に入れる日数に変えた）
    ['week_days',         '週に入れる日数'],
    ['leader',            '責任者'],
    ['closer',            '締め作業'],
    ['opener',            'オープン作業'],
    ['duty',              '担当業務'],
    ['staff_level',       'スタッフレベル'],
    ['day_min_h',         '1日の最短（時間）'],
    ['day_max_h',         '1日の最長（平日）'],
    ['day_max_h_we',      '1日の最長（土日）'],
    ['day_max_h_hol',     '1日の最長（祝日）'],
    ['ng_staff_ids',      '組ませない相手'],
    ['color_hue',         '色'],
    ['memo',              'メモ']
  ],

  UsualPattern: [
    ['staff_id',  'スタッフID'],
    ['dow',       '曜日'],
    ['start_min', '開始'],
    ['end_min',   '終了']
  ],

  // kind='month' は月の暫定、kind='week' は週の確認。
  // 週の parent_id に、その週が属する月の period_id を入れる。
  Periods: [
    ['period_id',   '期間ID'],
    ['kind',        '種類'],
    ['parent_id',   '親の期間ID'],
    ['start_date',  '開始日'],
    ['end_date',    '終了日'],
    ['deadline_at', '〆切'],
    ['status',      '状態'],
    ['revision',    '版']
  ],

  Submissions: [
    ['period_id',    '期間ID'],
    ['staff_id',     'スタッフID'],
    ['submitted_at', '提出日時'],
    ['updated_at',   '更新日時'],
    ['method',       '方法']
  ],

  Requests: [
    ['period_id', '期間ID'],
    ['staff_id',  'スタッフID'],
    ['date',      '日付'],
    ['start_min', '開始'],
    ['end_min',   '終了'],
    ['rev',       '版'],
    ['active',    '有効']
  ],

  Demand: [
    ['day_type',  '平日・土日'],
    ['start_min', '開始'],
    ['hall',      'ホール'],
    ['kitchen',   'キッチン']
  ],

  // シフト枠（2026-11-29 オーナー要望）。朝・昼・夕方・夜などの枠を先に決め、希望を出している人を当てこむ。
  // 自動作成と人数の計算はこのシートを使う（行が1つも無いときだけ、前の「必要人数」シートを使う）
  Frames: [
    ['name',      '枠名'],
    ['day_type',  '曜日区分'],
    ['start_min', '開始'],
    ['end_min',   '終了'],
    ['hall',      'ホール'],
    ['kitchen',   'キッチン']
  ],

  // シフト枠をホール・キッチンで分けたもの（2026-12-04 オーナー要望）。1行＝1つの枠と、そこに入れる人数
  FramesHall: [
    ['name',      '枠名'],
    ['day_type',  '曜日区分'],
    ['start_min', '開始'],
    ['end_min',   '終了'],
    ['count',     '人数']
  ],
  FramesKitchen: [
    ['name',      '枠名'],
    ['day_type',  '曜日区分'],
    ['start_min', '開始'],
    ['end_min',   '終了'],
    ['count',     '人数']
  ],

  Rules: [
    ['rule_key', 'ルールID'],
    ['enabled',  '使う'],
    ['level',    '強さ'],
    ['label',    '内容']
  ],

  Shifts: [
    ['period_id',  '期間ID'],
    ['date',       '日付'],
    ['staff_id',   'スタッフID'],
    ['side',       'ホール・キッチン'],
    ['start_min',  '開始'],
    ['end_min',    '終了'],
    ['source',     '作り方'],
    ['updated_at', '更新日時'],
    ['frame',      '枠']          // 枠から入った人・空き枠は枠名。空き枠はスタッフIDが空（2026-12-04）
  ],

  DayNotes: [
    ['date', '日付'],
    ['text', '備考']
  ],

  // 祝日。ここに入っている日は「祝日」の必要人数の表を使う。店独自の日（年末など）も足してよい
  Holidays: [
    ['date', '日付'],
    ['name', '名前']
  ],

  // 繁忙期。期間中は、いつもの必要人数にこの人数を足す。時間帯が空なら一日中
  BusyPeriods: [
    ['name',       '名前'],
    ['start_date', '開始日'],
    ['end_date',   '終了日'],
    ['hall',       'ホール（増やす人数）'],
    ['kitchen',    'キッチン（増やす人数）'],
    ['hours',      '時間帯']
  ],

  Log: [
    ['at',       '日時'],
    ['type',     '種類'],
    ['staff_id', 'スタッフID'],
    ['detail',   '中身']
  ]
};

/** そのシートの見出し（日本語）の配列。書き込むときに使う。 */
function headerOf(key) {
  return COLUMNS[key].map(function (c) { return c[1]; });
}

/** そのシートのコード上のキーの配列。並び順は見出しと同じ。 */
function keysOf(key) {
  return COLUMNS[key].map(function (c) { return c[0]; });
}

/** 見出し（日本語）→ コードのキー の対応。読むときに使う。 */
function headerToKey(key) {
  var m = {};
  var alias = (typeof HEADER_ALIASES !== 'undefined' && HEADER_ALIASES[key]) || {};
  Object.keys(alias).forEach(function (h) { m[h] = alias[h]; });
  COLUMNS[key].forEach(function (c) { m[c[1]] = c[0]; });
  return m;
}

/**
 * 「文字列として入れたいのに、スプレッドシートが日付や数値に変えてしまう」列。
 * 例：period_id の '2026-11-02' は、放っておくと日付になり 46327 のような数値で返ってくる。
 * 書き込む前にこれらの列を「書式なしテキスト」にして防ぐ。
 */
/** 区分。高校生は労働基準法で22時以降に働けないので、ロジックで止める。 */
var STAFF_TYPES = ['社員', '主婦', '大学生', '高校生'];

/** 22時を超えて入れられない区分（分で持つ） */
var TYPE_END_LIMIT = { '高校生': 22 * 60 };

/** 担当業務。研修中はどちらにも入るが、1人にしない。 */
var DUTIES = [
  ['hall',    'ホール'],
  ['kitchen', 'キッチン'],
  ['both',    '両方'],
  ['trainee', '研修中']
];

/**
 * スタッフレベル。1 半人前／2 一人前／3 ベテラン。
 * 半人前（と研修中）は、同じ側に一人前以上がいる時間にしか入れない。ベテランは半人前・研修中と同じ時間に寄せる。
 * 1日の勤務時間の既定値もレベルで決まる（設定シートの day_min_h_1 など）。
 */
var STAFF_LEVELS = { 1: '1 半人前', 2: '2 一人前', 3: '3 ベテラン' };

/**
 * スタッフの色（カラーパレット）。[色相, シートに見える名前]。
 * シートでは名前をプルダウンで選び、セルの背景にその色が付く（2026-11-25 オーナー要望）。
 * コードの中は今までどおり色相（0〜360）で持つので、画面とシフト表はそのまま動く。
 */
var COLOR_PALETTE = [
  [0, '赤'], [15, '朱色'], [30, 'オレンジ'], [50, '黄'], [85, '黄緑'], [125, '緑'],
  [165, '青緑'], [190, '水色'], [215, '青'], [240, '藍'], [275, '紫'], [325, 'ピンク']
];

/** 色相をいちばん近いパレットの色相にする（前の数字のままの欄や、サンプルの色相に使う）。 */
function nearestHue_(v) {
  var h = ((Number(v) % 360) + 360) % 360;
  var best = COLOR_PALETTE[0][0], bestD = 999;
  COLOR_PALETTE.forEach(function (c) {
    var d = Math.abs(c[0] - h); d = Math.min(d, 360 - d);
    if (d < bestD) { bestD = d; best = c[0]; }
  });
  return best;
}

/** パレットの中で、いちばん使われていない色相（同じ数なら並びの早い方）。 */
function leastUsedHue_(hues) {
  var count = {};
  hues.forEach(function (h) {
    if (h === '' || h === null || h === undefined || !isFinite(Number(h))) return;
    var k = nearestHue_(h); count[k] = (count[k] || 0) + 1;
  });
  var best = COLOR_PALETTE[0][0], bestN = Infinity;
  COLOR_PALETTE.forEach(function (c) {
    var n = count[c[0]] || 0;
    if (n < bestN) { bestN = n; best = c[0]; }
  });
  return best;
}

var TEXT_COLUMNS = {
  period_id: true, parent_id: true,
  date: true, start_date: true, end_date: true, deadline_at: true,
  staff_id: true, pos_key: true, rule_key: true,
  invite_code: true, line_user_id: true, ng_staff_ids: true, duty: true, type: true, hours: true,
  start_min: true, end_min: true, dow: true
};

/* ===================================================================
 * 値の変換
 *
 * シートには日本語を入れ、コードの中は短い英語のままにする。
 * 見出し（COLUMNS）と同じ考え方を、セルの値にも広げたもの。
 * =================================================================== */

/** シフト枠の曜日区分。祝日は土日より優先する */
var FRAME_DAY_TYPES = { weekday: '平日', sat: '土曜', sun: '日曜', holiday: '祝日' };

/** 選択肢の値：コード → シートの日本語。シート名ごとに分けている列もある。 */
var VALUE_MAPS = {
  dow: { 0: '月', 1: '火', 2: '水', 3: '木', 4: '金', 5: '土', 6: '日' },
  rule_key: { leader: '責任者', peak3: 'ピーク帯', close: '締め', ng: '組み合わせNG', rookie: '研修中', open: 'オープン' },
  role:     { staff: 'スタッフ', manager: '店長' },
  duty:     { hall: 'ホール', kitchen: 'キッチン', both: '両方', trainee: '研修中' },
  staff_level: STAFF_LEVELS,
  color_hue: (function () { var m = {}; COLOR_PALETTE.forEach(function (c) { m[c[0]] = c[1]; }); return m; })(),
  side:   { hall: 'ホール', kitchen: 'キッチン' },
  kind:     { month: '月の暫定', week: '週の確認' },
  status:   { draft: '準備中', open: '受付中', closed: '締切後', published: '確定済み' },
  method:   { usual: 'いつも通り', custom: '変更あり', proxy: '店長が入力' },
  day_type: { weekday: '平日', weekend: '土日', holiday: '祝日' },
  level:    { error: '必須', warn: '注意' },
  source:   { auto: '自動作成', manual: '手直し', added: '手で追加', seat: '手で置いた枠' },
  type:     { setup: '初期設定', error: 'エラー', publish: '確定',
              shiftsheet_overflow: '行あふれ' }
};

/** `type` はスタッフの区分（社員など）とログの種類で別物。ログだけ変換する。 */
var VALUE_MAPS_BY_SHEET = {
  Log: { type: VALUE_MAPS.type },
  // シフト枠は土曜と日曜を分ける（必要人数シートは「土日」でまとめていた）
  Frames: { day_type: FRAME_DAY_TYPES },
  FramesHall: { day_type: FRAME_DAY_TYPES },
  FramesKitchen: { day_type: FRAME_DAY_TYPES }
};

/**
 * 前の見出しの名前（移行する前のシートも読めるように）。
 * 「1日の最長（時間）」は、平日・土日・祝日に分けたときに「1日の最長（平日）」へ名前を変えた（2026-12-04）
 */
var HEADER_ALIASES = { Staff: { '1日の最長（時間）': 'day_max_h', '週の上限（時間）': 'weekly_cap_min' } };

/** 数の単位を変える列。分で持っているものを、シートでは時間で見せる。 */
var UNIT_COLUMNS = {
  weekly_cap_min: { toSheet: function (v) { return Number(v) / 60; },
                    fromSheet: function (v) { return Math.round(Number(v) * 60); } },
  // 分で持っているものを「10:00」の形で見せる。24:00 以降は 25:00 のように続けて書く
  start_min: { toSheet: minToHHMM_, fromSheet: hhmmToMin_ },
  end_min:   { toSheet: minToHHMM_, fromSheet: hhmmToMin_ }
};

function minToHHMM_(v) {
  var m = Number(v);
  if (!isFinite(m)) return v;
  return ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + (m % 60)).slice(-2);
}

function hhmmToMin_(v) {
  // シートに「9:00」と手で打つと時刻になり、1日を1とした小数（0.375）で返ってくる
  if (typeof v === 'number' && v > 0 && v < 2) return Math.round(v * 1440);
  if (v instanceof Date) return v.getHours() * 60 + v.getMinutes();
  if (typeof v === 'number') return v;            // すでに分ならそのまま
  var t = String(v).trim();
  var m = t.match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number(t);
}

/** チェックボックスにする列（TRUE/FALSE の英字を見せない）。 */
var BOOL_COLUMNS = { active: true, leader: true, closer: true, opener: true, enabled: true };

/** その列に使う変換表を返す。無ければ null。 */
function valueMapOf(sheetKey, col) {
  var bySheet = VALUE_MAPS_BY_SHEET[sheetKey];
  if (bySheet && bySheet[col]) return bySheet[col];
  if (col === 'type') return null;              // スタッフの区分はそのまま日本語
  return VALUE_MAPS[col] || null;
}

/** コードの値 → シートに入れる値。 */
function toSheetValue(sheetKey, col, v) {
  if (UNIT_COLUMNS[col] && v !== '' && v !== null && v !== undefined) {
    return UNIT_COLUMNS[col].toSheet(v);
  }
  // 色：パレットに無い色相（137 など）は、いちばん近いパレットの色にして名前で入れる
  if (col === 'color_hue' && v !== '' && v !== null && v !== undefined && isFinite(Number(v))) {
    v = nearestHue_(v);
  }
  var map = valueMapOf(sheetKey, col);
  if (map && map[v] !== undefined) return map[v];
  return v;
}

/** シートの値 → コードで使う値。 */
function fromSheetValue(sheetKey, col, v) {
  if (col === 'dow') {
    var i = ['月', '火', '水', '木', '金', '土', '日'].indexOf(String(v).trim());
    return i >= 0 ? i : Number(v);
  }
  if (UNIT_COLUMNS[col] && v !== '' && v !== null && v !== undefined) {
    return UNIT_COLUMNS[col].fromSheet(v);
  }
  var map = valueMapOf(sheetKey, col);
  if (!map) return v;
  var t = String(v).trim();
  for (var k in map) if (map[k] === t) return k;
  return v;                                      // 既にコードの値ならそのまま
}

/* ===================================================================
 * プルダウン
 *
 * 店長が手で触る列は、決まった言葉しか入れられないようにする。
 * 「高校」と書いて22時の制限が効かない、「マネージャー」と書いて店長画面が
 * 開けない、のような書き間違いを入力の時点で止めるため。
 * =================================================================== */

/** シートごと・列ごとの選択肢（シートに見える日本語）。 */
function dropdownsOf(sheetKey) {
  var jp = function (col) {
    var m = VALUE_MAPS[col];
    return Object.keys(m).map(function (k) { return m[k]; });
  };
  return {
    Staff: {
      type: STAFF_TYPES,                 // 社員 / 主婦 / 大学生 / 高校生
      role: jp('role'),                  // スタッフ / 店長
      duty: jp('duty'),                  // ホール / キッチン / 両方 / 研修中
      staff_level: jp('staff_level'),    // 1 半人前 / 2 一人前 / 3 ベテラン
      color_hue: jp('color_hue')         // 赤 / 朱色 / … / ピンク（セルの背景にその色が付く）
    },
    Periods: {
      kind: jp('kind'),                  // 月の暫定 / 週の確認
      status: jp('status')               // 準備中 / 受付中 / 締切後 / 確定済み
    },
    Demand: {
      day_type: jp('day_type')           // 平日 / 土日 / 祝日
    },
    Frames: {
      day_type: ['平日', '土曜', '日曜', '祝日']
    },
    FramesHall: {
      day_type: ['平日', '土曜', '日曜', '祝日']
    },
    FramesKitchen: {
      day_type: ['平日', '土曜', '日曜', '祝日']
    },
    Rules: {
      level: jp('level')                 // 必須 / 注意
    }
  }[sheetKey] || null;
}
