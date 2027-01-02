// SurgeNex 倍率模式切换器
// 仅替换六个地区 Smart 组的 policy-priority；其他配置逐字保留。
// 依赖 Surge iOS 6.1+ / Mac 6.11+ 的 profiles/section API。
const GROUPS = ['香港节点', '美国节点', '日本节点', '台湾节点', '韩国节点', '狮城节点'];
const MODES = {
  '省流': {
    label: '省流',
    priority: "'0(\\.\\d{1,3})[xX×]:0.45';'[xX×]0(\\.\\d{1,3}):0.45';'\\| 0(\\.\\d{1,3}):0.45';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1.6';'[xX×]1(?![.\\d]):1.6';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:2.8';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:4';'(?<![.\\d])([1-9]\\d+)[xX×]:6'"
  },
  '均衡': {
    label: '均衡',
    priority: "'0(\\.\\d{1,3})[xX×]:0.7';'[xX×]0(\\.\\d{1,3}):0.7';'\\| 0(\\.\\d{1,3}):0.7';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1.3';'[xX×]1(?![.\\d]):1.3';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:2';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:3';'(?<![.\\d])([1-9]\\d+)[xX×]:5'"
  },
  '冲刺': {
    label: '冲刺',
    // All recognized倍率 classes get factor 1, so Smart latency/reliability scores decide.
    priority: "'0(\\.\\d{1,3})[xX×]:1';'[xX×]0(\\.\\d{1,3}):1';'\\| 0(\\.\\d{1,3}):1';'(?<![A-Za-z.\\d])1(\\.\\d{1,2})?[xX×]:1';'[xX×]1(?![.\\d]):1';'(?<![A-Za-z.\\d])2(\\.\\d{1,2})?[xX×]:1';'(?<![A-Za-z.\\d])[3-5](\\.\\d{1,2})?[xX×]:1';'(?<![.\\d])([1-9]\\d+)[xX×]:1'"
  }
};

function done(title, content, ok) {
  $notification.post('SurgeNex 倍率模式', title, content);
  $done();
}
function fail(message) { done('未切换', message, false); }
function api(method, path, body, callback) {
  try { $httpAPI(method, path, body || null, callback); }
  catch (error) { callback({ error: String(error && error.message || error) }); }
}
function parseGroupLines(content) {
  const lines = content.split(/\r?\n/);
  const found = {};
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^\s*([^#=]+?)\s*=\s*smart\s*,/i);
    if (!match) continue;
    const name = match[1].trim();
    if (GROUPS.indexOf(name) === -1) continue;
    if (found[name] !== undefined) throw new Error('策略组重复：' + name);
    found[name] = i;
  }
  const missing = GROUPS.filter(name => found[name] === undefined);
  if (missing.length) throw new Error('缺少 Smart 组：' + missing.join('、'));
  return { lines, found };
}

const requested = String($argument || '').trim();
const mode = MODES[requested];
if (!mode) { fail('模式参数无效：' + requested); }
else {
  api('GET', '/v1/profiles/section?name=' + encodeURIComponent('Proxy Group'), null, function (current) {
    if (!current || typeof current.content !== 'string' || current.error) {
      fail('无法读取 [Proxy Group]。请确认 Surge 版本并检查配置是否可编辑。');
      return;
    }
    if (!current.revision) {
      fail('Surge 未返回配置 revision，为避免覆盖并发修改，本次不写入。');
      return;
    }
    let parsed;
    try {
      parsed = parseGroupLines(current.content);
      for (const group of GROUPS) {
        const line = parsed.lines[parsed.found[group]];
        const matches = line.match(/policy-priority="[^"]*"/g) || [];
        if (matches.length !== 1) throw new Error(group + ' 的 policy-priority 不唯一或不存在');
        parsed.lines[parsed.found[group]] = line.replace(/policy-priority="[^"]*"/, 'policy-priority="' + mode.priority + '"');
      }
    } catch (error) {
      fail('安全检查未通过：' + String(error.message || error));
      return;
    }
    const updated = parsed.lines.join('\n');
    api('POST', '/v1/profiles/section', {
      name: 'Proxy Group',
      content: updated,
      revision: current.revision
    }, function (writeResult) {
      if (!writeResult || writeResult.error) {
        fail('Surge 拒绝写入：' + String(writeResult && writeResult.error || '未知错误') + '。原配置未确认变更。');
        return;
      }
      // 写入后再读回，只有六个组都符合目标才报告成功。
      api('GET', '/v1/profiles/section?name=' + encodeURIComponent('Proxy Group'), null, function (verify) {
        if (!verify || !verify.content || verify.error) {
          fail('写入请求已提交，但无法读回验证；请检查策略组配置。');
          return;
        }
        try {
          const check = parseGroupLines(verify.content);
          for (const group of GROUPS) {
            const line = check.lines[check.found[group]];
            if (line.indexOf('policy-priority="' + mode.priority + '"') === -1) {
              throw new Error(group + ' 未应用目标权重');
            }
          }
        } catch (error) {
          fail('写入后校验失败：' + String(error.message || error));
          return;
        }
        done('已切换到「' + mode.label + '」', '六个地区 Smart 组倍率权重已更新。可刷新 SurgeNex 面板查看。', true);
      });
    });
  });
}
