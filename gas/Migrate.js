/**
 * アプリの更新に合わせて、今あるスプレッドシートを新しい形に直す。
 * メニュー「シフトアプリ」→「アプリの更新に合わせてシートを直す」から実行する。
 * 何回実行しても同じ結果になる（済んでいるところは飛ばす）。行は消さない。
 *
 * 2026-11-15 の更新：
 *  - スタッフの「担当業務」を「ホールのスキル」「キッチンのスキル」（0〜3段階）に分ける
 *  - 必要人数に「祝日」の行を足す（はじめは土日と同じ人数）
 *  - 「祝日」シート（2026〜2027年の祝日入り）と「繁忙期」シートを作る
 *  - ルールの説明文をスキル段階に合わせる
 */

/** ルール「オープン」の説明文（2026-12-04）。 */
var RULE_LABEL_OPEN = '開店時はオープン作業ができる人を1人以上（ファーストはオープン作業ができる人だけ）';

/** ルールの説明文（2026-11-15 前半：スキル段階のとき）。 */
var RULE_LABELS_V2 = {
  peak3: 'ピーク帯はホール・キッチンそれぞれレベル2以上の人を1人以上',
  rookie: 'レベル1の人は、同じ側にレベル2以上がいる時間にだけ入れる'
};

/** ルールの説明文（いま：担当業務＋スタッフレベル）。 */
var RULE_LABELS_V3 = {
  peak3: 'ピーク帯はホール・キッチンそれぞれ一人前以上の人を1人以上',
  rookie: '研修中・半人前の人は、同じ側に一人前以上がいる時間にだけ入れる'
};

/** 以前の説明文。これと同じなら新しい説明文に置き換える。 */
var RULE_LABELS_V1 = {
  peak3: 'ピーク帯はホール・キッチンそれぞれ研修中でない人を1人以上',
  rookie: '研修中の人を1人きりにしない'
};

/** 日本の祝日（2026〜2027年）。春分・秋分は国立天文台の暦要項による。 */
var HOLIDAYS_JP = [
  ['2026-01-01', '元日'], ['2026-01-12', '成人の日'], ['2026-02-11', '建国記念の日'],
  ['2026-02-23', '天皇誕生日'], ['2026-03-20', '春分の日'], ['2026-04-29', '昭和の日'],
  ['2026-05-03', '憲法記念日'], ['2026-05-04', 'みどりの日'], ['2026-05-05', 'こどもの日'],
  ['2026-05-06', '振替休日'], ['2026-07-20', '海の日'], ['2026-08-11', '山の日'],
  ['2026-09-21', '敬老の日'], ['2026-09-22', '国民の休日'], ['2026-09-23', '秋分の日'],
  ['2026-10-12', 'スポーツの日'], ['2026-11-03', '文化の日'], ['2026-11-23', '勤労感謝の日'],
  ['2027-01-01', '元日'], ['2027-01-11', '成人の日'], ['2027-02-11', '建国記念の日'],
  ['2027-02-23', '天皇誕生日'], ['2027-03-21', '春分の日'], ['2027-03-22', '振替休日'],
  ['2027-04-29', '昭和の日'], ['2027-05-03', '憲法記念日'], ['2027-05-04', 'みどりの日'],
  ['2027-05-05', 'こどもの日'], ['2027-07-19', '海の日'], ['2027-08-11', '山の日'],
  ['2027-09-20', '敬老の日'], ['2027-09-23', '秋分の日'], ['2027-10-11', 'スポーツの日'],
  ['2027-11-03', '文化の日'], ['2027-11-23', '勤労感謝の日']
];

/** その列を、シートの最終行まで「書式なしテキスト」にする（'11-14' が日付に化けないように）。 */
function textWholeColumn_(key, col) {
  var sh = sheetOf(key);
  var i = keysOf(key).indexOf(col);
  if (i >= 0) sh.getRange(1, i + 1, sh.getMaxRows(), 1).setNumberFormat('@');
}

