// SurgeNex 机场健康面板（原型）
// 数据：Surge 策略组测速结果，按地区汇总可用率与最低延迟
const REGIONS = ['香港节点','台湾节点','美国节点','狮城节点','日本节点','韩国节点'];
function done(title, content, style) {
  $done({ title: title, content: content, style: style || 'info', icon: 'heart.text.square.fill' });
}
$httpAPI('GET', '/v1/policy_groups/test_results', null, function (res) {
  try {
    const data = (res && (res.results || res.test_results || res)) || {};
    let lines = [];
    let totalOk = 0, totalAll = 0;
    for (const region of REGIONS) {
      const g = data[region];
      if (!g) { lines.push(region + '：无测速数据'); continue; }
      const entries = Array.isArray(g) ? g : Object.keys(g).map(k => ({ name: k, value: g[k] }));
      let ok = 0, best = null;
      for (const e of entries) {
        const v = (e && (e.latency != null ? e.latency : e.value)) ;
        const ms = typeof v === 'number' ? v : (v && typeof v.latency === 'number' ? v.latency : null);
        if (ms != null && ms > 0) { ok++; if (best == null || ms < best) best = ms; }
      }
      totalOk += ok; totalAll += entries.length;
      lines.push(region + '：' + ok + '/' + entries.length + ' 可用' + (best != null ? '，最低 ' + Math.round(best) + 'ms' : ''));
    }
    const style = totalAll && totalOk / totalAll >= 0.7 ? 'good' : 'alert';
    done('机场健康 ' + totalOk + '/' + totalAll, lines.join('\n'), style);
  } catch (e) {
    done('机场健康', '读取测速结果失败：' + e, 'error');
  }
});
