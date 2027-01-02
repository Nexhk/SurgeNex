/*
 * Surge Probe v1.0.0
 *
 * 单文件 Surge 6 模块脚本，承担四种角色（靠运行时全局区分）：
 *   1. http-request：拦截 http://surge-probe.invalid/ 提供本地网页面板和 JSON API
 *      GET  /                 本地网页面板（可「添加到主屏幕」）
 *      GET  /api/state        实时状态 + 缓存快照 + 配置
 *      POST /api/check        黑洞检测（按策略组 / 指定节点）
 *      POST /api/avoid        临时避让：{policy_name, avoided} 或 {clear:true}
 *      POST /api/select       切换 select 策略组：{group_name, policy}
 *      POST /api/config       保存 / 重置面板设置
 *   2. generic（$input.purpose === 'panel'）：Surge 信息面板 [Panel]
 *   3. cron：按小时触发，可选后台巡检（默认关闭）
 *   4. event（network-changed）：网络变化时可选后台巡检
 *
 * 依赖：Surge 6（$httpAPI 调用内置 HTTP API，不需要 http-api 密钥，不需要 MITM）。
 * 文档依据：manual.nssurge.com（2027-01-02 读取）。
 */

(function () {
  'use strict';

  var VERSION = '1.0.0';
  var SITE_HOST = 'surge-probe.invalid';
  var KEYS = { snapshot: 'surge_probe_snapshot_v1', config: 'surge_probe_config_v1' };
  var MAX_PROBES = 48;          // 单次检测最多探测次数（节点 × 目标），防止内存/电量压力
  var PROBE_CONCURRENCY = 5;    // 同时在途的 $httpClient 探测数
  var MAX_RESULTS_STORED = 120; // 快照里最多保留的结果条数

  var BUILTIN_TARGETS = [
    { name: 'ip.net.coffee', url: 'https://ip.net.coffee/', contains: '', expectStatus: [200], minBytes: 64 },
    { name: 'chatgpt.com', url: 'https://chatgpt.com/cdn-cgi/trace', contains: 'fl=', expectStatus: [200], minBytes: 8 },
    { name: 'google.com', url: 'https://www.google.com/generate_204', contains: '', expectStatus: [204, 200], minBytes: 0 }
  ];

  var DEFAULT_CONFIG = {
    targets: BUILTIN_TARGETS,
    timeout: 4,
    maxNodes: 12,
    groups: '',
    autoCheck: false,
    autoInterval: 30
  };

  var BUILTINS = {
    'DIRECT': 1, 'REJECT': 1, 'REJECT-TINYGIF': 1, 'REJECT-DROP': 1, 'REJECT-NO-DROP': 1,
    'PROXY': 1, 'GLOBAL': 1, 'PASS': 1
  };

  // ======================================================================
  // 基础工具
  // ======================================================================

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function clampNum(v, lo, hi, dflt) {
    var n = Number(v);
    if (!isFinite(n)) n = dflt;
    if (n < lo) n = lo;
    if (n > hi) n = hi;
    return n;
  }
  function errText(e) {
    if (!e) return '未知错误';
    if (typeof e === 'string') return e;
    return String(e.message || e);
  }
  function cloneTarget(t) {
    return {
      id: t.id,
      name: t.name,
      url: t.url,
      contains: t.contains || '',
      expectStatus: Array.isArray(t.expectStatus) ? t.expectStatus.slice() : [],
      minBytes: t.minBytes || 0
    };
  }
  function hostOf(url) {
    var m = /^[a-z][a-z0-9+.-]*:\/\/([^\/?#:]+)/i.exec(String(url || ''));
    return m ? m[1] : '';
  }
  function isBuiltinPolicy(name) {
    return !!BUILTINS[String(name || '').toUpperCase()];
  }
  function truncate(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s;
  }
  function fmtSpeed(n) {
    n = num(n);
    if (n < 1024) return Math.round(n) + ' B/s';
    var u = ['KB/s', 'MB/s', 'GB/s'], i = -1;
    do { n = n / 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
  }
  function fmtBytes(n) {
    n = num(n);
    if (n < 1024) return Math.round(n) + ' B';
    var u = ['KB', 'MB', 'GB'], i = -1;
    do { n = n / 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + u[i];
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function clockOf(ts) { var d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function clockSecOf(ts) { var d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }

  // ======================================================================
  // 持久化存储
  // ======================================================================

  function readStore(key) {
    try {
      if (typeof $persistentStore === 'undefined' || !$persistentStore || typeof $persistentStore.read !== 'function') return null;
      return $persistentStore.read(key);
    } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try {
      if (typeof $persistentStore === 'undefined' || !$persistentStore || typeof $persistentStore.write !== 'function') return false;
      return $persistentStore.write(value, key);
    } catch (e) { return false; }
  }
  function readJSONStore(key) {
    var raw = readStore(key);
    if (!raw) return null;
    try {
      var o = JSON.parse(raw);
      return o && typeof o === 'object' ? o : null;
    } catch (e) { return null; }
  }
  function readSnapshot() { return readJSONStore(KEYS.snapshot); }
  function saveSnapshot(snap) {
    try { writeStore(KEYS.snapshot, JSON.stringify(snap)); } catch (e) {}
  }

  // ======================================================================
  // 配置：内置默认 ← 模块参数（#!arguments → $argument）← 网页面板保存的覆盖
  // ======================================================================

  // 解析 $argument：支持 K="V"&K2="V2"、K=V&K2=V2 以及 JSON 文本
  function parseArgument(raw) {
    var out = {};
    if (!raw) return out;
    if (typeof raw === 'object') {
      Object.keys(raw).forEach(function (k) { out[k] = String(raw[k]); });
      return out;
    }
    var text = String(raw).trim();
    if (!text) return out;
    if (text.charAt(0) === '{') {
      try {
        var j = JSON.parse(text);
        if (j && typeof j === 'object') {
          Object.keys(j).forEach(function (k) {
            var s = j[k] == null ? '' : String(j[k]);
            out[k] = s.indexOf('{{{') >= 0 ? '' : s;
          });
          return out;
        }
      } catch (e) {}
    }
    var re = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"/g;
    var m;
    var found = false;
    while ((m = re.exec(text)) !== null) {
      out[m[1]] = m[2];
      found = true;
    }
    if (found) {
      Object.keys(out).forEach(function (k) { if (String(out[k]).indexOf('{{{') >= 0) out[k] = ''; });
      return out;
    }
    text.split('&').forEach(function (pair) {
      var i = pair.indexOf('=');
      if (i > 0) {
        var v = pair.slice(i + 1).trim();
        out[pair.slice(0, i).trim()] = v.indexOf('{{{') >= 0 ? '' : v;
      }
    });
    return out;
  }

  function parseExpectStatus(v) {
    if (v === undefined || v === null || v === '') return [];
    var arr = [];
    if (Array.isArray(v)) arr = v;
    else {
      var parts = String(v).split(/[^\d]+/);
      arr = parts.filter(function (s) { return s !== ''; });
    }
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var n = parseInt(arr[i], 10);
      if (!isFinite(n) || n < 100 || n > 599) return null;
      if (out.indexOf(n) < 0) out.push(n);
    }
    return out.length > 8 ? out.slice(0, 8) : out;
  }

  function normalizeTargets(list) {
    var out = [];
    (list || []).slice(0, 6).forEach(function (raw, idx) {
      if (!raw || typeof raw !== 'object') return;
      var url = typeof raw.url === 'string' ? raw.url.trim() : '';
      var name = typeof raw.name === 'string' ? raw.name.trim() : '';
      // 容错：若误把 "名称=https://..." 整串粘进 URL 框，自动剥离前缀
      var dupEq = /^([^\/?#:=\s]+)\s*=\s*(https?:\/\/[^\s]+)$/i.exec(url);
      if (dupEq) {
        if (!name) name = dupEq[1].trim();
        url = dupEq[2].trim();
      }
      if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 400) return;
      if (!name) name = hostOf(url) || ('target ' + (idx + 1));
      name = name.slice(0, 40);
      var contains = typeof raw.contains === 'string' ? raw.contains.slice(0, 80) : '';
      var expect = parseExpectStatus(raw.expectStatus);
      if (expect === null) expect = [];
      var minBytes;
      if (raw.minBytes === undefined || raw.minBytes === null || raw.minBytes === '') {
        minBytes = (expect.length === 1 && expect[0] === 204) ? 0 : 64;
      } else {
        minBytes = parseInt(raw.minBytes, 10);
        if (!isFinite(minBytes) || minBytes < 0) minBytes = 0;
        if (minBytes > 1048576) minBytes = 1048576;
      }
      out.push({ id: 't' + out.length, name: name, url: url, contains: contains, expectStatus: expect, minBytes: minBytes });
    });
    return out;
  }

  function parseTargetsArg(str) {
    if (!str) return null;
    var parts = String(str).split(';').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length) return null;
    var out = [];
    parts.slice(0, 6).forEach(function (p) {
      var eq = p.indexOf('=');
      var name = '', url = '';
      if (eq > 0) { name = p.slice(0, eq).trim(); url = p.slice(eq + 1).trim(); }
      else { url = p; }
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      out.push({ name: name, url: url, contains: '', expectStatus: [], minBytes: '' });
    });
    return out;
  }

  function splitTokens(groups) {
    var raw = String(groups || '').trim();
    if (!raw || raw === '*') return [];
    return raw.split(/[|,，、;；\s]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean).slice(0, 12);
  }
  function normalizeGroups(groups) { return splitTokens(groups).join('|'); }
  function matchTokens(name, tokens) {
    var lower = String(name || '').toLowerCase();
    for (var i = 0; i < tokens.length; i++) if (lower.indexOf(tokens[i]) >= 0) return true;
    return false;
  }

  function buildConfig() {
    var cfg = {
      targets: normalizeTargets(BUILTIN_TARGETS),
      timeout: DEFAULT_CONFIG.timeout,
      maxNodes: DEFAULT_CONFIG.maxNodes,
      groups: '',
      autoCheck: DEFAULT_CONFIG.autoCheck,
      autoInterval: DEFAULT_CONFIG.autoInterval
    };
    // 模块参数
    var args = parseArgument(typeof $argument !== 'undefined' ? $argument : '');
    if (args.Targets) {
      var parsed = parseTargetsArg(args.Targets);
      if (parsed) {
        var nt = normalizeTargets(parsed);
        if (nt.length) cfg.targets = nt;
      }
    }
    if (args.Timeout !== undefined && args.Timeout !== '') cfg.timeout = Math.round(clampNum(args.Timeout, 1, 10, cfg.timeout) * 10) / 10;
    if (args.MaxNodes !== undefined && args.MaxNodes !== '') cfg.maxNodes = Math.round(clampNum(args.MaxNodes, 1, 24, cfg.maxNodes));
    if (args.Groups !== undefined) cfg.groups = normalizeGroups(args.Groups);
    if (args.AutoCheck !== undefined && args.AutoCheck !== '') cfg.autoCheck = /^(1|true|yes|on)$/i.test(String(args.AutoCheck).trim());
    if (args.AutoInterval !== undefined && args.AutoInterval !== '') cfg.autoInterval = Math.round(clampNum(args.AutoInterval, 5, 1440, cfg.autoInterval));
    // 网页面板保存的覆盖（优先级最高）
    var stored = readJSONStore(KEYS.config);
    if (isObj(stored)) {
      if (stored.targets !== undefined) {
        var st = normalizeTargets(stored.targets);
        if (st.length) cfg.targets = st;
      }
      if (stored.timeout !== undefined) cfg.timeout = Math.round(clampNum(stored.timeout, 1, 10, cfg.timeout) * 10) / 10;
      if (stored.maxNodes !== undefined) cfg.maxNodes = Math.round(clampNum(stored.maxNodes, 1, 24, cfg.maxNodes));
      if (stored.groups !== undefined) cfg.groups = normalizeGroups(stored.groups);
      if (stored.autoCheck !== undefined) cfg.autoCheck = !!stored.autoCheck;
      if (stored.autoInterval !== undefined) cfg.autoInterval = Math.round(clampNum(stored.autoInterval, 5, 1440, cfg.autoInterval));
    }
    return cfg;
  }

  function clientConfig(cfg) {
    return {
      targets: cfg.targets.map(cloneTarget),
      timeout: cfg.timeout,
      maxNodes: cfg.maxNodes,
      groups: cfg.groups,
      autoCheck: cfg.autoCheck,
      autoInterval: cfg.autoInterval
    };
  }

  // 校验网页面板提交的设置
  function validateClientConfig(raw) {
    var out = {};
    if (raw.targets !== undefined) {
      if (!Array.isArray(raw.targets) || raw.targets.length < 1 || raw.targets.length > 6) return { error: '检测目标需为 1–6 个' };
      var ts = [];
      for (var i = 0; i < raw.targets.length; i++) {
        var t = raw.targets[i];
        if (!t || typeof t !== 'object') return { error: '第 ' + (i + 1) + ' 个目标格式无效' };
        var url = typeof t.url === 'string' ? t.url.trim() : '';
        if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 400) return { error: '第 ' + (i + 1) + ' 个目标地址无效（需 http:// 或 https:// 开头）' };
        var name = typeof t.name === 'string' ? t.name.trim() : '';
        if (name.length > 40) return { error: '第 ' + (i + 1) + ' 个目标名称过长（最多 40 字）' };
        if (!name) name = hostOf(url) || ('target ' + (i + 1));
        var contains = typeof t.contains === 'string' ? t.contains.slice(0, 80) : '';
        var expect = parseExpectStatus(t.expectStatus !== undefined ? t.expectStatus : t.status);
        if (expect === null) return { error: '第 ' + (i + 1) + ' 个目标的状态码无效（如 200 或 200,204）' };
        var minBytes;
        if (t.minBytes === undefined || t.minBytes === null || t.minBytes === '') {
          minBytes = (expect.length === 1 && expect[0] === 204) ? 0 : 64;
        } else {
          minBytes = parseInt(t.minBytes, 10);
          if (!isFinite(minBytes) || minBytes < 0) return { error: '第 ' + (i + 1) + ' 个目标的最少字节无效' };
          if (minBytes > 1048576) minBytes = 1048576;
        }
        ts.push({ name: name, url: url, contains: contains, expectStatus: expect, minBytes: minBytes });
      }
      out.targets = ts;
    }
    if (raw.timeout !== undefined) {
      var to = Number(raw.timeout);
      if (!isFinite(to) || to < 1 || to > 10) return { error: '超时需在 1–10 秒之间' };
      out.timeout = Math.round(to * 10) / 10;
    }
    if (raw.maxNodes !== undefined) {
      var mn = Number(raw.maxNodes);
      if (!isFinite(mn) || mn < 1 || mn > 24 || Math.floor(mn) !== mn) return { error: '最多检测节点需为 1–24 的整数' };
      out.maxNodes = mn;
    }
    if (raw.groups !== undefined) {
      if (typeof raw.groups !== 'string' || raw.groups.length > 200) return { error: '策略组筛选无效' };
      out.groups = normalizeGroups(raw.groups);
    }
    if (raw.autoCheck !== undefined) out.autoCheck = !!raw.autoCheck;
    if (raw.autoInterval !== undefined) {
      var ai = Number(raw.autoInterval);
      if (!isFinite(ai) || ai < 5 || ai > 1440 || Math.floor(ai) !== ai) return { error: '自动巡检间隔需为 5–1440 的整数' };
      out.autoInterval = ai;
    }
    return { config: out };
  }

  // ======================================================================
  // Surge HTTP API 封装（$httpAPI：无需密钥，不需要开启 http-api）
  // ======================================================================

  function apiCall(method, path, body, timeoutMs) {
    return new Promise(function (resolve) {
      if (typeof $httpAPI !== 'function') {
        resolve({ ok: false, error: '当前环境不支持 $httpAPI（需要 Surge 6）' });
        return;
      }
      var settled = false;
      setTimeout(function () {
        if (!settled) { settled = true; resolve({ ok: false, error: 'Surge API 超时' }); }
      }, timeoutMs || 3000);
      try {
        $httpAPI(method, path, body || {}, function (result) {
          if (settled) return;
          settled = true;
          if (result === null || result === undefined || result === false) {
            resolve({ ok: false, error: 'API 无响应' });
            return;
          }
          if (typeof result === 'object' && result.error && Object.keys(result).length <= 4) {
            resolve({ ok: false, error: String(result.error).slice(0, 160) });
            return;
          }
          resolve({ ok: true, data: result });
        });
      } catch (e) {
        if (!settled) { settled = true; resolve({ ok: false, error: errText(e) }); }
      }
    });
  }
  function apiGet(path, body, timeoutMs) { return apiCall('GET', path, body || {}, timeoutMs || 3000); }
  function apiPost(path, body, timeoutMs) { return apiCall('POST', path, body || {}, timeoutMs || 3000); }

  function selectDetails() {
    try {
      if (typeof $surge !== 'undefined' && $surge && typeof $surge.selectGroupDetails === 'function') {
        var d = $surge.selectGroupDetails();
        if (d && typeof d === 'object') return d;
      }
    } catch (e) {}
    return null;
  }

  function envInfo() {
    var out = { surge: '', build: '', system: '', model: '' };
    try {
      if (typeof $environment !== 'undefined' && $environment) {
        out.surge = String($environment['surge-version'] || '');
        out.build = String($environment['surge-build'] || '');
        out.system = String($environment.system || '');
        out.model = String($environment['device-model'] || '');
      }
    } catch (e) {}
    return out;
  }

  // ======================================================================
  // 策略与节点解析
  // ======================================================================

  function namesOf(arr) {
    var out = [];
    if (!Array.isArray(arr)) return out;
    for (var i = 0; i < arr.length; i++) {
      var x = arr[i];
      var n = '';
      if (typeof x === 'string') n = x;
      else if (x && typeof x === 'object') n = x.name || x.policy || x.policyName || x.policy_name || '';
      if (n && out.indexOf(n) < 0) out.push(String(n));
    }
    return out;
  }

  function makePolicyIndex(polData) {
    var extByName = {}, extByGroup = {}, groupNames = [];
    if (isObj(polData)) {
      groupNames = namesOf(polData['policy-groups']);
      var ext = Array.isArray(polData['external-policies']) ? polData['external-policies'] : [];
      for (var i = 0; i < ext.length; i++) {
        var p = ext[i];
        if (!p || typeof p !== 'object' || typeof p.name !== 'string') continue;
        var idf = typeof p.identifier === 'string' ? p.identifier : '';
        if (idf && !extByName[p.name]) extByName[p.name] = idf;
        var g = typeof p.group === 'string' ? p.group : '';
        if (g) {
          if (!extByGroup[g]) extByGroup[g] = [];
          extByGroup[g].push({ name: p.name, identifier: idf });
        }
      }
    }
    return { extByName: extByName, extByGroup: extByGroup, groupNames: groupNames };
  }

  // 把一个策略组解析成可检测节点列表；如果组里只写了子组（include-other-group / select of groups），
  // 展开一层子组。返回 {nodes:[{name,policy,external}], nested:[], expanded:bool}
  function resolveGroupNodes(groupName, pgData, index) {
    var pg = isObj(pgData) ? pgData : {};
    var groupSet = {};
    Object.keys(pg).forEach(function (k) { groupSet[k] = true; });
    (index && index.groupNames || []).forEach(function (k) { groupSet[k] = true; });
    var nodes = [], nested = [], expanded = false, seen = {};

    function add(name, idf) {
      if (!name || isBuiltinPolicy(name)) return;
      var key = idf || name;
      if (seen[key]) return;
      seen[key] = 1;
      nodes.push({ name: name, policy: idf || name, external: !!idf });
    }
    function rawMembers(g) {
      if (index && index.extByGroup && index.extByGroup[g] && index.extByGroup[g].length) {
        return index.extByGroup[g].map(function (p) { return { name: p.name, identifier: p.identifier || '' }; });
      }
      return namesOf(pg[g]).map(function (n) { return { name: n, identifier: (index && index.extByName && index.extByName[n]) || '' }; });
    }
    function pass(g, collectNested) {
      rawMembers(g).forEach(function (m) {
        if (!m.name) return;
        if (m.identifier) { add(m.name, m.identifier); return; }
        if (groupSet[m.name]) {
          if (collectNested && nested.indexOf(m.name) < 0) nested.push(m.name);
          return;
        }
        add(m.name, (index && index.extByName && index.extByName[m.name]) || '');
      });
    }
    pass(groupName, true);
    if (!nodes.length && nested.length) {
      expanded = true;
      var outer = nested.slice();
      nested = [];
      outer.forEach(function (ng) { pass(ng, true); });
    }
    return { nodes: nodes, nested: nested, expanded: expanded };
  }

  // ======================================================================
  // 探测（黑洞判定）
  // ======================================================================

  function evaluateTarget(target, err, status, data, bytes) {
    if (err) {
      var es = String(err);
      if (/timeout|timed out|超时/i.test(es)) return { verdict: 'timeout', reason: '' };
      return { verdict: 'error', reason: truncate(es, 60) };
    }
    if (!status) return { verdict: 'error', reason: '无响应' };
    var exp = target.expectStatus || [];
    if (exp.length) {
      if (exp.indexOf(status) < 0) return { verdict: 'status', reason: 'HTTP ' + status };
    } else if (status < 200 || status > 299) {
      return { verdict: 'status', reason: 'HTTP ' + status };
    }
    if (target.contains) {
      if (typeof data !== 'string' || data.indexOf(target.contains) < 0) {
        return { verdict: 'content', reason: '内容不含「' + truncate(target.contains, 20) + '」' };
      }
    }
    if (target.minBytes > 0 && bytes < target.minBytes) {
      return { verdict: 'empty', reason: bytes === 0 ? '0 B' : '仅 ' + bytes + ' B' };
    }
    return { verdict: 'ok', reason: '' };
  }

  function probeTarget(policyArg, target, timeoutSec) {
    return new Promise(function (resolve) {
      var started = Date.now();
      var settled = false;
      // 兜底计时器：$httpClient 未按时回调也要收束，避免整个脚本超时
      setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve({ verdict: 'timeout', reason: '超过 ' + timeoutSec + 's', error: 'timeout', status: 0, ms: Date.now() - started, bytes: 0 });
        }
      }, Math.round((timeoutSec + 2) * 1000));
      try {
        $httpClient.get({ url: target.url, policy: policyArg, timeout: timeoutSec }, function (err, resp, data) {
          if (settled) return;
          settled = true;
          var ms = Date.now() - started;
          var status = resp && typeof resp.status === 'number' ? resp.status : 0;
          var bytes = 0;
          if (typeof data === 'string') bytes = data.length;
          else if (data && typeof data.length === 'number') bytes = data.length;
          var v = evaluateTarget(target, err, status, data, bytes);
          resolve({
            verdict: v.verdict,
            reason: v.reason,
            error: err ? truncate(String(err), 120) : '',
            status: status,
            ms: ms,
            bytes: bytes
          });
        });
      } catch (e) {
        if (!settled) {
          settled = true;
          resolve({ verdict: 'error', reason: '调用失败', error: errText(e), status: 0, ms: Date.now() - started, bytes: 0 });
        }
      }
    });
  }

  // 并发受限的任务队列（tasks: 返回 Promise 的函数数组）
  function runTasks(tasks, limit) {
    return new Promise(function (resolve) {
      var total = tasks.length;
      if (!total) { resolve([]); return; }
      var results = new Array(total);
      var next = 0, active = 0, completed = 0, done = false;
      function step() {
        if (done) return;
        while (active < limit && next < total) {
          (function (idx) {
            active++;
            var p;
            try { p = tasks[idx](); } catch (e) { p = Promise.resolve(null); }
            Promise.resolve(p).then(function (r) {
              results[idx] = r;
            }, function () {
              results[idx] = null;
            }).then(function () {
              active--;
              completed++;
              if (completed >= total) { done = true; resolve(results); return; }
              step();
            });
          })(next);
          next++;
        }
      }
      step();
    });
  }

  function summarize(results) {
    var okProbes = 0, nodeSeen = {}, nodeBad = {};
    (results || []).forEach(function (r) {
      if (!r) return;
      var p = r.policy || '';
      nodeSeen[p] = 1;
      if (r.verdict === 'ok') okProbes++;
      else nodeBad[p] = 1;
    });
    var nodes = Object.keys(nodeSeen).length;
    var badNodes = Object.keys(nodeBad).length;
    return {
      probes: (results || []).length,
      okProbes: okProbes,
      badProbes: (results || []).length - okProbes,
      nodes: nodes,
      okNodes: nodes - badNodes,
      badNodes: badNodes
    };
  }

  // 执行一次检测。params:
  //   { group?: string, policies?: string[], targets?: string[], timeout?: number, maxNodes?: number }
  function runCheck(params, source) {
    params = params || {};
    return new Promise(function (resolve) {
      var cfg = buildConfig();
      var timeoutSec = clampNum(params.timeout, 1, 10, cfg.timeout);
      var maxNodes = Math.round(clampNum(params.maxNodes, 1, 24, cfg.maxNodes));
      var wanted = Array.isArray(params.targets) ? params.targets : [];
      var targets = cfg.targets.filter(function (t) { return wanted.indexOf(t.id) >= 0; });
      if (!targets.length) targets = cfg.targets.slice(0, 1);
      if (!targets.length) { resolve({ ok: false, error: '没有可用的检测目标' }); return; }
      var listMode = Array.isArray(params.policies) && params.policies.length > 0;
      var group = typeof params.group === 'string' ? params.group.trim() : '';

      var reqs = [
        apiGet('/v1/policies/avoided', null, 2500),
        apiGet('/v1/policy_groups', null, 3000),
        apiGet('/v1/policies', { include_external: 'true' }, 3000)
      ];
      if (!listMode && group) reqs.push(apiGet('/v1/policy_groups/select', { group_name: group }, 1800));
      else reqs.push(Promise.resolve(null));

      Promise.all(reqs).then(function (res) {
        var avoidedRes = res[0], pgRes = res[1], polRes = res[2], selRes = res[3];
        if (!polRes.ok && !pgRes.ok) {
          resolve({ ok: false, error: '无法读取策略组：' + (polRes.error || pgRes.error || 'Surge API 无响应') });
          return;
        }
        var index = makePolicyIndex(polRes.ok ? polRes.data : null);
        var nodes = [];
        if (listMode) {
          var seen = {};
          params.policies.slice(0, 24).forEach(function (n) {
            if (typeof n !== 'string') return;
            var name = n.trim();
            if (!name || isBuiltinPolicy(name)) return;
            var idf = index.extByName[name] || '';
            var key = idf || name;
            if (seen[key]) return;
            seen[key] = 1;
            nodes.push({ name: name, policy: idf || name, external: !!idf });
          });
        } else if (group) {
          nodes = resolveGroupNodes(group, pgRes.ok ? pgRes.data : null, index).nodes;
        } else {
          resolve({ ok: false, error: '缺少检测范围（group 或 policies）' });
          return;
        }
        if (!nodes.length) {
          resolve({ ok: false, error: listMode ? '没有可检测的节点' : '这个策略组里没有可直接检测的节点（只包含策略组或 DIRECT/REJECT）' });
          return;
        }

        var avoidedList = (avoidedRes.ok && avoidedRes.data && Array.isArray(avoidedRes.data.policies)) ? avoidedRes.data.policies : [];
        var selected = (selRes && selRes.ok && selRes.data && typeof selRes.data.policy === 'string') ? selRes.data.policy : '';
        var total = nodes.length;
        var capByTargets = Math.max(1, Math.floor(MAX_PROBES / targets.length));
        var cap = Math.min(maxNodes, capByTargets);
        var truncated = total > cap;
        if (truncated) {
          var order = {};
          nodes.forEach(function (n, i) { order[n.name] = i; });
          nodes = nodes.slice().sort(function (a, b) {
            var sa = (selected && a.name === selected) ? 0 : 1;
            var sb = (selected && b.name === selected) ? 0 : 1;
            if (sa !== sb) return sa - sb;
            var aa = avoidedList.indexOf(a.name) >= 0 ? 1 : 0;
            var ab = avoidedList.indexOf(b.name) >= 0 ? 1 : 0;
            if (aa !== ab) return aa - ab;
            return order[a.name] - order[b.name];
          }).slice(0, cap);
        }

        var tasks = [];
        nodes.forEach(function (node) {
          targets.forEach(function (t) {
            tasks.push(function () {
              return probeTarget(node.policy, t, timeoutSec).then(function (r) {
                return {
                  policy: node.name,
                  external: !!node.external,
                  target: t.id,
                  targetName: t.name,
                  targetUrl: t.url,
                  verdict: r.verdict,
                  reason: r.reason,
                  error: r.error || '',
                  status: r.status || 0,
                  ms: r.ms || 0,
                  bytes: r.bytes || 0,
                  at: Date.now()
                };
              });
            });
          });
        });

        runTasks(tasks, PROBE_CONCURRENCY).then(function (results) {
          results = (results || []).filter(Boolean);
          var ts = Date.now();
          var prev = readSnapshot();
          var isSingle = listMode && nodes.length === 1;

          var snapScope, snapTargets, merged;
          if (isSingle && prev && prev.scope && prev.scope.group === group && prev.scope.type === 'group' && Array.isArray(prev.results)) {
            // 单节点检测并入上一次的组快照，不清空其他节点的结果
            merged = prev.results.slice();
            var idxMap = {};
            merged.forEach(function (r, i) { if (r) idxMap[r.policy + String.fromCharCode(1) + r.target] = i; });
            results.forEach(function (r) {
              var k = r.policy + String.fromCharCode(1) + r.target;
              if (idxMap[k] !== undefined) merged[idxMap[k]] = r;
              else { idxMap[k] = merged.length; merged.push(r); }
            });
            snapScope = prev.scope;
            snapTargets = prev.targets || [];
            results.forEach(function (r) {
              if (!r || !r.target) return;
              if (!snapTargets.some(function (x) { return x && x.id === r.target; })) snapTargets.push({ id: r.target, name: r.targetName, url: r.targetUrl });
            });
          } else {
            merged = results;
            snapScope = {
              type: listMode ? (isSingle ? 'single' : 'list') : 'group',
              group: group,
              policies: nodes.map(function (n) { return { name: n.name, policy: n.policy, external: !!n.external }; }),
              total: total,
              tested: nodes.length,
              truncated: truncated
            };
            snapTargets = targets.map(function (t) { return { id: t.id, name: t.name, url: t.url }; });
          }
          if (merged.length > MAX_RESULTS_STORED) merged = merged.slice(merged.length - MAX_RESULTS_STORED);
          var snap = {
            ts: ts,
            source: source || 'manual',
            scope: snapScope,
            targets: snapTargets,
            results: merged,
            summary: summarize(merged)
          };
          saveSnapshot(snap);
          resolve({ ok: true, snapshot: snap });
        }, function (e) {
          resolve({ ok: false, error: '检测失败：' + errText(e) });
        });
      }, function (e) {
        resolve({ ok: false, error: '检测失败：' + errText(e) });
      });
    });
  }

  // ======================================================================
  // 状态汇总（供 /api/state 与面板复用）
  // ======================================================================

  function collectState(focusGroup) {
    var cfg = buildConfig();
    var snap = readSnapshot();
    var selectDet = selectDetails();
    var hasDecision = !!(selectDet && selectDet.decisions && typeof selectDet.decisions === 'object' && focusGroup && Object.prototype.hasOwnProperty.call(selectDet.decisions, focusGroup));
    var tasks = [
      apiGet('/v1/traffic/speed', null, 2200),
      apiGet('/v1/traffic', null, 2200),
      apiGet('/v1/policies/avoided', null, 2200),
      apiGet('/v1/policy_groups', null, 2600),
      apiGet('/v1/policies', { include_external: 'true' }, 2600)
    ];
    if (focusGroup && !hasDecision) tasks.push(apiGet('/v1/policy_groups/select', { group_name: focusGroup }, 1800));
    else tasks.push(Promise.resolve(null));
    return Promise.all(tasks).then(function (res) {
      return buildState(res, cfg, snap, selectDet, focusGroup);
    });
  }

  function buildState(res, cfg, snap, selectDet, focusGroup) {
    var speedRes = res[0], trafficRes = res[1], avoidedRes = res[2], pgRes = res[3], polRes = res[4], selRes = res[5];
    var state = {
      ok: false,
      ts: Date.now(),
      version: VERSION,
      env: envInfo(),
      speed: { down: 0, up: 0, source: 'none', history: null },
      avoided: [],
      avoidSupported: true,
      groups: [],
      snapshot: snap || null,
      config: clientConfig(cfg)
    };
    var ok = false;

    if (speedRes && speedRes.ok && speedRes.data && typeof speedRes.data === 'object' && typeof speedRes.data.in === 'number') {
      state.speed.down = num(speedRes.data.in);
      state.speed.up = num(speedRes.data.out);
      state.speed.source = 'speed';
      if (Array.isArray(speedRes.data.downloadSpeedHistory) && Array.isArray(speedRes.data.uploadSpeedHistory)) {
        var d = speedRes.data.downloadSpeedHistory.slice(-60).map(num);
        var u = speedRes.data.uploadSpeedHistory.slice(-60).map(num);
        if (d.length > 1 && u.length > 1) state.speed.history = { down: d, up: u };
      }
      ok = true;
    } else if (trafficRes && trafficRes.ok && trafficRes.data && trafficRes.data.interface && typeof trafficRes.data.interface === 'object') {
      var down = 0, up = 0, intf = trafficRes.data.interface;
      Object.keys(intf).forEach(function (k) {
        var x = intf[k];
        if (x && typeof x === 'object') { down += num(x.inCurrentSpeed); up += num(x.outCurrentSpeed); }
      });
      state.speed.down = down;
      state.speed.up = up;
      state.speed.source = 'traffic';
      ok = true;
    } else if (trafficRes && trafficRes.ok && trafficRes.data && typeof trafficRes.data === 'object') {
      ok = true;
    }

    if (avoidedRes && avoidedRes.ok && avoidedRes.data && Array.isArray(avoidedRes.data.policies)) {
      state.avoided = avoidedRes.data.policies.filter(function (x) { return typeof x === 'string'; });
      ok = true;
    } else {
      state.avoidSupported = false;
      if (avoidedRes && !avoidedRes.ok && avoidedRes.error) state.avoidError = avoidedRes.error;
    }

    if (polRes && polRes.ok) ok = true;
    if (pgRes && pgRes.ok) ok = true;
    if (!ok) {
      state.ok = false;
      state.error = (polRes && !polRes.ok && polRes.error) || (pgRes && !pgRes.ok && pgRes.error) || (trafficRes && !trafficRes.ok && trafficRes.error) || 'Surge API 无响应';
      return state;
    }
    state.ok = true;

    var index = makePolicyIndex(polRes && polRes.ok ? polRes.data : null);
    var pg = (pgRes && pgRes.ok && isObj(pgRes.data)) ? pgRes.data : {};
    var names = [];
    Object.keys(pg).forEach(function (k) { if (names.indexOf(k) < 0) names.push(k); });
    (index.groupNames || []).forEach(function (k) { if (names.indexOf(k) < 0) names.push(k); });
    var tokens = splitTokens(cfg.groups);
    var decisions = (selectDet && isObj(selectDet.decisions)) ? selectDet.decisions : null;
    var focusSel = (selRes && selRes.ok && selRes.data && typeof selRes.data.policy === 'string') ? selRes.data.policy : null;

    names.forEach(function (name) {
      if (tokens.length && !matchTokens(name, tokens)) return;
      var r = resolveGroupNodes(name, pg, index);
      var selectable = false, selected = null;
      if (decisions && Object.prototype.hasOwnProperty.call(decisions, name)) {
        selectable = true;
        selected = typeof decisions[name] === 'string' ? decisions[name] : null;
      } else if (focusGroup === name && focusSel) {
        selectable = true;
        selected = focusSel;
      }
      state.groups.push({
        name: name,
        selected: selected,
        selectable: selectable,
        expanded: !!r.expanded,
        nested: r.nested,
        totalNodes: r.nodes.length,
        members: r.nodes
      });
    });
    return state;
  }

  // ======================================================================
  // Panel（generic 脚本）
  // ======================================================================

  function panelMode() {
    var finished = false;
    function finish(obj) {
      if (finished) return;
      finished = true;
      try { $done(obj); } catch (e) { try { $done(); } catch (e2) {} }
    }
    var snap = readSnapshot();
    function cachedLines() {
      var lines = [];
      if (snap && snap.summary) {
        var s = snap.summary;
        lines.push('上次检测 ' + clockOf(snap.ts) + ' · ' + (s.badNodes > 0 ? s.badNodes + '/' + s.nodes + ' 个节点异常' : s.nodes + ' 个节点正常'));
        if (s.badNodes > 0 && Array.isArray(snap.results)) {
          var bad = [];
          snap.results.forEach(function (r) {
            if (r && r.verdict !== 'ok' && r.policy && bad.indexOf(r.policy) < 0) bad.push(r.policy);
          });
          if (bad.length) lines.push('异常：' + truncate(bad.slice(0, 2).join('、'), 26));
        }
      } else {
        lines.push('尚未检测 · 打开 http://' + SITE_HOST + '/');
      }
      return lines;
    }
    try {
      Promise.all([
        apiGet('/v1/traffic/speed', null, 1800),
        apiGet('/v1/traffic', null, 1800),
        apiGet('/v1/policies/avoided', null, 1800)
      ]).then(function (res) {
        var sp = res[0], tr = res[1], av = res[2];
        var lines = [];
        var apiOk = false, down = 0, up = 0;
        if (sp.ok && sp.data && typeof sp.data.in === 'number') {
          down = num(sp.data.in); up = num(sp.data.out); apiOk = true;
        } else if (tr.ok && tr.data && tr.data.interface && typeof tr.data.interface === 'object') {
          var intf = tr.data.interface;
          Object.keys(intf).forEach(function (k) {
            var x = intf[k];
            if (x && typeof x === 'object') { down += num(x.inCurrentSpeed); up += num(x.outCurrentSpeed); }
          });
          apiOk = true;
        }
        if (apiOk) lines.push('↓ ' + fmtSpeed(down) + '  ↑ ' + fmtSpeed(up));
        else lines.push('Surge API 暂不可用' + (snap ? ' · 显示缓存' : '（需要 Surge 6）'));

        if (av.ok && av.data && Array.isArray(av.data.policies)) {
          var pols = av.data.policies.filter(function (x) { return typeof x === 'string'; });
          if (pols.length) lines.push('已避让 ' + pols.length + ' 个：' + truncate(pols.slice(0, 2).join('、'), 26));
          else if (apiOk) lines.push('当前未避让节点');
        } else if (apiOk) {
          lines.push('临时避让需 Surge iOS 6.0+');
        }

        var cached = cachedLines();
        for (var i = 0; i < cached.length; i++) lines.push(cached[i]);

        var style = 'info';
        if (snap && snap.summary) style = snap.summary.badNodes > 0 ? 'alert' : 'good';
        if (!apiOk) style = snap ? 'alert' : 'info';
        finish({ title: 'Surge Probe', content: lines.join('\n'), style: style });
      }, function () {
        var lines = ['Surge API 暂不可用' + (snap ? ' · 显示缓存' : '')].concat(cachedLines());
        finish({ title: 'Surge Probe', content: lines.join('\n'), style: snap ? 'alert' : 'info' });
      });
    } catch (e) {
      finish({ title: 'Surge Probe', content: cachedLines().join('\n'), style: 'info' });
    }
  }

  // ======================================================================
  // Cron / Event 后台巡检（默认关闭）
  // ======================================================================

  function backgroundMode() {
    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      try { $done(); } catch (e) {}
    }
    try {
      var cfg = buildConfig();
      if (!cfg.autoCheck) { finish(); return; }
      var snap = readSnapshot();
      var now = Date.now();
      var gap = Math.max(1, cfg.autoInterval) * 60000;
      if (snap && snap.ts && (now - snap.ts) < gap) { finish(); return; }
      var primary = cfg.targets && cfg.targets[0];
      if (!primary) { finish(); return; }
      var autoMax = Math.min(cfg.maxNodes, 8);
      var source = 'auto';
      try { if (typeof $script !== 'undefined' && $script && $script.type) source = String($script.type); } catch (e) {}

      var scopePromise;
      if (snap && snap.scope && Array.isArray(snap.scope.policies) && snap.scope.policies.length && snap.scope.type !== 'single') {
        var names = [];
        snap.scope.policies.forEach(function (p) {
          if (p && typeof p.name === 'string' && names.indexOf(p.name) < 0) names.push(p.name);
        });
        scopePromise = Promise.resolve(names.length ? { policies: names.slice(0, autoMax), group: snap.scope.group || '' } : null);
      } else {
        scopePromise = Promise.all([
          apiGet('/v1/policy_groups', null, 2600),
          apiGet('/v1/policies', { include_external: 'true' }, 2600)
        ]).then(function (res) {
          var pgRes = res[0], polRes = res[1];
          if (!pgRes.ok || !isObj(pgRes.data)) return null;
          var index = makePolicyIndex(polRes.ok ? polRes.data : null);
          var tokens = splitTokens(cfg.groups);
          var groupNames = Object.keys(pgRes.data);
          var pick = null, fallback = null;
          for (var i = 0; i < groupNames.length; i++) {
            if (tokens.length && !matchTokens(groupNames[i], tokens)) continue;
            var r = resolveGroupNodes(groupNames[i], pgRes.data, index);
            if (!r.nodes.length) continue;
            if (!r.expanded && !fallback) fallback = groupNames[i];
            if (!pick) pick = groupNames[i];
          }
          var g = pick || fallback;
          return g ? { group: g } : null;
        });
      }

      scopePromise.then(function (scope) {
        if (!scope) { finish(); return; }
        var params = { group: scope.group || '', targets: [primary.id], maxNodes: autoMax };
        if (scope.policies) params.policies = scope.policies;
        else if (!params.group) { finish(); return; }
        runCheck(params, source).then(function (r) {
          if (r && r.ok) console.log('Surge Probe auto check: ' + r.snapshot.summary.badNodes + '/' + r.snapshot.summary.nodes + ' bad');
          else console.log('Surge Probe auto check failed: ' + ((r && r.error) || 'unknown'));
          finish();
        }, function (e) {
          console.log('Surge Probe auto check error: ' + errText(e));
          finish();
        });
      }, function () { finish(); });
    } catch (e) {
      finish();
    }
  }

  // ======================================================================
  // 网页面板（http-request 拦截 http://surge-probe.invalid/）
  // ======================================================================

  function headerValue(headers, name) {
    if (!headers) return '';
    var lower = name.toLowerCase();
    if (Array.isArray(headers)) {
      for (var i = 0; i < headers.length; i++) {
        var h = headers[i];
        if (h && String(h.field || '').toLowerCase() === lower) return String(h.value == null ? '' : h.value);
      }
      return '';
    }
    if (typeof headers === 'object') {
      var keys = Object.keys(headers);
      for (var j = 0; j < keys.length; j++) {
        if (keys[j].toLowerCase() === lower) return String(headers[keys[j]] == null ? '' : headers[keys[j]]);
      }
    }
    return '';
  }

  function b64ToBytes(b64) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var clean = String(b64 || '');
    var len = clean.length;
    var pad = 0;
    if (len && clean.charAt(len - 1) === '=') pad++;
    if (len > 1 && clean.charAt(len - 2) === '=') pad++;
    var out = new Uint8Array(Math.max(0, Math.floor(len * 3 / 4) - pad));
    var p = 0, buf = 0, bits = 0;
    for (var i = 0; i < len; i++) {
      var c = clean.charAt(i);
      if (c === '=') break;
      var v = chars.indexOf(c);
      if (v < 0) continue;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) { bits -= 8; out[p++] = (buf >> bits) & 0xff; }
    }
    return out.subarray(0, p);
  }

  function extractAvoided(data) {
    if (data && typeof data === 'object' && Array.isArray(data.policies)) {
      return data.policies.filter(function (x) { return typeof x === 'string'; });
    }
    return null;
  }

  function handleAvoid(body) {
    if (body.clear === true) {
      return apiPost('/v1/policies/avoided', { clear: true }, 3000).then(function (r) {
        if (!r.ok) return { ok: false, error: r.error || '清除失败（需 Surge iOS 6.0+）' };
        var list = extractAvoided(r.data);
        return { ok: true, avoided: list || [] };
      });
    }
    var name = typeof body.policy_name === 'string' ? body.policy_name.trim() : '';
    if (!name || name.length > 160) return Promise.resolve({ ok: false, error: '缺少有效的 policy_name' });
    var avoided = !!body.avoided;
    var idf = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    return apiPost('/v1/policies/avoided', { policy_name: name, avoided: avoided }, 3000).then(function (r) {
      if (!r.ok && idf && idf !== name) {
        return apiPost('/v1/policies/avoided', { policy_name: idf, avoided: avoided }, 3000);
      }
      return r;
    }).then(function (r2) {
      if (!r2.ok) return { ok: false, error: r2.error || '避让失败（需 Surge iOS 6.0+）' };
      var list = extractAvoided(r2.data);
      if (list) return { ok: true, avoided: list };
      // 有些版本可能不返回列表：回查一次
      return apiGet('/v1/policies/avoided', null, 2000).then(function (r3) {
        var l3 = r3.ok ? extractAvoided(r3.data) : null;
        return { ok: true, avoided: l3 || null };
      });
    });
  }

  function handleSelect(body) {
    var group = typeof body.group_name === 'string' ? body.group_name.trim() : '';
    var policy = typeof body.policy === 'string' ? body.policy.trim() : '';
    if (!group || !policy || group.length > 160 || policy.length > 160) return Promise.resolve({ ok: false, error: '缺少 group_name 或 policy' });
    var idf = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    return apiPost('/v1/policy_groups/select', { group_name: group, policy: policy }, 3000).then(function (r) {
      if (r.ok) return { ok: true };
      if (idf && idf !== policy) {
        return apiPost('/v1/policy_groups/select', { group_name: group, policy: idf }, 3000).then(function (r2) {
          return r2.ok ? { ok: true } : { ok: false, error: r2.error || r.error || '切换失败' };
        });
      }
      return { ok: false, error: r.error || '切换失败' };
    });
  }

  function handleConfig(body) {
    if (body.reset === true) {
      writeStore(KEYS.config, '');
      return Promise.resolve({ ok: true, config: clientConfig(buildConfig()) });
    }
    var v = validateClientConfig(body);
    if (v.error) return Promise.resolve({ ok: false, error: v.error });
    // 合并到已有覆盖（允许部分字段提交）
    var cur = readJSONStore(KEYS.config);
    var merged = isObj(cur) ? cur : {};
    Object.keys(v.config).forEach(function (k) { merged[k] = v.config[k]; });
    try { writeStore(KEYS.config, JSON.stringify(merged)); } catch (e) { return Promise.resolve({ ok: false, error: '保存失败' }); }
    return Promise.resolve({ ok: true, config: clientConfig(buildConfig()) });
  }

  function dashboardMode() {
    var responded = false;
    function send(status, headers, body) {
      if (responded) return;
      responded = true;
      var h = headers || {};
      h['Cache-Control'] = h['Cache-Control'] || 'no-store';
      h['X-Content-Type-Options'] = 'nosniff';
      try {
        $done({ response: { status: status, headers: h, body: body === undefined ? '' : body } });
      } catch (e) {
        try { $done({ response: { status: 500, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'internal error' } }); } catch (e2) { try { $done({}); } catch (e3) {} }
      }
    }
    function sendJson(status, obj) {
      send(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(obj));
    }
    try {
      var url = (typeof $request !== 'undefined' && $request && typeof $request.url === 'string') ? $request.url : '';
      var m = /^http:\/\/([^\/?#]+)([^?#]*)/i.exec(url);
      if (!m) { $done({}); return; }
      var hostPort = m[1].toLowerCase();
      var hostOnly = hostPort.replace(/:\d+$/, '');
      if (hostOnly !== SITE_HOST) { $done({}); return; }
      var path = m[2] || '/';
      if (path.length > 1 && path.charAt(path.length - 1) === '/') path = path.slice(0, -1);
      var method = String((typeof $request !== 'undefined' && $request && $request.method) || 'GET').toUpperCase();
      var headers = (typeof $request !== 'undefined' && $request && $request.headers) || {};
      var query = '';
      var qi = url.indexOf('?');
      if (qi >= 0) query = url.slice(qi + 1);

      function focusFromQuery() {
        var mm = /(?:^|&)focus=([^&]*)/.exec(query);
        if (!mm) return '';
        try { return decodeURIComponent(mm[1].replace(/\+/g, ' ')).slice(0, 120); } catch (e) { return ''; }
      }

      if (method === 'GET') {
        if (path === '/' || path === '/index.html') {
          send(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"
          }, dashboardHtml());
          return;
        }
        if (path === '/icon.png' || path === '/apple-touch-icon.png' || path === '/favicon.ico') {
          send(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }, b64ToBytes(ICON_PNG_B64));
          return;
        }
        if (path === '/api/state') {
          collectState(focusFromQuery()).then(function (st) {
            sendJson(200, st);
          }, function (e) {
            var snap = readSnapshot();
            sendJson(200, {
              ok: false, ts: Date.now(), version: VERSION, env: envInfo(),
              error: '状态汇总失败：' + errText(e),
              speed: { down: 0, up: 0, source: 'none', history: null },
              avoided: [], avoidSupported: false, groups: [], snapshot: snap || null,
              config: clientConfig(buildConfig())
            });
          });
          return;
        }
        sendJson(404, { ok: false, error: 'not found' });
        return;
      }

      if (method === 'POST') {
        // 跨站防护：所有写操作必须带自定义请求头（跨域 fetch 会被 CORS 预检拦住）
        if (headerValue(headers, 'x-surge-probe') !== '1') {
          sendJson(403, { ok: false, error: 'forbidden' });
          return;
        }
        var body = {};
        var rawBody = (typeof $request.body === 'string') ? $request.body : '';
        if (rawBody) {
          if (rawBody.length > 65536) { sendJson(413, { ok: false, error: '请求体过大' }); return; }
          try {
            var parsed = JSON.parse(rawBody);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
            body = parsed;
          } catch (e) {
            sendJson(400, { ok: false, error: '请求体不是有效的 JSON 对象' });
            return;
          }
        }
        if (path === '/api/state') { sendJson(405, { ok: false, error: 'method not allowed' }); return; }
        if (path === '/api/check') {
          if (!Array.isArray(body.targets) || !body.targets.length) { /* 允许缺省：默认首个目标 */ }
          runCheck({
            group: typeof body.group === 'string' ? body.group : '',
            policies: Array.isArray(body.policies) ? body.policies : undefined,
            targets: Array.isArray(body.targets) ? body.targets : undefined,
            timeout: body.timeout,
            maxNodes: body.maxNodes
          }, 'manual').then(function (r) {
            if (r && r.ok) sendJson(200, r);
            else sendJson(502, { ok: false, error: (r && r.error) || '检测失败' });
          }, function (e) {
            sendJson(502, { ok: false, error: errText(e) });
          });
          return;
        }
        if (path === '/api/avoid') {
          handleAvoid(body).then(function (r) {
            if (r.ok) sendJson(200, r); else sendJson(502, r);
          }, function (e) { sendJson(502, { ok: false, error: errText(e) }); });
          return;
        }
        if (path === '/api/select') {
          handleSelect(body).then(function (r) {
            if (r.ok) sendJson(200, r); else sendJson(502, r);
          }, function (e) { sendJson(502, { ok: false, error: errText(e) }); });
          return;
        }
        if (path === '/api/config') {
          handleConfig(body).then(function (r) {
            if (r.ok) sendJson(200, r); else sendJson(400, r);
          }, function (e) { sendJson(500, { ok: false, error: errText(e) }); });
          return;
        }
        sendJson(404, { ok: false, error: 'not found' });
        return;
      }

      if (method === 'OPTIONS') { sendJson(405, { ok: false, error: 'method not allowed' }); return; }
      sendJson(405, { ok: false, error: 'method not allowed' });
    } catch (e) {
      sendJson(500, { ok: false, error: '内部错误：' + errText(e) });
    }
  }

  // ======================================================================
  // 网页面板 HTML / CSS / 浏览器端 JS
  // ======================================================================

  // 180x180 雷达图标（调色板 PNG，base64）
  var ICON_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAMAAAAKE/YAAAACbVBMVEUMGDAMGDwMJDwMJEgwSGwYJEgYMFQkPGAwVGwkSGAYPFQYMEgwVHgkSGwMMEgYJFQkMGAwPGA8VHhIYJA8VIQwSHgwPGwkPGw8PHg8SHg8SIRISIRIVJBUYJxgbKgwPHhIbJA8YIQkMFQkPFQYMGA8bIQYPGAwYHgwMGAkMGw8bJBIeJAwYIQkVHgYPGwYSGwYSHgYVHgYVIQkVIQwbJA8eJxIkLQ8hKgweJwkbJAkYJAkYIQ8PGwkbJwkeKgkhLQwhLQ8kMBInMBUqMxIqMw8nMAwkMAkhKgkeJwkeLRIhJxIeJwYSGAMJFRUhJw8eJA8YHhUhKgkJFRUkKhISHgwbIRUnLQkJEhgnLQYJDxIbIRgnMBIkKgweJBgtMxUnMA8kLQYSFQYVGxswORUtNgwnMAkYGwkbHgkbIQkeIQkeJBstMxUqMAwhKgYYGwweIRUnKhstLRgtLQ8nLQwkKgkhJxgqMAkhJBgqLSEzMyc2NhUqKgkYHgwnLRstMCc2MzM8PCczMxgnJxUnJyEtLSczMBUhJAYVGBsqMAYYHgwbGxgkJBUkLRIPHg8hJxUeJAYYIQwbHg8eHg8eIQwYGx4wMxgkJxUhIQ8bHhsnJyEwLSo2Mx4wNjM8OQ8kKhIhIQwMFQYGDx4zORgtNiE2PBszORItNgwnMwwkLSEzORgwNhIqMB4zNiEzNhgtMBghJyE2ORgkKiQ2OSQ2PBIhKh42PBszPBIqNhgzPBUtORItORUwPA8nMw8tORIwPAwqNg8wPwwnNgYPEgYMDwwYGBIeHh4qJwYSEiQwLQ8bGwwVGA8MGAYGDAMGCQ8PGDnyVRIAAAZUklEQVR42tWd+5vcVnnHNRqfs4nk4FmXjGd2oYZhczIFtEcaYVJJI40DZEeEcZIOgYmoC+wWaCCld9zSUmhTOy64WyCkxOZSZgptoaX3O4VS1g4h2OZv6vMe3aWjy8yunz45P+RJ4hnNR+/5vrdzjmRBSI1GaohFo7nMEMtHo3AINUct6Oay485S3xnmO0xdg7m52liN+v+X+Q5SV0M3m3eE+hACOWLmY0dBfXjoJYgRXrvrbkm+49RHyRxA4/rGXpH6KJkB+vg9a1iWX1FT26tBVxm6uST03QCNZRi1uFeiPhJDoxMYt2CsHzv5U6+8t33q1Npaq4UxruZeBfrQhj4BtO12u9Ppdjc2Nl/16p9+9atetbmxsdHt3nu63V5rZcmPgPpQzCdw61T7dGdjc6Pb6Zxuw+i+8jWvPXlv+/S997J72Nzonm63Wz1cgr009OqGRgDc6W5uAG2LaeEEQuh1x157190YY7y1tbZ26lT7dLe7sbnRaa+3MCqgXtrUFdAlxGDhjQ7w4gQOQB+/ByfG1hqQb2x22+2Y+3CmXsnQQNzd7J4GYJS5m9cdu+/4PVKSGssYt9bYN8DeHOolTb2KoXGr3WHE+ARnCtYAmuD0kGUAB+5OaO5DmHppQ6PWqdOgCi5xAH1/DpqFbSTD7W502/0eylAvZ+olDY38X/2Z1olCsa8de/399xAi8agRwr21dnejsw7Yq0Ivpw5AZvNbEgTx3cff8EaFFFIH6mLYK1KXQ2d5Tp3eKELGW2Sbqqo20N905s0P/KxhWtZA0+g2yVGH2MM+bh4eusLQuNXmI2OyrWq6adq24zijsw++5a1ve2hnNBqNHcc2TCsmj6kZdrfdQqtQ11cHarW73TwyAA9M23FGI8e2bdM0TWZp27ZtF/7v2ZFjG5ZGSYYasLvddg8dNXTKzJ2N01lkTCgAj97u2KY1UCndJgRv3XP84dffTylVNW1gmYbtshsydZUwahRSA/Zmp48PBV1iaMSU0Usjb/nEjm0OVDBkFD2Ov+M+ZULCQbWBZdjOaOSaA0pS1Ki33omNXZu6HjSYuZ0OcpiojNjU1W2C0yHv+MP3KTSCljAm21SzbGc0tk2N4EgggeiGkbKPAjrE6LW7nXYKDG8PTGfkGLq6nfNLee34w68/HkMHoY/43I6hUZygbuJ+p9PulVKvIGnUam+mzYzpwHZGtqlt43Pnzp3LuubaSdA0yVIzbtOGW2XYCeltVkhkaWjUAtmlrWw7jj2g5Jw/+NDbHGqMiWr5X8YxNcxkJJEjgYbZ6yclQDTTcYwBxefOFUDfffKRR++nlAuNsUR1w3EMjcTU4gn4kRLqJf0Qt7udVqL23FJN5+32gCm5EPqxn3v0jbSQWsZUt8eOqcamEFFr2F2f1qSugu61N9pJ5u2BPYK5Zf/BZwbodzLopC+mqGVMLXtk69ty1BCgXvvx0B0PCd0DF0mb2TFpbCEecwKaFphalmWJwqXURD9QSr1EEgc7J5jJwB4ZGqnqzQH6jA894UL7yZxoxsjWCY/6MNDAjBNxznQci+JmHeh3+NAlpkYIUyuaN//31rs+dbk+SqF77W6SWbNHdrWZI2gtQ52HRohoMHU46mFO9Aupa0Kn7UwGdkrNZdD3PPbOh9+Vg5by0Ahmz7dEQL3uK2RVaNzeTDJbjqNv11vLw8de++6H36XQclMjf8CFLRI1XtP1x9szHnUt6BMpO2+HBqkJ/UQ1dESt2Y613Yzn93HIMitBI6auEIOaI1vFzWWg3xRCTyqgmbOYFMXUnQrqImjU6gx7UZVHzZFRnzmEVjOm5oqaUVMjRT3stLxVoOGLzRCamiOTlkH6HPF/3/Wenz//C4pWoo8UdFNmvxBSe73hsLcCdK/dYUVXTWYJBsZNTAi04/qZ8+993/td2zAsS+PrIw3dROw3Yml22lNxWWjU31xHYZW3XcUsSbuTyWSyp2m6aUA7fvbBt/7iB972wZ2d0chxbWjGS6EjahL//uN9tCQ0aoWdBIt1I6OMWcbS7uRDv/Tkhz/ijqG/hXb8zPmnfvn9H3XG49FoZ2c0dg2fuwS6iagxtkhypr3loHvDTi+s8oju2LTU66TdX/nVX/v13/jN3/qYAf34Ntkix19z4fwZy7KCTvzszsg1dFoKDdSOLsUIw95S0KjdDetxEWtORayT9p787d/5+O9+/Pc+/Im9oL/Fx95z4fyjiqaBKwad+FnHtigpgW7Kqu1oOJb1Oiqi5kCDOE6Epalqu1oZ84ntT3xk/Puf/NQf/OHTH5qEW4cA/c5HLR+aMnDTds6ObYtKPGifWsSaa6soslyn79WBbkQzE84SNZzBVgkzdF7jj33kjy5euvjM5d0E9B/70HtReoEWazS2dVoMLWLdMWhCINPa0Kgfi4NYI7Mkd0O1M7KtT+995pkrz3xmkoY+A9DJoolqpgvrByRde8T6YL8XOSPqdzIRpAS6F4sDa05Z4ICWwAb/2p1c/tBlYJZD6Nd88k9y0ITAvJx1LZo1dAQNM6sEsm7M2p1eTWjU7rRCQVPb1l5RZmbHVLeasiTtwoiYm/guPrSEicb68EJoWbNtPzM2Go1ep43qQbc665E4TGeAi/a2tuKWQA4yohyn8Tc89W4uNIaG9qw9IAXQIGvIMYwG9Ts9rxq6IZ5oR16INfb9QmnELQHsAGE5WXvwoVnNBJ2hY5EUNIo3u4jpKHJA0xsOZ9WBuuG1Yi+ktq02C6C3S1uCBPReDA2pfgLYfmeI+NBIdW0a0KD+fjLsFUFPY0NL1sjCBVtyFS0Bg/5TBq2F0JNwgLF1d5SmTmwrYn1k4RAnZeoC6IShm3DHBVtyVS0BvuuzAP25EHrCmC+z4VP7ZT8PutHYNmwa2NdLmboAGsWGJmaUU/N2rmgJ8tCAvPf5Z7/w7HN+aMQ86iBoyOBLPFMXrDC1okXApu+FPGhS2cbId332z1LQULjuPfvM009/8fmrl8HUOeoEdIOYjooaUQCpgEbtTtLQTe4OF7GqSige9N7e55+5dvFLF689/xwzNVA7FslC+xgJU/eGcVrkQ/eiGJ00dBoaDyqZGfSFB2JoAtBfePripS9funjlKoNGCKh1KaZOLIcVmJrbj7MPcAydpMZaRdkXQH/lwgNPWhnoL335q1+++PSzl31ohDXH1XAInVx4RGrC1HGxx4WeDtuoEYSOpKGT1FVlXxH05bSlw2UamyaRo3UDYro0+PdZ5IrcJUhwQ88vmrCVMnQMXVH2hdNx8pGvXPhzI6xN/eARaPprz4EjBss00BcmkKNeFmlOGKu9/v58UQyN1lmH4ydDg/B2jKCPoRXAhKr6mSf+4utv+ajL9mmDMH358tVnvvj0la+BoaUwhVPbUTBvn5kYUVqMXJG7rN4bsqIKaq3BaIB5W0YUGqIy4m3Ngh7lLV//xl/+1V/vfHPk2EErDtSfefbZq8/5ES+AZkbgnUOQ9VFYgaB+0AzwoMXW4y3RL/XgPnnbL1tQo5fU16rlb9+aDzzxrb/522+OvrnzwZ2xa2pB5cES4m6CmQnEwrwNfWqHrrgI9cGDRv2g/xXFrBuG1KpdIo4t1bRHrqmrlJDHHvn2hTe7huG649HOCDraoPrYTTMjqMpokwONLSd0xWmgDx70dBiW3Dk3TNbXhS0BbPxYKuvH5ZOPfPvCeeaIlmGPd8aGRqRwJJjB5RUnXu1I5jnN0XFkzVnRrlwcELnqYHHQKKpGMds+ierrk4/8XQBN2day32Nhye8OU6GZGK7K2z8ktkHC+MHyC2+n2YtSj6g6FuYbusgLWUsQ50mA/nsGvQexAyYBOoZ0Ex5cVdYiU6egE/rwzcmDRu1hqA6dq46m6hYZGrKEnvBQ+eQ/fOu9DDpoAGChwQz6WTmdTsDUlLOjBfqQo/yC+AcR4sqEmFx1YGtU0DECc2oOstDQrEDZHzMnrisrwcRmOr84fvhBjwvd6YvxpznQ4OfcliBf9iWhJ8F5D90OqNPI8YWzi6Rguyjo9bjQsaSb4Ld5ZtAet/vilH3yYwz6cyDpcLGUaG7Yzuam0NE42xWy7mheLGregTG0HtYlcA2xwXNDtckpr5Fq21n/lB/74j8+dd74dGxooNYdR8MyyttDdUwpv/AvqglR9xEXOorS/rRw1BGXI6l+0XD0bEwJoEEd8aq0TKyxTWVeWIIQm984pLYpxZGadzavN4yitB8gMxdGWioOxuLQOWWfD/1kAB2tOFJjxBMeLNBoKA9NTDuK1MMpF7rTD28wqAozFzb5xSrlZXb5sX9i0HugDilaJcWBy3H0ES0aZCJ17Ik86IQfjrVmHprkfy+or3XMg/7np85bzNAxs+wvafD0EWW/VKRWxuEE9Dr9RR7aC6slcFpVzO/fUl4NVWDoGHoSiIMhx9Etpw8ztGmBJ06HvPARFiUwKS7Nbys2Na4csc4zdAi9Fxo6ZPY/zwmn+pgnauqGquGHD9ROBA+S31csKPyY3xdC00nEzItBlaImcfgYDnnQcRJP6isRpV3KrftC0WSh/+Wp85+gJFj0T0d7zpM5cXRLQRs2KYt5syjiUdvE+U06YtuEq44BL/Ay6H9VJjlmUVby+shaKg4fpj2JYh4HehpDuxYHml+PENPhhjB83xPfeOq8wsSRuSmOQ6fqjHTMC92LH6jjDoA6lpzfWqSOyXGgba79RUzPvO/fvv5mVvfLueiW/Uo6JKeqj/D/Cot+p8eFbghBnBnI+b1Ffl/AjYMiJsoDb/33DzxoqARzJifjHGEeUfOJHIXRtxC6F0Brjp9bUtRQ+ck8P+TcCiKq+f7/+M//esjWCeJU5WlPzFV0qezi/19BWMz3i6AFBj3OQDf8MD3IAzS1t3OiLhzJfOg7//2dhxydYk5IZnVoppVNJL9MSvShG0XQQgA9ykI3GgCt5aGRNtI5tlRN57vf+5/vfRe6xvx39JHCWQZTRgoPeqQFzeF8f14ELRRANwC6yYPm3ApRTWfn+//7/R3HVPOKZ3i5JYNCaKUGtFACXdvS1HR2fvD9H+xAA86D1vJH6cssLdSBHteG5rsnaNrZ2dlx7ApN8wu6nKYD6EJHFAQhHz2CmMLBE4uiBxxFd2C5qSR6FPWD2ejBqIqixzyAppk4XbZ+Q11+nFZ102QPteT/UAridKNoZSYdp6kYQPPi9HQYVNnZjJhsZzjFOz8jEkpVSgm/3mdfKUzYGftT35SLfmfKL5j8f0vXHpmVk5q1B2KVP+L9EXV5nbdUWHtEPUopNElVebkqMeNVPP8sG0gZ6TLv8gVVHomgZ9x6OoTmfj82RY3io2RIplOwWoD5txI3Vhzo9XbQGkiJziXlKVFFk+1clhmUWziDn8v8ziW0Ka9zie3P94lmvIaZxC7o+QoH+3yDG9sKesSsevnQ4LK8CXQTEwiHWFOLh/WGf8CgUVbtp+xPHV2OexTOukcUCFl2EUr6tYYoyv5guWJc19T+yjcvNDWK1j3C3AJphLPuEadEAUJy7phQIvwD8wEMRl3T1IHp7GjRTvS86Ii0SItXmEoSYibmSfnDTbGoGTMcDgNqZjxShxgMaoWbP6J3XZbl6wG2zF3LYyGhLOIlY1742VxU8qdQvC4f7N64+sLVG7uMOnGYpeJtI1gJt+lFj02WLPvUhKd0P2OURbycJ+apQ32I8sHBjeev/fDa8zcODmSxgeB8lsx5SCaXlGEXEgXMBwcv7r54cMCoueoQBC/2Q37wgOweJkrwRDl/UqgZ7LGL8sHu1Ws/uvSja1d3AbrBjkmiRtWAk8aazwbMuzdeurEL1P4qPucArxz7YVQZFVXUgjCJYnrGxVn8AOgXfnjpq5d++MIu+80GO9YqVzDLbPG9EQns6pVrV+CuPTG8cPaso2TaE6HUD5NTEH86RR0sfecs3WgQ3TFUXMqMVcPRAzRRPnjxxpWLly5euXFwcF1EipNNOBnbFfkhE3uQKWXN0UQOtV/pgaZ/nNB0QG1rpPgBapEodsQM6th96dqlr1669tKLB9e9/OqST6o5SiTpm4gPHYs6kT5T1L72wIte/PFLL1z98e6BfD0AZaeoaJGx4cijrUV/ylw5srSsZd0wLCfCKF2QDzNZJ66uUtSsUfElCXGaZZeYy4RNWx42BjObiTtKaxoM7XHO7kKWFEralqyoIdiLHGowtdwQGXWQEePgQHTbf7I6HTMwnFCHtabkOctE9IBTCJjD7GlRwEOFkk7KPaWPBDYUlhMIyCyfyV46FvuHJ0z2ngb/2EzwlLidFQ6L0wcvwn17NLMdF/4mq6HKo3Qm6CXiR4oa62Pm6AXpg1l17BqmpSuaolum4Y6Z9XOOGWVEKbhi7ugdeH0U8OYLoVofSBtriEcNJwbK8ohMqG7678cYOfAwkU4JL4KLnnf9+nXPk6mbqu/iWKaMFVStjlQ4nNgJV0xgI9U1SWlAFmXoxYNDyATLRXGQVeRw/k5FvCcOiRHNdak6kvGD7Y/zqGEnUKpM2aLItu0rPydZyUYmaT/NCb2qXB3snoIpEalrSdzXU7CirnE0Iy77skeUJMsNlmmE2c0ydbD80ks4r8ijZoU8OhJmqA+px3sA30uEL/6xCa4rck3NsGXNNWjzSJgNV5O572cAQ3tlyzQFrijxTM2wYVKpeGhmj5qOgrmvHPESFpty92rTrjgMRV9gasCW9COgBmZd4r9FJ2XoTm9RAZ2Iiaw84n+KWPDExyG1YToW4b8YCsWhAwq8WeXbTeOoJ8Y56eipI2bu1aGECg1dHu9ypoaySS6irtOsVLQxpOD1bDI0BZGhh9WGFm4llkXYQl3B5yTFtTVpRWZJsV1FKngPnkfjbFzP0ClTg7akos8FD0+sIg3/7KFQLL3Il6YcRTf4ASQK5qx+Lrq4TM2xSZdPjph9r/iySmwpr59fDeNrKhHNG5MSgQgi0V1bJ7KwlJqJbrs6KcxxII6wjgb7zfLZraICEZDmFkYQmAnVgJPRKL8cVagMzRgbKi6+JDHdSByzuKpIFhL8m51HGUZgVX+JA7D2z8euJBcQHO6FzqvEDInfW8z3s1WHf53bXFMn6ioo6uQSv4UeC7BlsehhwcA0osyQLVpiAxB0PLPTXLgLLnf7Njfsxb4oQg9XlvxZawg9VYo7+yGZPYHNmsWyyAWC9qIwlvXCRgR9m++LUcJnFxLLgqTIWkMXOiuM8p8UEYYezGXNYumFoMlVUSTSTqZSapRDpwTCng4Uy19eLRM4+O8YlgItFjyp4HkeQjL041SxDNhz1ohc/gpsD56uxYXiaCShiwQS3SZ7PqLq7eYeJppluP5rKnUFXoOgsH7cdhx45wTBXtX70dmSuxBHjrQ4GmlorkDm+3MvrhQdi1TnUg+WOXQLXjPhOOPx2IF23LB0WAjxKr8NzPGvwBPBqOAdVz70bX42j+tYdr1af0GCJ8O7VKJuHE4Tyl6dLzaINY6ZvXkmrTTy0LcrZO1Ti3X/3g8B1gc8WCGo/Q2PMYefX8C7GwrfJRZCc6hvTZM3uyT1ssNLz+VsOEy1Kw0+NId6Mc9QmxTdIeagJYidsDP3CpkT0Le56TzhDJICZf8dYfZbgliYGSfMMC/KLO1Xhl6ygC6pgg8xsGLbcXxmzLMS5oVQxsxCSIJapoarH7mwPX/DRkgGu1LmhVDK7Id4LyE9q6x8X1Ea0BKgBHOngnkhlDNnqVnZr0niEZpZSbcEs2rmhVDBnKUW8J7hWEdmbJla8FYVob6eI+jyC2fuHU0s11aIdxSBDjoIKxlHazEvhEpmQZhlUirWDMekh9aIJ2mmY2iJhYRFPeaFUM0cFAKLnIXwYbA9trWY6ry83rBTh3kh3K71C/PhsOeltei6h8D2pOACSbHMh8M5qsG8qPkji+nN4XyW6bHgVyW0kpZVH9lLO3zaMIXMdaGFW0xut9I9lt/RLmluD08U04H7TRJ60/5+f7qoxbyo/2OzrEQE/8gxPMcui7WJ4cAvvBYt3RWANIrr5wzzEtBMIil/BG0TDRpWeKMcqvzbphBryBzXVCbp2VlM+520nEuZl4EGiQx/Ms8EaCRRxXQd21JocY/S8GSJUMW0HXjTX9YPZnOIGovazIslnb4Hxs6SyRJV2PvGTfYonxT04jCQLGOJ9eMm+4BCcx251+vvZ8xcwbwktHBrxsSX+xqsbChRLx404347HvTjtr8qktsRmvbzF6xgXiwdrhYQmuZ5bH9JRlP8dz46rB13/HbctBSNrx1v1h92+j3eel0J82KVxNArwGbkQTMedePs4T7E1Tog79+cz4QlmRcr5bPZHLx95lV1415ZNw7C2OfcfDXzatAgbZDiFK34fWEx6/WHnZuc+arBvOqPCrcQiKQ/n3m3lidGs/nNzrDf40isDvPK0EyS82FnaW4gBl3wp6kW82Ggg0neB+564AtvNp0H3+A6RD3mw0H75u4PO8Of9OfTmbcoJl8sEAMO5ob/uzWZDw3NuHt9AB/2gXyGPG8R0S8WC89Ds1lv3u8Ph/vDm/1eEXF95qOA9oXaY2bsDIc3+/3+HEaP/bMPtMPOPtxTb4bKwmRd5iOCDgTLDHpzyCD90YH/uNnvz3uzYgsvy3yE0H4kXIAYZtNpLxjTGQimxu8swXzU0CuPZZgXL0fmxcuRefFyZF68HJkXL0fmxf8Bmfi8lUbMN/0AAAAASUVORK5CYII=';

  function dashboardHtml() {
    return '<!DOCTYPE html>\n' +
      '<html lang="zh-CN">\n' +
      '<head>\n' +
      '<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
      '<meta name="color-scheme" content="dark">\n' +
      '<meta name="theme-color" content="#06080d">\n' +
      '<meta name="apple-mobile-web-app-capable" content="yes">\n' +
      '<meta name="mobile-web-app-capable" content="yes">\n' +
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n' +
      '<meta name="apple-mobile-web-app-title" content="Surge Probe">\n' +
      '<meta name="format-detection" content="telephone=no">\n' +
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n' +
      '<link rel="icon" type="image/png" href="/icon.png">\n' +
      '<title>Surge Probe</title>\n' +
      '<style>\n' + PAGE_CSS + '\n</style>\n' +
      '</head>\n' +
      '<body>\n' + PAGE_BODY + '\n<script>\n' + PAGE_JS + '\n</script>\n</body>\n</html>';
  }

  var PAGE_CSS = [
    ':root{--bg:#06080d;--card:rgba(16,22,36,.82);--card2:rgba(24,32,50,.72);--line:rgba(125,160,210,.15);--line2:rgba(125,160,210,.28);--txt:#e9eef6;--mut:#8e9bb0;--dim:#63708a;--accent:#38bdf8;--good:#34d399;--warn:#fbbf24;--bad:#f87171;--r:16px}',
    '*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}',
    'html,body{margin:0;padding:0}',
    'body{min-height:100vh;min-height:100dvh;background:radial-gradient(120% 55% at 50% -10%,rgba(56,189,248,.17),transparent 62%),radial-gradient(90% 45% at 105% 108%,rgba(167,139,250,.11),transparent 58%),var(--bg);background-attachment:fixed;color:var(--txt);font:15px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",system-ui,sans-serif;-webkit-text-size-adjust:100%;font-variant-numeric:tabular-nums}',
    '#app{max-width:560px;margin:0 auto;padding:0 12px calc(26px + env(safe-area-inset-bottom))}',
    'header{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:9px;padding:calc(8px + env(safe-area-inset-top)) 14px 8px;margin:0 -12px 10px;background:rgba(6,8,13,.74);-webkit-backdrop-filter:saturate(170%) blur(18px);backdrop-filter:saturate(170%) blur(18px);border-bottom:1px solid var(--line)}',
    '.logo{width:30px;height:30px;flex:none;border-radius:9px;background:linear-gradient(145deg,#12203a,#0a1220);border:1px solid var(--line2);display:flex;align-items:center;justify-content:center}',
    '.logo svg{display:block}',
    '.brand{flex:1;min-width:0}',
    '.brand b{display:block;font-size:16px;letter-spacing:.2px;line-height:1.15}',
    '.brand small{display:block;color:var(--dim);font-size:10.5px;letter-spacing:.4px}',
    '.pill{display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid var(--line);white-space:nowrap}',
    '.pill::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}',
    '.pill.ok{color:#5eead4;border-color:rgba(52,211,153,.35);background:rgba(52,211,153,.09)}',
    '.pill.ok::before{background:#34d399;box-shadow:0 0 8px #34d399}',
    '.pill.cache{color:#fcd34d;border-color:rgba(251,191,36,.35);background:rgba(251,191,36,.08)}',
    '.iconbtn{width:36px;height:36px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:11px;border:1px solid var(--line);background:var(--card2);color:var(--txt);font-size:17px;padding:0}',
    'button{font:inherit;color:inherit;cursor:pointer}',
    'button:active{transform:scale(.97)}',
    '.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:12px;margin-bottom:10px;box-shadow:0 10px 30px rgba(0,0,0,.22)}',
    '.banner{margin-bottom:10px;padding:9px 11px;border-radius:12px;font-size:12.5px;color:#fde68a;background:rgba(251,191,36,.09);border:1px solid rgba(251,191,36,.3);line-height:1.45}',
    '.speed{display:grid;grid-template-columns:1fr 1fr;gap:10px}',
    '.spd-label{font-size:11px;color:var(--mut);letter-spacing:.3px}',
    '.spd-row{display:flex;align-items:baseline;gap:4px;margin-top:1px}',
    '.spd-val{font-size:27px;font-weight:700;letter-spacing:-.5px;line-height:1.1}',
    '.spd-unit{font-size:12px;color:var(--mut)}',
    '.spd.down .spd-val{color:#7dd3fc}',
    '.spd.up .spd-val{color:#c4b5fd}',
    'svg.spark{display:block;width:100%;height:46px;margin-top:8px}',
    '.spark-note{font-size:11px;color:var(--dim);margin-top:6px}',
    '.statrow{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px}',
    '.stat{background:var(--card);border:1px solid var(--line);border-radius:13px;padding:8px 10px}',
    '.stat b{display:block;font-size:18px;line-height:1.2}',
    '.stat span{font-size:10.5px;color:var(--mut)}',
    '.stat.bad b{color:var(--bad)}',
    '.stat.good b{color:var(--good)}',
    '.stat.warn b{color:var(--warn)}',
    '.sec-title{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 2px 8px;font-size:13px;font-weight:650;letter-spacing:.2px}',
    '.sec-title .sub{font-weight:400;font-size:11px;color:var(--dim)}',
    '.avoided-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}',
    '.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}',
    '.chip{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:3px 4px 3px 9px;border-radius:999px;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.32);color:#fde68a;font-size:12px}',
    '.chip-name{max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.chip-x{border:0;background:transparent;color:#fde68a;width:24px;height:24px;font-size:16px;line-height:1;border-radius:50%;padding:0}',
    '.muted{color:var(--dim);font-size:12px}',
    '.select-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}',
    'select,input{font:inherit;color:var(--txt);background:rgba(8,12,22,.85);border:1px solid var(--line2);border-radius:11px;padding:8px 10px;min-height:38px;width:100%;outline:none}',
    'select{appearance:none;-webkit-appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--mut) 50%),linear-gradient(135deg,var(--mut) 50%,transparent 50%);background-position:calc(100% - 16px) 16px,calc(100% - 11px) 16px;background-size:5px 5px,5px 5px;background-repeat:no-repeat;padding-right:30px}',
    '.tgchips{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 10px}',
    '.tgchip{padding:5px 10px;border-radius:999px;border:1px solid var(--line2);background:transparent;color:var(--mut);font-size:12px}',
    '.tgchip[aria-pressed="true"]{background:rgba(56,189,248,.14);border-color:rgba(56,189,248,.55);color:#bae6fd;font-weight:600}',
    '.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:42px;padding:0 14px;border-radius:12px;border:1px solid var(--line2);background:var(--card2);font-weight:600;font-size:14px}',
    '.btn.primary{flex:1;background:linear-gradient(135deg,#0ea5e9,#38bdf8 55%,#818cf8);border-color:transparent;color:#04121f;font-weight:700;box-shadow:0 8px 22px rgba(56,189,248,.22)}',
    '.btn.ghost{background:transparent;color:var(--mut);border-color:var(--line)}',
    '.btn.small{min-height:36px;font-size:13px;padding:0 12px;margin:2px auto 0;display:flex}',
    '.btn.tiny{min-height:32px;font-size:12px;padding:0 10px;border-radius:9px}',
    '.btn[disabled]{opacity:.5}',
    '.cta-row{display:flex;gap:8px;align-items:stretch;margin-bottom:8px}',
    '.prog{font-size:12px;color:#7dd3fc;margin:2px 0 8px}',
    '.summary{font-size:12px;color:var(--mut);line-height:1.5;padding:8px 10px;border-radius:11px;background:rgba(8,12,22,.55);border:1px solid var(--line);margin-bottom:8px}',
    '.nodes{display:flex;flex-direction:column;gap:6px}',
    '.node{display:flex;align-items:center;gap:8px;padding:8px 8px 8px 10px;border-radius:13px;background:var(--card2);border:1px solid var(--line)}',
    '.node.avoided{border-color:rgba(251,191,36,.28)}',
    '.ndot{width:8px;height:8px;border-radius:50%;flex:none;background:#475569}',
    '.ndot.ok{background:var(--good);box-shadow:0 0 8px rgba(52,211,153,.65)}',
    '.ndot.bad{background:var(--bad);box-shadow:0 0 8px rgba(248,113,113,.6)}',
    '.ndot.warn{background:var(--warn);box-shadow:0 0 8px rgba(251,191,36,.55)}',
    '.nmain{flex:1;min-width:0;cursor:pointer}',
    '.nname{display:flex;align-items:center;gap:5px;font-size:13.5px;font-weight:600;min-width:0}',
    '.ntxt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
    '.tag{flex:none;font-size:9.5px;font-weight:700;padding:1px 5px;border-radius:5px;letter-spacing:.2px}',
    '.tag.cur{background:rgba(56,189,248,.16);color:#7dd3fc;border:1px solid rgba(56,189,248,.4)}',
    '.tag.avoid{background:rgba(251,191,36,.14);color:#fcd34d;border:1px solid rgba(251,191,36,.38)}',
    '.nsub{font-size:11px;color:var(--dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}',
    '.nsub.bad{color:#fca5a5}',
    '.nact{display:flex;gap:5px;flex:none}',
    '.mini{min-height:32px;padding:0 9px;border-radius:9px;font-size:12px;font-weight:600;border:1px solid var(--line2);background:transparent;color:var(--mut)}',
    '.mini.avoid{color:#fcd34d;border-color:rgba(251,191,36,.4);background:rgba(251,191,36,.07)}',
    '.mini.restore{color:#86efac;border-color:rgba(52,211,153,.38);background:rgba(52,211,153,.07)}',
    '.empty{padding:12px;border-radius:12px;border:1px dashed var(--line2);color:var(--dim);font-size:12.5px;text-align:center;line-height:1.55}',
    'details.settings summary{list-style:none;display:flex;align-items:center;justify-content:space-between;cursor:pointer;font-size:13.5px;font-weight:650}',
    'details.settings summary::-webkit-details-marker{display:none}',
    'details.settings summary::after{content:"＋";color:var(--mut);font-weight:400}',
    'details.settings[open] summary::after{content:"－"}',
    '.sf{margin-top:10px;display:flex;flex-direction:column;gap:9px}',
    '.sf label{display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--mut)}',
    '.sf label.sw{flex-direction:row;align-items:center;gap:8px;font-size:12.5px;color:var(--txt);padding-top:18px}',
    '.sf input[type=checkbox]{width:18px;height:18px;min-height:0;padding:0;accent-color:#38bdf8}',
    '.grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
    '.tgt-row{display:flex;flex-direction:column;gap:5px;padding:8px;border-radius:12px;background:rgba(8,12,22,.5);border:1px solid var(--line)}',
    '.trow2{display:grid;grid-template-columns:1.25fr .85fr .7fr auto;gap:5px;align-items:center}',
    '.trow2 .ti{min-height:34px;padding:6px 8px;font-size:12.5px}',
    '.tgt-row .ti{font-size:13px}',
    '.tdel{min-height:34px}',
    '.hint{font-size:11px;color:var(--dim);line-height:1.55;margin:0}',
    '.sbtns{display:flex;gap:8px}',
    '.sbtns .btn{flex:1}',
    '.foot{margin:14px 2px 0;text-align:center;color:var(--dim);font-size:10.5px;line-height:1.6}',
    '.toast{position:fixed;left:50%;bottom:calc(18px + env(safe-area-inset-bottom));transform:translate(-50%,14px);max-width:86%;padding:9px 14px;border-radius:999px;background:rgba(16,24,40,.96);border:1px solid var(--line2);font-size:12.5px;color:var(--txt);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;z-index:50;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;box-shadow:0 10px 30px rgba(0,0,0,.45)}',
    '.toast.show{opacity:1;transform:translate(-50%,0)}',
    '.toast.err{border-color:rgba(248,113,113,.55);color:#fecaca}'
  ].join('\n');

  var PAGE_BODY = [
    '<div id="app">',
    '  <header>',
    '    <div class="logo" aria-hidden="true">',
    '      <svg width="20" height="20" viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="8" stroke="#38bdf8" stroke-opacity=".45" stroke-width="1.2"/><circle cx="10" cy="10" r="4.6" stroke="#38bdf8" stroke-opacity=".75" stroke-width="1.2"/><path d="M10 10 L10 2.4" stroke="#a5f3fc" stroke-width="1.4" stroke-linecap="round"/><circle cx="10" cy="10" r="1.6" fill="#38bdf8"/><circle cx="13.4" cy="6.6" r="1.2" fill="#5eead4"/></svg>',
    '    </div>',
    '    <div class="brand"><b>Surge Probe</b><small>BLACK-PIT CHECK · <span id="updAt">--:--:--</span></small></div>',
    '    <span id="statusPill" class="pill cache"><span id="statusText">连接中</span></span>',
    '    <button id="btnRefresh" class="iconbtn" type="button" aria-label="刷新">⟳</button>',
    '  </header>',
    '',
    '  <div id="banner" class="banner" hidden></div>',
    '',
    '  <section class="card" aria-label="实时速度">',
    '    <div class="speed">',
    '      <div class="spd down"><div class="spd-label">↓ 下载</div><div class="spd-row"><span class="spd-val" id="downVal">0</span><span class="spd-unit" id="downUnit">B/s</span></div></div>',
    '      <div class="spd up"><div class="spd-label">↑ 上传</div><div class="spd-row"><span class="spd-val" id="upVal">0</span><span class="spd-unit" id="upUnit">B/s</span></div></div>',
    '    </div>',
    '    <svg id="spark" class="spark" viewBox="0 0 300 46" preserveAspectRatio="none" aria-hidden="true">',
    '      <defs><linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#38bdf8" stop-opacity=".28"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></linearGradient></defs>',
    '      <polygon id="sparkArea" fill="url(#gArea)" points=""></polygon>',
    '      <polyline id="sparkDown" fill="none" stroke="#38bdf8" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points=""></polyline>',
    '      <polyline id="sparkUp" fill="none" stroke="#a78bfa" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round" stroke-opacity=".85" points=""></polyline>',
    '    </svg>',
    '    <div id="sparkNote" class="spark-note" hidden></div>',
    '  </section>',
    '',
    '  <div class="statrow">',
    '    <div class="stat warn"><b id="statAvoid">–</b><span>已避让节点</span></div>',
    '    <div class="stat"><b id="statNodes">–</b><span>上次检测节点</span></div>',
    '    <div class="stat" id="statBadBox"><b id="statBad">–</b><span>异常节点</span></div>',
    '  </div>',
    '',
    '  <section class="card">',
    '    <div class="avoided-head"><div class="sec-title" style="margin:0"><span>临时避让</span><span class="sub">重启 Surge 后自动解除</span></div><button id="btnClearAvoid" class="btn ghost tiny" type="button" hidden>全部恢复</button></div>',
    '    <div id="avoidedBox" class="chips"><span class="muted">加载中…</span></div>',
    '  </section>',
    '',
    '  <section class="card" aria-label="黑洞检测">',
    '    <div class="sec-title"><span>黑洞检测</span><span class="sub">空响应 · 超时 · 状态/内容不符 → 异常</span></div>',
    '    <div class="select-row"><select id="groupSel" aria-label="策略组"></select></div>',
    '    <div id="tgtChips" class="tgchips"></div>',
    '    <div class="cta-row">',
    '      <button id="btnCheck" class="btn primary" type="button">开始检测</button>',
    '      <button id="btnCheckCur" class="btn ghost" type="button" hidden>测当前</button>',
    '    </div>',
    '    <div id="prog" class="prog" hidden></div>',
    '    <div id="summary" class="summary">加载中…</div>',
    '    <div id="nodes" class="nodes"></div>',
    '    <p class="hint" style="margin-top:9px">点节点行可单独检测。避让是 Surge 6 的「临时避让」：只影响 smart / url-test / fallback / load-balance 等自动组；select 组、固定规则会忽略它，重启 Surge 后自动清除。</p>',
    '  </section>',
    '',
    '  <details class="card settings" id="settingsCard">',
    '    <summary>设置与自定义目标</summary>',
    '    <div class="sf">',
    '      <div>',
    '        <div class="sec-title" style="margin-bottom:6px"><span>检测目标</span><span class="sub">1–6 个</span></div>',
    '        <div id="tgtEditor" class="sf"></div>',
    '        <button id="btnAddTarget" class="btn ghost tiny" type="button" style="margin-top:6px">＋ 添加目标</button>',
    '      </div>',
    '      <div class="grid2">',
    '        <label>单次超时（秒）<input id="cfgTimeout" type="number" inputmode="numeric" min="1" max="10" step="1"></label>',
    '        <label>最多检测节点<input id="cfgMaxNodes" type="number" inputmode="numeric" min="1" max="24" step="1"></label>',
    '      </div>',
    '      <label>策略组筛选（选填，多个用 | 分隔）<input id="cfgGroups" type="text" placeholder="如 香港|美国，留空显示全部" autocapitalize="off" autocorrect="off"></label>',
    '      <div class="grid2">',
    '        <label class="sw"><input id="cfgAuto" type="checkbox"> 后台自动巡检</label>',
    '        <label>最小间隔（分钟）<input id="cfgInterval" type="number" inputmode="numeric" min="5" max="1440" step="1"></label>',
    '      </div>',
    '      <p class="hint">自动巡检由每小时 cron 与 network-changed 事件触发：开启后、距上次检测超过最小间隔时，按上一次的检测范围（最多 8 个节点）探测第一个目标。保存后覆盖模块参数里的同名设置；「恢复默认」清空面板保存的设置，回到模块参数 / 内置默认。</p>',
    '      <div class="sbtns"><button id="btnSaveCfg" class="btn primary" type="button">保存设置</button><button id="btnResetCfg" class="btn ghost" type="button">恢复默认</button></div>',
    '    </div>',
    '  </details>',
    '',
    '  <div class="foot">Surge Probe v' + VERSION + ' · 仅本机 · 不监听端口 · 不向外部发送数据</div>',
    '</div>',
    '<div id="toast" class="toast" role="status"></div>'
  ].join('\n');

  // 浏览器端脚本（拼接成字符串：不使用模板字符串，避免与外层冲突）
  var PAGE_JS = [
    '(function () {',
    "  'use strict';",
    "  var $ = function (id) { return document.getElementById(id); };",
    '  var state = null;',
    "  var curGroup = '';",
    '  var selTargets = [];',
    '  var busy = false;',
    "  var lastGroupsKey = '';",
    "  var lastTargetsKey = '';",
    '  var toastTimer = 0;',
    '  var shown = 60;',
    '  var pendingFocus = false;',
    "  var VERDICT = { ok: '正常', empty: '空响应', status: '状态异常', content: '内容不符', timeout: '超时', error: '连接失败' };",
    '',
    '  function api(path, body) {',
    "    var opt = { method: body ? 'POST' : 'GET', headers: { 'X-Surge-Probe': '1' }, cache: 'no-store' };",
    "    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }",
    '    return fetch(path, opt).then(function (r) {',
    '      return r.text().then(function (t) {',
    '        var j = null;',
    '        try { j = JSON.parse(t); } catch (e) {}',
    "        if (j && typeof j === 'object') return j;",
    "        return { ok: false, error: '响应解析失败（HTTP ' + r.status + '）' };",
    '      });',
    '    });',
    '  }',
    '  function toast(text, isErr) {',
    "    var el = $('toast');",
    '    el.textContent = text;',
    "    el.className = 'toast show' + (isErr ? ' err' : '');",
    '    if (toastTimer) clearTimeout(toastTimer);',
    "    toastTimer = setTimeout(function () { el.className = 'toast'; }, 3600);",
    '  }',
    '  function pad2(n) { return n < 10 ? \'0\' + n : \'\' + n; }',
    '  function clock(ts) { var d = new Date(ts); return pad2(d.getHours()) + \':\' + pad2(d.getMinutes()); }',
    '  function clockSec(ts) { var d = new Date(ts); return pad2(d.getHours()) + \':\' + pad2(d.getMinutes()) + \':\' + pad2(d.getSeconds()); }',
    '  function fmtRate(n) {',
    '    if (!isFinite(n) || n < 0) n = 0;',
    "    if (n < 1024) return [String(Math.round(n)), 'B/s'];",
    "    var units = ['KB/s', 'MB/s', 'GB/s']; var i = -1;",
    '    do { n = n / 1024; i++; } while (n >= 1024 && i < units.length - 1);',
    "    return [n >= 100 ? n.toFixed(0) : n.toFixed(n >= 10 ? 1 : 2), units[i]];",
    '  }',
    '  function fmtBytes(n) {',
    '    if (!isFinite(n) || n < 0) n = 0;',
    "    if (n < 1024) return Math.round(n) + ' B';",
    "    var units = ['KB', 'MB', 'GB']; var i = -1;",
    '    do { n = n / 1024; i++; } while (n >= 1024 && i < units.length - 1);',
    "    return (n >= 100 ? n.toFixed(0) : n.toFixed(1)) + ' ' + units[i];",
    '  }',
    '  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }',
    '  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }',
    '  function getGroup(name) {',
    '    var gs = (state && state.groups) || [];',
    '    for (var i = 0; i < gs.length; i++) if (gs[i].name === name) return gs[i];',
    '    return null;',
    '  }',
    '  function setPill(ok, text) {',
    "    var p = $('statusPill');",
    "    p.className = 'pill ' + (ok ? 'ok' : 'cache');",
    "    $('statusText').textContent = text;",
    '  }',
    '  function setBanner(msg) {',
    "    var b = $('banner');",
    '    if (!msg) { b.hidden = true; return; }',
    '    b.hidden = false;',
    '    b.textContent = msg;',
    '  }',
    '  function loadState() {',
    "    var q = '/api/state';",
    "    if (curGroup) q += '?focus=' + encodeURIComponent(curGroup);",
    '    return api(q).then(function (st) {',
    "      if (!st || typeof st !== 'object') return;",
    '      applyState(st);',
    '    }).catch(function () {',
    "      setPill(false, '离线');",
    "      setBanner('无法连接到 Surge Probe 本地接口。请确认 Surge 正在运行且模块已启用。');",
    '    });',
    '  }',
    '  function applyState(st) {',
    '    state = st;',
    '    var prevGroup = curGroup;',
    '    var cfg = st.config || {};',
    '    var targets = cfg.targets || [];',
    "    var tk = '';",
    '    for (var i = 0; i < targets.length; i++) tk += targets[i].id + \'|\' + targets[i].name + \'|\' + targets[i].url + \'|\' + (targets[i].expectStatus || []).join(\',\') + \'|\' + targets[i].minBytes + \'~\';',
    '    if (tk !== lastTargetsKey) {',
    '      lastTargetsKey = tk;',
    '      var ids = [];',
    '      for (var j = 0; j < targets.length; j++) ids.push(targets[j].id);',
    '      selTargets = selTargets.filter(function (id) { return ids.indexOf(id) >= 0; });',
    '      if (!selTargets.length && ids.length) selTargets = [ids[0]];',
    '      renderTargetChips();',
    '    }',
    '    var gs = st.groups || [];',
    "    var gk = '';",
    "    for (var k = 0; k < gs.length; k++) gk += gs[k].name + '|' + gs[k].totalNodes + '|' + (gs[k].selected || '') + '|' + (gs[k].expanded ? '1' : '0') + '~';",
    '    var groupChanged = false;',
    '    if (gk !== lastGroupsKey) {',
    '      lastGroupsKey = gk;',
    '      if (!curGroup || !getGroup(curGroup)) {',
    "        var saved = '';",
    "        try { saved = localStorage.getItem('surgeProbe.group') || ''; } catch (e) {}",
    '        var pick = null;',
    '        for (var a = 0; a < gs.length && !pick; a++) if (gs[a].name === saved) pick = gs[a];',
    '        for (var b = 0; b < gs.length && !pick; b++) if (gs[b].totalNodes > 0 && !gs[b].expanded) pick = gs[b];',
    '        for (var c = 0; c < gs.length && !pick; c++) if (gs[c].totalNodes > 0) pick = gs[c];',
    '        if (!pick && gs.length) pick = gs[0];',
    "        curGroup = pick ? pick.name : '';",
    '      }',
    '      renderGroupSelect();',
    '      groupChanged = curGroup !== prevGroup;',
    '    }',
    "    setPill(!!st.ok, st.ok ? '已连接' : '缓存');",
    "    if (st.ok) setBanner('');",
    "    else setBanner('Surge API 暂无响应' + (st.error ? '：' + st.error : '') + '，显示上次缓存的数据。');",
    "    $('updAt').textContent = st.ts ? clockSec(st.ts) : '';",
    '    renderSpeed();',
    '    renderAvoided();',
    '    renderNodes();',
    '    renderSummary();',
    '    renderStats();',
    '    if (groupChanged && !pendingFocus) { pendingFocus = true; setTimeout(function () { pendingFocus = false; loadState(); }, 30); }',
    '  }',
    '  function renderStats() {',
    "    var av = (state && state.avoided) || [];",
    "    $('statAvoid').textContent = String(av.length);",
    "    var snap = state && state.snapshot;",
    "    var s = snap && snap.summary;",
    "    $('statNodes').textContent = s ? String(s.nodes) : '–';",
    "    $('statBad').textContent = s ? String(s.badNodes) : '–';",
    "    $('statBadBox').className = 'stat' + (s && s.badNodes > 0 ? ' bad' : (s ? ' good' : ''));",
    "    $('statAvoid').parentNode.className = 'stat' + (av.length ? ' warn' : '');",
    '  }',
    '  function renderSpeed() {',
    '    var sp = (state && state.speed) || {};',
    '    var d = fmtRate(sp.down || 0), u = fmtRate(sp.up || 0);',
    "    $('downVal').textContent = d[0]; $('downUnit').textContent = d[1];",
    "    $('upVal').textContent = u[0]; $('upUnit').textContent = u[1];",
    "    var svg = $('spark');",
    "    var note = $('sparkNote');",
    '    var h = sp.history;',
    '    if (h && h.down && h.down.length > 1) {',
    '      note.hidden = true; svg.hidden = false;',
    '      var W = 300, H = 46;',
    '      var max = 1;',
    '      for (var i = 0; i < h.down.length; i++) if (h.down[i] > max) max = h.down[i];',
    '      for (var j = 0; j < h.up.length; j++) if (h.up[j] > max) max = h.up[j];',
    '      function pts(arr) {',
    '        var out = [];',
    '        for (var i = 0; i < arr.length; i++) {',
    '          var x = (i / (arr.length - 1)) * W;',
    '          var y = H - 3 - (Math.max(0, arr[i]) / max) * (H - 6);',
    "          out.push(x.toFixed(1) + ',' + y.toFixed(1));",
    '        }',
    "        return out.join(' ');",
    '      }',
    '      var upArr = h.up.slice(0, h.down.length);',
    "      $('sparkDown').setAttribute('points', pts(h.down));",
    "      $('sparkUp').setAttribute('points', pts(upArr));",
    "      $('sparkArea').setAttribute('points', '0,' + H + ' ' + pts(h.down) + ' ' + W + ',' + H);",
    '    } else {',
    '      note.hidden = false; svg.hidden = true;',
    "      note.textContent = '速度曲线需要 Surge iOS 6.1+（当前显示瞬时速度）';",
    '    }',
    '  }',
    '  function renderAvoided() {',
    "    var box = $('avoidedBox'); clear(box);",
    '    var list = (state && state.avoided) || [];',
    "    var clearBtn = $('btnClearAvoid');",
    '    if (state && state.avoidSupported === false) {',
    "      box.appendChild(el('span', 'muted', '暂无避让数据（临时避让需要 Surge iOS 6.0+）'));",
    '      clearBtn.hidden = true;',
    '      return;',
    '    }',
    '    if (!list.length) {',
    "      box.appendChild(el('span', 'muted', '没有避让任何节点'));",
    '      clearBtn.hidden = true;',
    '      return;',
    '    }',
    '    clearBtn.hidden = false;',
    '    for (var i = 0; i < list.length; i++) {',
    '      (function (name) {',
    "        var chip = el('span', 'chip');",
    "        chip.appendChild(el('span', 'chip-name', name));",
    "        var x = el('button', 'chip-x', '×');",
    "        x.type = 'button';",
    "        x.setAttribute('aria-label', '恢复 ' + name);",
    "        x.addEventListener('click', function () { var m = findMember(name); doAvoid(name, false, m && m.policy && m.policy !== name ? m.policy : ''); });",
    '        chip.appendChild(x);',
    '        box.appendChild(chip);',
    '      })(list[i]);',
    '    }',
    '  }',
    '  function renderGroupSelect() {',
    "    var sel = $('groupSel'); clear(sel);",
    '    var gs = (state && state.groups) || [];',
    '    for (var i = 0; i < gs.length; i++) {',
    "      var o = el('option', '', gs[i].name + (gs[i].totalNodes ? '（' + gs[i].totalNodes + '）' : ''));",
    '      o.value = gs[i].name;',
    '      sel.appendChild(o);',
    '    }',
    '    if (curGroup) sel.value = curGroup;',
    '  }',
    '  function renderTargetChips() {',
    "    var box = $('tgtChips'); clear(box);",
    '    var tg = (state && state.config && state.config.targets) || [];',
    '    for (var i = 0; i < tg.length; i++) {',
    '      (function (t) {',
    "        var b = el('button', 'tgchip', t.name);",
    "        b.type = 'button';",
    '        var on = selTargets.indexOf(t.id) >= 0;',
    "        b.setAttribute('aria-pressed', on ? 'true' : 'false');",
    "        b.addEventListener('click', function () {",
    '          var idx = selTargets.indexOf(t.id);',
    '          if (idx >= 0) { if (selTargets.length > 1) selTargets.splice(idx, 1); }',
    '          else selTargets.push(t.id);',
    '          renderTargetChips();',
    '        });',
    '        box.appendChild(b);',
    '      })(tg[i]);',
    '    }',
    '  }',
    '  function renderSummary() {',
    "    var box = $('summary');",
    '    var snap = state && state.snapshot;',
    "    if (!snap) { box.textContent = '还没有检测记录。选好目标和节点后点「开始检测」。'; return; }",
    '    var s = snap.summary || {};',
    "    var auto = snap.source === 'auto' || snap.source === 'cron' || snap.source === 'event';",
    '    var scope = snap.scope || {};',
    "    var stxt = '';",
    "    if (scope.type === 'single') stxt = '单节点';",
    "    else if (scope.type === 'list') stxt = '指定节点';",
    "    else stxt = (scope.group || '策略组') + ' ' + (scope.tested || 0) + '/' + (scope.total || 0);",
    "    if (scope.truncated) stxt += '（超出上限已截取）';",
    '    var tn = [];',
    '    (snap.targets || []).forEach(function (t) { tn.push(t.name); });',
    "    var head = '上次检测 ' + clockSec(snap.ts) + ' · ' + (auto ? '自动' : '手动') + ' · ' + stxt + ' · 目标 ' + tn.join(' + ');",
    "    var tail = s.badNodes > 0 ? ('正常 ' + s.okNodes + ' · 异常 ' + s.badNodes + '（共 ' + s.nodes + ' 个节点）') : ('全部正常（' + s.nodes + ' 个节点 / ' + s.probes + ' 次探测）');",
    "    box.textContent = head + ' — ' + tail;",
    '  }',
    '  function resultsByPolicy() {',
    '    var map = {};',
    '    var snap = state && state.snapshot;',
    '    if (!snap || !snap.results) return map;',
    '    for (var i = 0; i < snap.results.length; i++) {',
    '      var r = snap.results[i];',
    '      if (!r || !r.policy) continue;',
    '      if (!map[r.policy]) map[r.policy] = [];',
    '      if (r.verdict !== undefined) map[r.policy].push(r);',
    '    }',
    '    return map;',
    '  }',
    '  function worstResult(list) {',
    '    if (!list || !list.length) return null;',
    "    for (var i = 0; i < list.length; i++) if (list[i].verdict !== 'ok') return list[i];",
    '    return list[list.length - 1];',
    '  }',
    '  function renderNodes() {',
    "    var box = $('nodes'); clear(box);",
    '    var g = getGroup(curGroup);',
    "    var btnCur = $('btnCheckCur');",
    "    if (!state || !g) { box.appendChild(el('div', 'empty', '加载中…')); if (btnCur) btnCur.hidden = true; return; }",
    '    if (btnCur) btnCur.hidden = !(g.selectable && g.selected);',
    "    $('btnCheck').disabled = busy || !(g.members && g.members.length);",
    '    if (!g.members || !g.members.length) {',
    "      box.appendChild(el('div', 'empty', '这个策略组里没有可直接检测的节点（只包含策略组、DIRECT 或 REJECT）。请切换到包含具体节点的分组，例如地区节点组。'));",
    '      return;',
    '    }',
    '    var rmap = resultsByPolicy();',
    '    var avoided = {};',
    '    ((state && state.avoided) || []).forEach(function (n) { avoided[n] = true; });',
    '    var list = g.members;',
    '    var limit = Math.min(list.length, shown);',
    '    for (var i = 0; i < limit; i++) {',
    '      (function (m) {',
    '        var isAvoid = !!avoided[m.name];',
    '        var isCur = !!g.selected && g.selected === m.name;',
    '        var rs = rmap[m.name] || [];',
    '        var r = worstResult(rs);',
    "        var row = el('div', 'node' + (isAvoid ? ' avoided' : ''));",
    "        row.setAttribute('data-name', m.name);",
    "        row._policy = m.policy || m.name;",
    "        var dotCls = 'idle';",
    "        var subTxt = '未检测 · 点击这一行单独检测';",
    '        if (r) {',
    "          if (r.verdict === 'ok') dotCls = 'ok';",
    "          else if (r.verdict === 'error' || r.verdict === 'empty') dotCls = 'bad';",
    "          else dotCls = 'warn';",
    '          var vtxt = VERDICT[r.verdict] || r.verdict;',
    "          if (r.verdict === 'ok') subTxt = '正常 · ' + r.ms + ' ms · ' + fmtBytes(r.bytes);",
    "          else subTxt = vtxt + (r.reason ? ' · ' + r.reason : '') + ' · ' + r.ms + ' ms';",
    '          var multi = rs.length > 1 || !!(state.snapshot && state.snapshot.targets && state.snapshot.targets.length > 1);',
    "          if (multi && r.targetName) subTxt += ' · ' + r.targetName;",
    "          subTxt += ' · ' + clock(r.at || (state.snapshot && state.snapshot.ts) || Date.now());",
    '        }',
    "        var dot = el('div', 'ndot ' + dotCls);",
    "        var main = el('div', 'nmain');",
    "        main.setAttribute('data-act', 'probe');",
    "        var nm = el('div', 'nname');",
    "        nm.appendChild(el('span', 'ntxt', m.name));",
    "        if (isCur) nm.appendChild(el('span', 'tag cur', '当前'));",
    "        if (isAvoid) nm.appendChild(el('span', 'tag avoid', '已避让'));",
    "        var sub = el('div', 'nsub' + (r && r.verdict !== 'ok' ? ' bad' : ''), subTxt);",
    '        main.appendChild(nm); main.appendChild(sub);',
    "        var act = el('div', 'nact');",
    '        if (g.selectable && !isCur) {',
    "          var bs = el('button', 'mini', '切换'); bs.type = 'button'; bs.setAttribute('data-act', 'select'); act.appendChild(bs);",
    '        }',
    "        var ba = el('button', 'mini ' + (isAvoid ? 'restore' : 'avoid'), isAvoid ? '恢复' : '避让'); ba.type = 'button'; ba.setAttribute('data-act', 'avoid'); act.appendChild(ba);",
    '        row.appendChild(dot); row.appendChild(main); row.appendChild(act);',
    '        box.appendChild(row);',
    '      })(list[i]);',
    '    }',
    '    if (list.length > limit) {',
    "      var more = el('button', 'btn ghost small', '显示全部 ' + list.length + ' 个节点');",
    "      more.type = 'button';",
    "      more.addEventListener('click', function () { shown = 1000; renderNodes(); });",
    '      box.appendChild(more);',
    '    }',
    '  }',
    '  function onGroupChange() {',
    "    curGroup = $('groupSel').value;",
    '    shown = 60;',
    "    try { localStorage.setItem('surgeProbe.group', curGroup); } catch (e) {}",
    '    renderNodes(); renderSummary(); renderStats();',
    '    loadState();',
    '  }',
    '  function doCheck(policies) {',
    '    if (busy || !state) return;',
    '    busy = true;',
    '    var cfg = state.config || {};',
    '    var g = getGroup(curGroup);',
    '    var n = policies ? 1 : Math.min((g && g.totalNodes) || 1, cfg.maxNodes || 12, Math.floor(48 / Math.max(1, selTargets.length)));',
    '    var t = cfg.timeout || 4;',
    '    var est = Math.max(2, Math.ceil(n * Math.max(1, selTargets.length) * t / 5) + 1);',
    "    $('prog').hidden = false;",
    "    $('prog').textContent = '检测中：' + n + ' 个节点 × ' + selTargets.length + ' 个目标，最多约 ' + est + ' 秒…';",
    "    $('btnCheck').disabled = true;",
    "    $('btnCheckCur').disabled = true;",
    '    var body = { group: curGroup, targets: selTargets.slice() };',
    '    if (policies) body.policies = policies;',
    "    api('/api/check', body).then(function (r) {",
    "      busy = false; $('btnCheck').disabled = false; $('btnCheckCur').disabled = false; $('prog').hidden = true;",
    "      if (r && r.ok) { toast('检测完成'); loadState(); }",
    "      else toast('检测失败：' + ((r && r.error) || '未知错误'), true);",
    '    }).catch(function () {',
    "      busy = false; $('btnCheck').disabled = false; $('btnCheckCur').disabled = false; $('prog').hidden = true;",
    "      toast('检测请求失败', true);",
    '    });',
    '  }',
    '  function doAvoid(name, flag, identifier) {',
    '    if (busy) return;',
    '    busy = true;',
    "    var body = { policy_name: name, avoided: !!flag };",
    "    if (identifier && identifier !== name) body.identifier = identifier;",
    "    api('/api/avoid', body).then(function (r) {",
    '      busy = false;',
    '      if (r && r.ok) {',
    '        if (r.avoided && r.avoided.length !== undefined) state.avoided = r.avoided;',
    "        toast(flag ? '已避让：' + name : '已恢复：' + name);",
    '        renderAvoided(); renderStats(); renderNodes(); loadState();',
    "      } else toast('避让失败：' + ((r && r.error) || '未知错误'), true);",
    "    }).catch(function () { busy = false; toast('避让请求失败', true); });",
    '  }',
    '  function doClearAvoid() {',
    '    if (busy) return;',
    '    busy = true;',
    "    api('/api/avoid', { clear: true }).then(function (r) {",
    '      busy = false;',
    "      if (r && r.ok) { state.avoided = r.avoided || []; toast('已清除全部避让'); renderAvoided(); renderStats(); renderNodes(); loadState(); }",
    "      else toast('清除失败：' + ((r && r.error) || '未知错误'), true);",
    "    }).catch(function () { busy = false; toast('清除请求失败', true); });",
    '  }',
    '  function doSelect(name, identifier) {',
    '    if (busy) return;',
    '    busy = true;',
    "    var body = { group_name: curGroup, policy: name };",
    "    if (identifier && identifier !== name) body.identifier = identifier;",
    "    api('/api/select', body).then(function (r) {",
    '      busy = false;',
    "      if (r && r.ok) { toast('已切换到：' + name); loadState(); }",
    "      else toast('切换失败：' + ((r && r.error) || '未知错误'), true);",
    "    }).catch(function () { busy = false; toast('切换请求失败', true); });",
    '  }',
    '  function populateForm() {',
    '    if (!state || !state.config) return;',
    '    var cfg = state.config;',
    "    var box = $('tgtEditor'); clear(box);",
    '    (cfg.targets || []).forEach(function (t) { box.appendChild(targetRow(t)); });',
    "    $('cfgTimeout').value = cfg.timeout;",
    "    $('cfgMaxNodes').value = cfg.maxNodes;",
    "    $('cfgGroups').value = cfg.groups || '';",
    "    $('cfgAuto').checked = !!cfg.autoCheck;",
    "    $('cfgInterval').value = cfg.autoInterval;",
    '  }',
    '  function targetRow(t) {',
    "    var row = el('div', 'tgt-row');",
    "    var tn = el('input', 'ti tn'); tn.type = 'text'; tn.placeholder = '名称'; tn.value = t.name || ''; tn.maxLength = 40;",
    "    var tu = el('input', 'ti tu'); tu.type = 'url'; tu.placeholder = 'https://example.com/'; tu.value = t.url || ''; tu.setAttribute('autocapitalize', 'off'); tu.setAttribute('autocorrect', 'off'); tu.setAttribute('spellcheck', 'false'); tu.setAttribute('inputmode', 'url');",
    "    var row2 = el('div', 'trow2');",
    "    var tc = el('input', 'ti tc'); tc.type = 'text'; tc.placeholder = '必须包含文字（选填）'; tc.value = t.contains || ''; tc.maxLength = 80;",
    "    var ts = el('input', 'ti ts'); ts.type = 'text'; ts.placeholder = '状态码 200,204'; ts.value = (t.expectStatus || []).join(','); ts.setAttribute('inputmode', 'numeric');",
    "    var tb = el('input', 'ti tb'); tb.type = 'number'; tb.min = '0'; tb.placeholder = '最少字节'; tb.value = (t.minBytes === undefined || t.minBytes === null) ? '' : t.minBytes; tb.setAttribute('inputmode', 'numeric');",
    "    var del = el('button', 'btn ghost tiny tdel', '删除'); del.type = 'button';",
    "    del.addEventListener('click', function () { row.parentNode.removeChild(row); });",
    '    row2.appendChild(tc); row2.appendChild(ts); row2.appendChild(tb); row2.appendChild(del);',
    '    row.appendChild(tn); row.appendChild(tu); row.appendChild(row2);',
    '    return row;',
    '  }',
    '  function collectForm() {',
    "    var rows = $('tgtEditor').querySelectorAll('.tgt-row');",
    "    if (!rows.length) return { error: '至少保留一个检测目标' };",
    '    var targets = [];',
    '    for (var i = 0; i < rows.length; i++) {',
    '      var r = rows[i];',
    "      var name = r.querySelector('.tn').value.trim();",
    "      var url = r.querySelector('.tu').value.trim();",
    "      if (url.indexOf('http://') !== 0 && url.indexOf('https://') !== 0) return { error: '第 ' + (i + 1) + ' 个目标的地址需要以 http:// 或 https:// 开头' };",
    "      targets.push({ name: name, url: url, contains: r.querySelector('.tc').value, expectStatus: r.querySelector('.ts').value.trim(), minBytes: r.querySelector('.tb').value });",
    '    }',
    "    var timeout = parseInt($('cfgTimeout').value, 10);",
    "    var maxNodes = parseInt($('cfgMaxNodes').value, 10);",
    "    var interval = parseInt($('cfgInterval').value, 10);",
    "    if (!(timeout >= 1 && timeout <= 10)) return { error: '超时需在 1–10 秒之间' };",
    "    if (!(maxNodes >= 1 && maxNodes <= 24)) return { error: '最多检测节点需在 1–24 之间' };",
    "    if (!(interval >= 5 && interval <= 1440)) return { error: '自动巡检间隔需在 5–1440 分钟之间' };",
    "    return { targets: targets, timeout: timeout, maxNodes: maxNodes, groups: $('cfgGroups').value.trim(), autoCheck: $('cfgAuto').checked, autoInterval: interval };",
    '  }',
    '  function saveConfig() {',
    '    var c = collectForm();',
    "    if (c.error) { toast(c.error, true); return; }",
    "    $('btnSaveCfg').disabled = true;",
    "    api('/api/config', c).then(function (r) {",
    "      $('btnSaveCfg').disabled = false;",
    '      if (r && r.ok) {',
    "        toast('设置已保存');",
    '        if (state && r.config) { state.config = r.config; lastTargetsKey = \'\'; }',
    '        populateForm(); lastGroupsKey = \'\';',
    '        loadState();',
    "      } else toast('保存失败：' + ((r && r.error) || '未知错误'), true);",
    "    }).catch(function () { $('btnSaveCfg').disabled = false; toast('保存请求失败', true); });",
    '  }',
    '  function resetConfig() {',
    "    api('/api/config', { reset: true }).then(function (r) {",
    '      if (r && r.ok) {',
    "        toast('已恢复默认');",
    "        if (state && r.config) { state.config = r.config; lastTargetsKey = ''; }",
    "        populateForm(); lastGroupsKey = '';",
    '        loadState();',
    "      } else toast('恢复失败：' + ((r && r.error) || '未知错误'), true);",
    "    }).catch(function () { toast('恢复请求失败', true); });",
    '  }',
    '  function findMember(name) {',
    '    var g = getGroup(curGroup);',
    '    if (!g || !g.members) return null;',
    '    for (var i = 0; i < g.members.length; i++) if (g.members[i].name === name) return g.members[i];',
    '    return null;',
    '  }',
    '  function init() {',
    "    $('btnRefresh').addEventListener('click', function () { loadState(); toast('已刷新'); });",
    "    $('groupSel').addEventListener('change', onGroupChange);",
    "    $('btnCheck').addEventListener('click', function () { doCheck(null); });",
    "    $('btnCheckCur').addEventListener('click', function () {",
    '      var g = getGroup(curGroup);',
    '      if (g && g.selected) doCheck([g.selected]);',
    '    });',
    "    $('btnClearAvoid').addEventListener('click', doClearAvoid);",
    "    $('btnAddTarget').addEventListener('click', function () {",
    "      if ($('tgtEditor').children.length >= 6) { toast('最多 6 个目标', true); return; }",
    "      $('tgtEditor').appendChild(targetRow({ name: '', url: 'https://', contains: '', expectStatus: [], minBytes: 64 }));",
    '    });',
    "    $('btnSaveCfg').addEventListener('click', saveConfig);",
    "    $('btnResetCfg').addEventListener('click', resetConfig);",
    "    $('settingsCard').addEventListener('toggle', function () {",
    "      if ($('settingsCard').open) populateForm();",
    '    });',
    "    $('nodes').addEventListener('click', function (ev) {",
    '      var t = ev.target;',
    "      while (t && t !== this && !(t.getAttribute && t.getAttribute('data-act'))) t = t.parentNode;",
    '      if (!t || t === this) return;',
    "      var act = t.getAttribute('data-act');",
    '      var row = t.parentNode;',
    "      while (row && row !== this && !(row.getAttribute && row.getAttribute('data-name'))) row = row.parentNode;",
    '      if (!row || row === this) return;',
    "      var name = row.getAttribute('data-name');",
    "      var idf = row._policy || '';",
    "      if (act === 'probe') doCheck([name]);",
    "      else if (act === 'avoid') {",
    '        var cur = false;',
    '        ((state && state.avoided) || []).forEach(function (n) { if (n === name) cur = true; });',
    '        doAvoid(name, !cur, idf);',
    "      } else if (act === 'select') doSelect(name, idf);",
    '    });',
    '    loadState();',
    '    setInterval(function () {',
    "      if (!busy && document.visibilityState === 'visible') loadState();",
    '    }, 5000);',
    "    document.addEventListener('visibilitychange', function () {",
    "      if (document.visibilityState === 'visible' && !busy) loadState();",
    '    });',
    '  }',
    "  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();",
    '})();'
  ].join('\n');

  // ======================================================================
  // 入口分发
  // ======================================================================

  try {
    if (typeof $request !== 'undefined' && $request) {
      dashboardMode();
    } else if ((typeof $script !== 'undefined' && $script && ($script.type === 'cron' || $script.type === 'event')) || typeof $cronexp !== 'undefined' || typeof $event !== 'undefined') {
      backgroundMode();
    } else {
      panelMode();
    }
  } catch (e) {
    try {
      if (typeof $request !== 'undefined' && $request) {
        $done({ response: { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error: '内部错误：' + errText(e) }) } });
      } else if (typeof $input !== 'undefined' && $input && $input.purpose === 'panel') {
        $done({ title: 'Surge Probe', content: '脚本运行出错：' + errText(e), style: 'error' });
      } else {
        $done();
      }
    } catch (e2) {}
  }
})();