/** 本体。やったことの一覧を返す。 */
function migrateV2() {
  var done = [];
  var ss = book();

  // 1. スタッフ：担当業務（ホール/キッチン/両方/研修中）＋スタッフレベル（1〜3）＋1日の勤務時間
  //    シートは書き直さず、列の見出しと中身をその場で直す・列を差し込むだけ。ほかの列には触らない
  var staffSh = ss.getSheetByName(tabOf('Staff'));
  if (staffSh) done = done.concat(migrateStaffColumns_(staffSh));

  // 2. 必要人数：祝日の行（はじめは土日と同じ）
  var demand = readTable('Demand');
  if (!demand.some(function (r) { return r.day_type === 'holiday'; })) {
    // 下に行を足すだけ（シートは書き直さない）。「08:00」が時刻に変わらないよう書式なしテキストで入れる
    appendRowsByHeader_('Demand', demand.filter(function (r) { return r.day_type === 'weekend'; })
      .map(function (r) { return { day_type: 'holiday', start_min: r.start_min, hall: r.hall, kitchen: r.kitchen }; }));
    done.push('必要人数：祝日の行を足しました（土日と同じ人数。あとで直してください）');
  }

  // 3. 祝日シート
  if (!ss.getSheetByName(tabOf('Holidays'))) {
    writeTable('Holidays', HOLIDAYS_JP);
    done.push('祝日シートを作りました（2026〜2027年の祝日入り）');
  }

  // 4. 繁忙期シート
  if (!ss.getSheetByName(tabOf('BusyPeriods'))) {
    writeTable('BusyPeriods', []);
    textWholeColumn_('BusyPeriods', 'hours');
    done.push('繁忙期シートを作りました（空。期間と増やす人数を書いてください）');
  }

  // 4b. シフト枠シート（2026-11-29）→ ホール・キッチンの2枚に分ける（2026-12-04 オーナー要望）。
  //     前の「シフト枠」があればその中身を分け、無ければ今の必要人数から朝・昼・夕方・夜の枠を作る
  if (!ss.getSheetByName(tabOf('FramesHall')) && !ss.getSheetByName(tabOf('FramesKitchen'))) {
    var oldSh = ss.getSheetByName(tabOf('Frames'));
    var src = oldSh
      ? readTable('Frames').map(function (r) { return [r.name, r.day_type, r.start_min, r.end_min, r.hall, r.kitchen]; })
      : defaultFrameRows_(readTable('Demand'), readSettings());
    var cnt = splitFrameRows_(src);
    if (oldSh) {
      // 前のシートは消さずに名前だけ変える（中身を見比べられるように。アプリはもう使わない）
      oldSh.setName(tabOf('Frames') + '（旧・使っていません）');
      done.push('シフト枠：「シフト枠（ホール）」「シフト枠（キッチン）」の2枚に分けました（ホール' + cnt.hall + '枠・キッチン' + cnt.kitchen + '枠）。前のシートは「シフト枠（旧・使っていません）」として残しています');
    } else {
      done.push('シフト枠：「シフト枠（ホール）」「シフト枠（キッチン）」を作りました（朝・昼・夕方・夜。人数は今の必要人数から入れたので、時間と人数を直してください）');
    }
  }

  // 4c. ルール：オープン（開店時はオープン作業ができる人を1人以上）。2026-12-04
  if (!readTable('Rules').some(function (r) { return r.rule_key === 'open'; })) {
    appendRowsByHeader_('Rules', [{ rule_key: 'open', enabled: true, level: 'error', label: RULE_LABEL_OPEN }]);
    done.push('ルール：「' + RULE_LABEL_OPEN + '」を足しました（スタッフシートの「オープン作業」にチェックを付けた人がいるときだけ見ます）');
  }

  // 5. ルールの説明文
  var rulesSh = ss.getSheetByName(tabOf('Rules'));
  if (rulesSh) {
    var cols = keysOf('Rules');
    var changed = 0;
    readTable('Rules').forEach(function (r) {
      // 古い説明文のままの行だけ直す（店長が自分で書き換えた説明は触らない）
      var want = RULE_LABELS_V3[r.rule_key];
      if (want && r.label !== want && (RULE_LABELS_V1[r.rule_key] === r.label || RULE_LABELS_V2[r.rule_key] === r.label)) {
        rulesSh.getRange(r._row, cols.indexOf('label') + 1).setValue(want);
        changed++;
      }
    });
    if (changed) { invalidateTable('Rules'); done.push('ルールの説明文を新しくしました（' + changed + '件）'); }
  }

  // 6. 月はあるのに週が足りない（はじめのサンプルは1週だけだった）。対象週のプルダウンで全部の週を選べるようにする
  var periods = readTable('Periods');
  var stt = readSettings();
  var addWeeks = [];
  periods.filter(function (r) { return r.kind === 'month'; }).forEach(function (r) {
    addWeeks = addWeeks.concat(missingWeekRows_(String(r.period_id), periods.concat(addWeeks.map(function (w) {
      return { period_id: w[0] };
    })), stt));
  });
  if (addWeeks.length) {
    appendRowsByHeader_('Periods', addWeeks.map(function (w) {
      var o = {}; keysOf('Periods').forEach(function (k, i) { o[k] = w[i]; }); return o;
    }));
    done.push('期間：足りない週を作りました（' + addWeeks.map(function (w) { return w[0]; }).join('、') + '）');
  }

  // 7. 設定：レベルごとの1日の勤務時間（はじめは今までと同じ3〜8時間）
  var have = {};
  readTable('Settings').forEach(function (r) { have[r.key] = true; });
  var addSet = [];
  [[1, '半人前'], [2, '一人前'], [3, 'ベテラン']].forEach(function (x) {
    if (!have['day_min_h_' + x[0]]) addSet.push({ key: 'day_min_h_' + x[0], value: 3, note: x[1] + 'の1日の勤務時間の最短（時間）' });
    if (!have['day_max_h_' + x[0]]) addSet.push({ key: 'day_max_h_' + x[0], value: 8, note: x[1] + 'の1日の勤務時間の最長（時間）。最短と同じにすると固定' });
  });
  if (addSet.length) {
    appendRowsByHeader_('Settings', addSet);
    done.push('設定：レベルごとの1日の勤務時間を足しました（はじめはどれも3〜8時間）');
  }

  // 8. 30分単位（2026-11-16 オーナー要望）：刻みを30分にし、必要人数に30分の行を足す
  done = done.concat(migrateTo30_());

  // 直したときだけログに残す
  if (done.length) {
    appendRowTo('Log', { at: new Date(), type: 'setup', staff_id: '', detail: 'シートを更新：' + done.join(' / ') });
  }
  return done;
}

