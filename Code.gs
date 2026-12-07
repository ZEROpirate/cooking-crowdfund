/**
 * 胡闹厨房：料理众筹大作战 —— 表格脚本
 *
 * 表格需要一个叫「菜谱」的分页：
 *   A 列：菜名      B 列：最低启动资金
 *   （第 1 行是标题，从第 2 行开始写菜）
 *   E1：每人预算（D1 写「每人预算」作说明）。空着或填错时按 1500 円算
 *
 * 「投票」分页会自动创建，不用手动建：
 *   A 列：名字      B 列：分配（每道菜投了多少）      C 列：更新时间
 *   D 列：钥匙（投票那部手机自动生成的，只有带着同一把钥匙才能改这个名字的票）
 *   有人换了手机想改票：把他那一整行删掉，他就能重新投。
 *
 * 页面只会拿到「每道菜一共募集了多少」和「名字列表」，
 * 拿不到「谁投了哪道菜」，所以对大家是匿名的。
 */

var DEFAULT_BUDGET = 1500; // 表格 E1 没填时的每人预算
var STEP = 100;            // 每档金额
var DISH_SHEET = '菜谱';
var VOTE_SHEET = '投票';

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'save') {
      saveVote_(p.name, p.alloc, p.key);
    }
    var data = snapshot_();
    data.ok = true;
    return json_(data);
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** 读菜谱 + 汇总每道菜的募集金额 + 名字列表 */
function snapshot_() {
  var dishes = readDishes_();
  var raised = {};
  dishes.forEach(function (d) { raised[d.name] = 0; });

  var names = [];
  readVotes_().forEach(function (v) {
    names.push(v.name);
    Object.keys(v.alloc).forEach(function (dish) {
      if (raised.hasOwnProperty(dish)) raised[dish] += v.alloc[dish];
    });
  });

  return {
    budget: budget_(),
    step: STEP,
    dishes: dishes.map(function (d) {
      return { name: d.name, min: d.min, raised: raised[d.name] };
    }),
    names: names
  };
}

/** 保存一个人的投票：同名就覆盖，没有就新增 */
function saveVote_(rawName, rawAlloc, rawKey) {
  var name = String(rawName || '').trim();
  if (!name) throw new Error('名字不能为空');
  if (name.length > 30) throw new Error('名字太长了');
  var key = String(rawKey || '');
  if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('页面版本太旧了，请刷新页面再提交');

  var alloc;
  try { alloc = JSON.parse(rawAlloc || '{}'); } catch (e) { throw new Error('投票数据格式不对'); }
  if (!alloc || typeof alloc !== 'object' || Array.isArray(alloc)) throw new Error('投票数据格式不对');

  var dishNames = {};
  readDishes_().forEach(function (d) { dishNames[d.name] = true; });

  var clean = {};
  var total = 0;
  Object.keys(alloc).forEach(function (dish) {
    var amount = Number(alloc[dish]);
    if (!dishNames[dish]) throw new Error('找不到这道菜：' + dish + '（可能刚被删掉了，刷新一下）');
    if (!isFinite(amount) || amount < 0 || amount % STEP !== 0) throw new Error('金额必须是 ' + STEP + ' 円的倍数');
    if (amount > 0) { clean[dish] = amount; total += amount; }
  });
  var budget = budget_();
  if (total !== budget) throw new Error('必须正好投完 ' + budget + ' 円（现在是 ' + total + ' 円）');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = voteSheet_();
    var last = sheet.getLastRow();
    var row = -1;
    if (last >= 2) {
      var existing = sheet.getRange(2, 1, last - 1, 4).getValues();
      for (var i = 0; i < existing.length; i++) {
        if (String(existing[i][0]).trim() === name) {
          var saved = String(existing[i][3] || '');
          // 钥匙空着 = 加钥匙功能之前投的票，第一次改票时配上钥匙
          if (saved && saved !== key) {
            throw new Error('这个名字只能用当初投票的那部手机改。是你本人换了手机的话，请找主办人重置');
          }
          row = i + 2;
          break;
        }
      }
    }
    // 开头加 ' 让表格把钥匙当文字存（全是数字时会被当成数字）
    var values = [[safeText_(name), JSON.stringify(clean), new Date(), "'" + key]];
    if (row === -1) row = Math.max(last, 1) + 1;
    sheet.getRange(row, 1, 1, 4).setValues(values);
  } finally {
    lock.releaseLock();
  }
}

function dishSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(DISH_SHEET);
  if (!sheet) {
    // 没有叫「菜谱」的分页时，用第一个不是「投票」的分页
    sheet = ss.getSheets().filter(function (s) { return s.getName() !== VOTE_SHEET; })[0];
  }
  return sheet || null;
}

/** 每人预算：读「菜谱」分页的 E1，必须是 100 的倍数 */
function budget_() {
  var sheet = dishSheet_();
  if (!sheet) return DEFAULT_BUDGET;
  var n = toNumber_(sheet.getRange(1, 5, 1, 1).getValues()[0][0]);
  return n > 0 && n % STEP === 0 ? n : DEFAULT_BUDGET;
}

function readDishes_() {
  var sheet = dishSheet_();
  if (!sheet || sheet.getLastRow() < 2) return [];

  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  var seen = {};
  var out = [];
  rows.forEach(function (r) {
    var name = String(r[0]).trim();
    if (!name || seen[name]) return;
    seen[name] = true;
    out.push({ name: name, min: toNumber_(r[1]) });
  });
  return out;
}

function readVotes_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(VOTE_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues();
  var out = [];
  rows.forEach(function (r) {
    var name = String(r[0]).trim();
    if (!name) return;
    var alloc = {};
    try { alloc = JSON.parse(r[1] || '{}') || {}; } catch (e) { alloc = {}; }
    Object.keys(alloc).forEach(function (k) { alloc[k] = toNumber_(alloc[k]); });
    out.push({ name: name, alloc: alloc });
  });
  return out;
}

function voteSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(VOTE_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(VOTE_SHEET);
    sheet.getRange(1, 1, 1, 4).setValues([['名字', '分配', '更新时间', '钥匙']]);
    sheet.setFrozenRows(1);
  } else if (!sheet.getRange(1, 4, 1, 1).getValues()[0][0]) {
    sheet.getRange(1, 4, 1, 1).setValues([['钥匙']]);
  }
  return sheet;
}

/** 「1,000円」「¥2000」这种写法也能读成数字 */
function toNumber_(v) {
  if (typeof v === 'number') return v;
  var n = Number(String(v || '').replace(/[^\d.]/g, ''));
  return isFinite(n) ? n : 0;
}

/** 防止名字以 = + - @ 开头时被表格当成公式 */
function safeText_(s) {
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
