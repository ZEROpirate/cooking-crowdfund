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
 * 「图片」分页也会自动创建：
 *   A 列：菜名      B 列：图片链接      C 列：钥匙      D 列：上传时间
 *   图片存在你云端硬盘的「胡闹厨房图片」文件夹里，设成"有链接就能看"。
 *   想重置某道菜的图：删掉那一行。
 *   你也可以自己加一行，贴云端硬盘的分享链接（或任何图片网址）。
 *   钥匙空着 = 主办人放的图，页面上谁都换不了。
 *
 * 页面只会拿到「每道菜一共募集了多少」和「名字列表」，
 * 拿不到「谁投了哪道菜」，所以对大家是匿名的。
 */

var VOTING_CLOSED = true;  // 投票截止：改成 false 就重新开放
var DEFAULT_BUDGET = 1500; // 表格 E1 没填时的每人预算
var STEP = 100;            // 每档金额
var DISH_SHEET = '菜谱';
var VOTE_SHEET = '投票';
var IMAGE_SHEET = '图片';
var IMAGE_FOLDER = '胡闹厨房图片';
var MAX_IMAGE_CHARS = 4 * 1024 * 1024;  // 压缩后的图片上限（base64 后约 3MB 图片）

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

/**
 * 第一次用图片功能前，在编辑器里手动运行一次这个函数：
 * 会弹出授权（允许脚本用你的云端硬盘），顺便建好「胡闹厨房图片」文件夹
 */
function setup() {
  var folder = imageFolder_();
  imageSheet_();
  Logger.log('准备好了，图片会存在：' + folder.getUrl());
}

/** 上传图片走 POST（图片太大，放不进网址） */
function doPost(e) {
  try {
    var body;
    try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { throw new Error('上传数据格式不对'); }
    if (body.action === 'upload') {
      uploadImage_(body.dish, body.key, body.data);
    } else {
      throw new Error('不支持的操作');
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
  var backers = {};  // 每道菜有几个人投了（100 円也算），只给人数，不给名字
  dishes.forEach(function (d) { raised[d.name] = 0; backers[d.name] = 0; });

  var names = [];
  var voters = 0;   // 至少投了 1 道菜的人数（全部撤回的人不算）
  readVotes_().forEach(function (v) {
    names.push(v.name);
    var any = false;
    Object.keys(v.alloc).forEach(function (dish) {
      if (!raised.hasOwnProperty(dish) || !(v.alloc[dish] > 0)) return;  // 已删掉的菜不算
      raised[dish] += v.alloc[dish];
      backers[dish]++;
      any = true;
    });
    if (any) voters++;
  });

  var images = readImages_();
  return {
    budget: budget_(),
    step: STEP,
    dishes: dishes.map(function (d) {
      return { name: d.name, min: d.min, raised: raised[d.name], backers: backers[d.name], image: images[d.name] || '' };
    }),
    names: names,
    voters: voters
  };
}

/** 保存一个人的投票：同名就覆盖，没有就新增 */
function saveVote_(rawName, rawAlloc, rawKey) {
  if (VOTING_CLOSED) throw new Error('投票已截止，不能再改了');
  var name = String(rawName || '').trim();
  if (!name) throw new Error('名字不能为空');
  if (name.length > 30) throw new Error('名字太长了');
  var key = checkKey_(rawKey);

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
  // 不用一次投完：最多投到每人预算，投 0 = 全部撤回
  if (total > budget) throw new Error('最多只能投 ' + budget + ' 円（现在是 ' + total + ' 円）');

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
    sheet = ss.getSheets().filter(function (s) {
      return s.getName() !== VOTE_SHEET && s.getName() !== IMAGE_SHEET;
    })[0];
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

/* ================= 图片 ================= */

/** 上传一道菜的图片：没图就新增；有图的话，只有当初上传的那部手机能换 */
function uploadImage_(rawDish, rawKey, rawData) {
  var dish = String(rawDish || '').trim();
  var exists = readDishes_().some(function (d) { return d.name === dish; });
  if (!exists) throw new Error('找不到这道菜：' + dish + '（可能刚被删掉了，刷新一下）');
  var key = checkKey_(rawKey);

  var m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+\/=]+)$/.exec(String(rawData || ''));
  if (!m) throw new Error('图片格式不对，换一张试试');
  if (m[3].length > MAX_IMAGE_CHARS) throw new Error('图片太大了，换一张试试');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = imageSheet_();
    var last = sheet.getLastRow();
    var row = -1;
    var oldLink = '';
    if (last >= 2) {
      var rows = sheet.getRange(2, 1, last - 1, 3).getValues();
      for (var i = 0; i < rows.length; i++) {
        if (String(rows[i][0]).trim() !== dish) continue;
        var savedKey = String(rows[i][2] || '');
        if (!savedKey) throw new Error('这道菜的图是主办人放的，不能换');
        if (savedKey !== key) throw new Error('这道菜的图是别人传的，只有上传的那部手机能换。想重新传的话请找主办人重置');
        row = i + 2;
        oldLink = String(rows[i][1] || '');
        break;
      }
    }

    var ext = m[2] === 'jpeg' ? 'jpg' : m[2];
    var blob = Utilities.newBlob(Utilities.base64Decode(m[3]), m[1], dish + '_' + Date.now() + '.' + ext);
    var file = imageFolder_().createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    var link = 'https://drive.google.com/file/d/' + file.getId() + '/view';

    if (row === -1) row = Math.max(last, 1) + 1;
    sheet.getRange(row, 1, 1, 4).setValues([[safeText_(dish), link, "'" + key, new Date()]]);

    // 换图：旧图移到回收站
    var oldId = driveId_(oldLink);
    if (oldId) {
      try { DriveApp.getFileById(oldId).setTrashed(true); } catch (x) { /* 已经被删了也没关系 */ }
    }
  } finally {
    lock.releaseLock();
  }
}

/** {菜名: 能直接显示的图片网址} */
function readImages_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(IMAGE_SHEET);
  var out = {};
  if (!sheet || sheet.getLastRow() < 2) return out;
  sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function (r) {
    var dish = String(r[0]).trim();
    var url = displayUrl_(String(r[1] || '').trim());
    if (dish && url) out[dish] = url;
  });
  return out;
}

/** 云端硬盘的分享链接 → 缩略图网址；其他 http(s) 网址原样用 */
function displayUrl_(link) {
  var id = driveId_(link);
  if (id) return 'https://drive.google.com/thumbnail?id=' + id + '&sz=w1200';
  return /^https?:\/\//.test(link) ? link : '';
}

function driveId_(link) {
  if (!/drive\.google\.com|docs\.google\.com/.test(link || '')) return '';
  var m = /\/d\/([\w-]{10,})/.exec(link) || /[?&]id=([\w-]{10,})/.exec(link);
  return m ? m[1] : '';
}

function imageSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(IMAGE_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(IMAGE_SHEET);
    sheet.getRange(1, 1, 1, 4).setValues([['菜名', '图片链接', '钥匙', '上传时间']]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** 存图片的文件夹：第一次用时在你的云端硬盘里新建，之后记住它 */
function imageFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('imageFolderId');
  if (id) {
    try {
      var f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (x) { /* 文件夹被删了，重新建 */ }
  }
  var folder = DriveApp.createFolder(IMAGE_FOLDER);
  props.setProperty('imageFolderId', folder.getId());
  return folder;
}

/* ================= 工具 ================= */

/** 每部手机的钥匙：32 位小写十六进制 */
function checkKey_(rawKey) {
  var key = String(rawKey || '');
  if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('页面版本太旧了，请刷新页面再提交');
  return key;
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