/** メニューから呼ぶ。 */
function menuMigrate() {
  var ui = SpreadsheetApp.getUi();
  var done = migrateV2();
  ui.alert('シートを直しました',
    done.length ? done.map(function (x) { return '・' + x; }).join('\n')
                : 'もう新しい形になっています。直すところはありませんでした。',
    ui.ButtonSet.OK);
}

/** スキルの欄（'2 一人でできる' や 2 や '入らない'）を数にする。 */
function skillNum_(v) {
  var m = String(v === undefined ? '' : v).match(/\d/);
  return m ? Number(m[0]) : 0;
}

/**
 * スタッフシートの列を「担当業務・スタッフレベル・1日の勤務時間」にそろえる。
 * 列の差し込みと、その列の中身の書き換えだけを行う。
 */
function migrateStaffColumns_(sh) {
  var done = [];
  var head = function () {
    return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  };
  var h = head();
  var last = sh.getLastRow();
  var n = Math.max(last - 1, 0);
  var idCol = h.indexOf('スタッフID') + 1;
  var ids = (n && idCol) ? sh.getRange(2, idCol, n, 1).getValues() : [];
  var blank = function (i) { return !ids[i] || String(ids[i][0]).trim() === ''; };

  // A. ホールのスキル・キッチンのスキル（0〜3）→ 担当業務・スタッフレベル（同じ2列を書き換える）
  var ch = h.indexOf('ホールのスキル') + 1, ck = h.indexOf('キッチンのスキル') + 1;
  if (ch && ck && h.indexOf('担当業務') < 0) {
    var hv = n ? sh.getRange(2, ch, n, 1).getValues() : [];
    var kv = n ? sh.getRange(2, ck, n, 1).getValues() : [];
    var duty = [], level = [];
    for (var i = 0; i < n; i++) {
      if (blank(i)) { duty.push(['']); level.push(['']); continue; }
      var a = skillNum_(hv[i][0]), b = skillNum_(kv[i][0]);
      var d = (a >= 1 && b >= 1) ? ((a === 1 && b === 1) ? 'trainee' : 'both')
            : a >= 1 ? 'hall' : b >= 1 ? 'kitchen' : 'both';
      var lv = d === 'trainee' ? 1 : Math.min(3, Math.max(1, Math.max(a, b)));
      duty.push([toSheetValue('Staff', 'duty', d)]);
      level.push([toSheetValue('Staff', 'staff_level', lv)]);
    }
    sh.getRange(1, ch, sh.getMaxRows(), 1).clearDataValidations();
    sh.getRange(1, ck, sh.getMaxRows(), 1).clearDataValidations();
    sh.getRange(1, ch).setValue('担当業務');
    sh.getRange(1, ck).setValue('スタッフレベル');
    if (n) { sh.getRange(2, ch, n, 1).setValues(duty); sh.getRange(2, ck, n, 1).setValues(level); }
    done.push('スタッフ：スキルの2列を「担当業務」「スタッフレベル」に直しました');
    h = head();
  }

  // B. 担当業務だけある（スタッフレベルが無い）→ 右に「スタッフレベル」を差し込む
  var cd = h.indexOf('担当業務') + 1;
  if (cd && h.indexOf('スタッフレベル') < 0) {
    var dv = n ? sh.getRange(2, cd, n, 1).getValues() : [];
    sh.insertColumnAfter(cd);
    sh.getRange(1, cd + 1, sh.getMaxRows(), 1).clearDataValidations();
    sh.getRange(1, cd + 1).setValue('スタッフレベル');
    if (n) sh.getRange(2, cd + 1, n, 1).setValues(dv.map(function (x, i) {
      if (blank(i)) return [''];
      return [toSheetValue('Staff', 'staff_level', String(x[0]).trim() === '研修中' ? 1 : 2)];
    }));
    done.push('スタッフ：「スタッフレベル」の列を足しました（研修中は半人前、ほかは一人前）');
    h = head();
  }

  // C. 「1日の勤務時間」が無ければ、スタッフレベルの右に差し込む（空＝レベルの既定）
  var cl = h.indexOf('スタッフレベル') + 1;
  // すでに「1日の最短（時間）」に分けてあるシートには足さない（以前は毎回、空の列が足されていた）
  if (cl && h.indexOf('1日の勤務時間') < 0 && h.indexOf('1日の最短（時間）') < 0) {
    sh.insertColumnAfter(cl);
    var col = sh.getRange(1, cl + 1, sh.getMaxRows(), 1);
    col.clearDataValidations();
    col.setNumberFormat('@');          // 「4-6」が日付に化けないように
    sh.getRange(1, cl + 1).setValue('1日の勤務時間');
    h = head();
  }

  // D. 「1日の勤務時間」（1列）→「1日の最短（時間）」「1日の最長（時間）」（2列）。2026-11-25 オーナー要望
  //    今の列の見出しを「最短」に変え、右に「最長」を差し込む。「7」は最長7時間、「4-6」は最短4・最長6
  var co = h.indexOf('1日の勤務時間') + 1;
  if (co && h.indexOf('1日の最短（時間）') < 0) {
    var ov = n ? sh.getRange(2, co, n, 1).getValues() : [];
    var mins = [], maxs = [];
    for (var j = 0; j < n; j++) {
      var raw = ov[j][0];
      var p = oldDayHours_({ '1日の勤務時間': raw });
      if (p) { mins.push([p.min === null ? '' : String(p.min)]); maxs.push([String(p.max)]); }
      else { mins.push([raw === null ? '' : raw]); maxs.push(['']); }   // 読めない値は最短の欄にそのまま残す
    }
    sh.insertColumnAfter(co);
    var mx = sh.getRange(1, co + 1, sh.getMaxRows(), 1);
    mx.clearDataValidations();
    mx.setNumberFormat('@');
    sh.getRange(1, co).setValue('1日の最短（時間）');
    sh.getRange(1, co + 1).setValue('1日の最長（時間）');
    if (n) { sh.getRange(2, co, n, 1).setValues(mins); sh.getRange(2, co + 1, n, 1).setValues(maxs); }
    done.push('スタッフ：「1日の勤務時間」を「1日の最短（時間）」「1日の最長（時間）」の2列に分けました（「7」は最長7時間、「4-6」は最短4・最長6。空ならレベルの既定）');
    h = head();
  }

  // E. 色：数字（色相）のままの欄を、カラーパレットの色の名前にする（いちばん近い色）
  var cc = h.indexOf('色') + 1;
  if (cc && n) {
    var cv = sh.getRange(2, cc, n, 1).getValues();
    var changedColor = 0;
    var named = cv.map(function (x, k) {
      var v = x[0];
      if (blank(k) || v === '' || v === null || !isFinite(Number(v))) return [v];
      changedColor++;
      return [toSheetValue('Staff', 'color_hue', Number(v))];
    });
    if (changedColor) {
      sh.getRange(2, cc, n, 1).setValues(named);
      done.push('スタッフ：「色」を数字から色の名前にしました（' + changedColor + '人。プルダウンで選べて、セルにその色が付きます）');
    }
  }

  // C2. 上の不具合で足されてしまった、中身が空の「1日の勤務時間」の列を片付ける（最短・最長の列があるときだけ）
  var cStray = h.indexOf('1日の勤務時間') + 1;
  if (cStray && h.indexOf('1日の最短（時間）') >= 0) {
    var sv = n ? sh.getRange(2, cStray, n, 1).getValues() : [];
    if (sv.every(function (x) { return x[0] === '' || x[0] === null; })) {
      sh.deleteColumn(cStray);
      done.push('スタッフ：中身が空の「1日の勤務時間」の列を消しました（「1日の最短」「1日の最長」の列を使います）');
      h = head();
    }
  }

  // F. 「オープン作業」（チェック）。締め作業の右に差し込む（2026-12-04 オーナー要望）
  var cClose = h.indexOf('締め作業') + 1;
  if (cClose && h.indexOf('オープン作業') < 0) {
    sh.insertColumnAfter(cClose);
    var oc = sh.getRange(1, cClose + 1, sh.getMaxRows(), 1);
    oc.clearDataValidations();
    sh.getRange(1, cClose + 1).setValue('オープン作業');
    if (n) {
      sh.getRange(2, cClose + 1, n, 1).insertCheckboxes();
      // 空の行（スタッフIDが無い行）はチェックボックスを外しておく
      for (var q = 0; q < n; q++) if (blank(q)) sh.getRange(q + 2, cClose + 1).removeCheckboxes();
    }
    done.push('スタッフ：「オープン作業」の列を足しました（締め作業の右。オープンができる人にチェックを付けてください。だれにも付いていないうちは、今までどおり誰でも開店から入れます）');
    h = head();
  }

  // G. 「1日の最長（時間）」→「1日の最長（平日）」＋「（土日）」「（祝日）」の3列（2026-12-04 オーナー要望）。
  //    はじめは3列とも今の値（空なら空＝レベルの既定）
  var cMax = h.indexOf('1日の最長（時間）') + 1;
  if (cMax && h.indexOf('1日の最長（平日）') < 0) {
    var mv = n ? sh.getRange(2, cMax, n, 1).getValues() : [];
    sh.insertColumnsAfter(cMax, 2);
    var two = sh.getRange(1, cMax + 1, sh.getMaxRows(), 2);
    two.clearDataValidations();
    two.setNumberFormat('@');
    sh.getRange(1, cMax, 1, 3).setValues([['1日の最長（平日）', '1日の最長（土日）', '1日の最長（祝日）']]);
    if (n) sh.getRange(2, cMax + 1, n, 2).setValues(mv.map(function (x) { var v = x[0] === null ? '' : x[0]; return [v, v]; }));
    done.push('スタッフ：「1日の最長」を平日・土日・祝日の3列に分けました（はじめは3列とも今の値。空ならレベルの既定）');
    h = head();
  }

  // H. 週の上限（時間）→ 使わない。右に「週に入れる日数」を差し込む（2026-12-09 オーナー要望）。
  //    前の列は消さず、見出しを「週の上限（時間・使っていません）」に変える（中身を見比べられるように）
  var cCap = h.indexOf('週の上限（時間）') + 1;
  if (cCap && h.indexOf('週に入れる日数') < 0) {
    sh.insertColumnAfter(cCap);
    var dcol = sh.getRange(1, cCap + 1, sh.getMaxRows(), 1);
    dcol.clearDataValidations();
    sh.getRange(1, cCap).setValue('週の上限（時間・使っていません）');
    sh.getRange(1, cCap + 1).setValue('週に入れる日数');
    done.push('スタッフ：週の上限（時間）をやめて「週に入れる日数」の列を足しました（空なら日数の上限なし。前の列は「使っていません」として残しています）');
    h = head();
  }

  // プルダウンと色の背景は毎回かけ直す（何回やっても同じ）
  invalidateTable('Staff');
  applyDropdowns('Staff');
  return done;
}

/**
 * 刻みを30分にする。
 *  - 設定の grid_min を 30 に
 *  - 必要人数の「1時間ごとの行」に、同じ人数の「30分の行」を足す（9:00 が 3人なら 9:30 も 3人）
 *  - 足したあと、必要人数の行を「平日・土日・祝日」「時刻」の順に並べ替える（行の中身は変えない）
 * もう30分になっていれば何もしない。
 */
function migrateTo30_() {
  var done = [];
  var st = readSettings();
  var grid = Number(st.grid_min) || 60;
  var openMin = Number(st.open_min) || 480, closeMin = Number(st.close_min) || 1440;

  if (grid !== 30) {
    var setSh = sheetOf('Settings');
    var row = readTable('Settings').filter(function (r) { return r.key === 'grid_min'; })[0];
    var head = setSh.getRange(1, 1, 1, setSh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
    var cv = head.indexOf('値') + 1, cn = head.indexOf('説明') + 1;
    if (row && cv) {
      setSh.getRange(row._row, cv).setValue(30);
      if (cn) setSh.getRange(row._row, cn).setValue('時間の刻み（分）。30＝30分単位');
    } else {
      appendRowsByHeader_('Settings', [{ key: 'grid_min', value: 30, note: '時間の刻み（分）。30＝30分単位' }]);
    }
    invalidateTable('Settings');
    done.push('設定：時間の刻みを30分にしました');
  }

  // 必要人数：30分の行が無い時刻に足す
  var rows = readTable('Demand');
  var have = {};
  rows.forEach(function (r) { have[r.day_type + '/' + Number(r.start_min)] = true; });
  var add = [];
  rows.forEach(function (r) {
    var m = Number(r.start_min) + 30;
    if (Number(r.start_min) % 60 !== 0 || m >= closeMin || m < openMin) return;
    if (have[r.day_type + '/' + m]) return;
    add.push({ day_type: r.day_type, start_min: m, hall: r.hall, kitchen: r.kitchen });
    have[r.day_type + '/' + m] = true;
  });
  if (add.length) {
    appendRowsByHeader_('Demand', add);
    // 並べ替え（行ごと動くだけで、中身は変わらない）。見出しの名前で列を探す
    var sh = sheetOf('Demand');
    var hd = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
    var cType = hd.indexOf('平日・土日') + 1, cStart = hd.indexOf('開始') + 1;
    if (cType && cStart && sh.getLastRow() > 2) {
      sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn())
        .sort([{ column: cType, ascending: true }, { column: cStart, ascending: true }]);
    }
    invalidateTable('Demand');
    done.push('必要人数：30分の行を足しました（' + add.length + '行。はじめは前の時刻と同じ人数）');
  }
  return done;
}

/**
 * シフト枠シートのはじめの行。朝・昼・夕方・夜 × 平日・土曜・日曜・祝日。
 * 人数は、今の必要人数シートでその時間帯にいちばん多く要る人数にする。
 * 【仮置き】枠の時間は店に未確認（docs/06 #25）。店長に直してもらう前提。
 * @param {Array<Object>} demand readTable('Demand') の結果
 * @param {Object} st 設定（open_min / close_min / grid_min）
 */
function defaultFrameRows_(demand, st) {
  var open = Number(st.open_min) || 480, close = Number(st.close_min) || 1440;
  var grid = Number(st.grid_min) || 60;
  var spans = [['朝', 480, 660], ['昼', 660, 1020], ['夕方', 1020, 1200], ['夜', 1200, 1440]];
  var src = { weekday: 'weekday', sat: 'weekend', sun: 'weekend', holiday: 'holiday' };
  var rows = [];
  ['weekday', 'sat', 'sun', 'holiday'].forEach(function (ft) {
    var list = demand.filter(function (r) { return r.day_type === src[ft]; });
    if (!list.length && ft === 'holiday') list = demand.filter(function (r) { return r.day_type === 'weekend'; });
    list.sort(function (a, b) { return Number(a.start_min) - Number(b.start_min); });
    spans.forEach(function (sp) {
      var a = Math.max(sp[1], open), b = Math.min(sp[2], close);
      if (a >= b) return;
      var hall = 0, kitchen = 0;
      for (var m = a; m < b; m += grid) {
        var hit = null;
        list.forEach(function (r) { if (Number(r.start_min) <= m) hit = r; });
        if (hit) { hall = Math.max(hall, Number(hit.hall) || 0); kitchen = Math.max(kitchen, Number(hit.kitchen) || 0); }
      }
      rows.push([sp[0], ft, a, b, hall || 1, kitchen || 1]);
    });
  });
  return rows;
}

/**
 * シフト枠の行（[枠名, 曜日区分, 開始, 終了, ホール人数, キッチン人数]）を、
 * 「シフト枠（ホール）」「シフト枠（キッチン）」の2枚に分けて書く（新しいシートだけに使う）。
 * 人数が0の側には行を作らない。開始・終了の列は全体を書式なしテキストにする（「9:00」が時刻に化けないように）
 */
function splitFrameRows_(rows) {
  var hall = [], kitchen = [];
  rows.forEach(function (r) {
    if (Number(r[4]) > 0) hall.push([r[0], r[1], r[2], r[3], Number(r[4])]);
    if (Number(r[5]) > 0) kitchen.push([r[0], r[1], r[2], r[3], Number(r[5])]);
  });
  writeTable('FramesHall', hall);
  writeTable('FramesKitchen', kitchen);
  ['FramesHall', 'FramesKitchen'].forEach(function (k) {
    textWholeColumn_(k, 'start_min');
    textWholeColumn_(k, 'end_min');
  });
  return { hall: hall.length, kitchen: kitchen.length };
}
