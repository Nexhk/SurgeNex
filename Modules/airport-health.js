// SurgeNex 机场健康面板
// 数据：Surge 策略组成员 + 测速结果，按地区汇总可用率与最低延迟
const REGIONS = ['香港节点','台湾节点','美国节点','狮城节点','日本节点','韩国节点'];
function done(title, content, style) {
  $done({ title: title, content: content, style: style || 'info', icon: 'heart.text.square.fill' });
}
$httpAPI('GET', '/v1/policy_groups', null, function (groups) {
  $httpAPI('GET', '/v1/policies/benchmark_results', null, function (bench) {
    try {
      let lines = [], totalOk = 0, totalAll = 0;
      for (const region of REGIONS) {
        const members = (groups && groups[region]) || [];
        let ok = 0, best = null, tested = 0;
        for (const m of members) {
          const b = bench && bench[m.lineHash];
          if (!b) continue;
          tested++;
          if (b.lastTestScoreInMS > 0) { ok++; if (best == null || b.lastTestScoreInMS < best) best = b.lastTestScoreInMS; }
        }
        totalOk += ok; totalAll += members.length;
        lines.push(region.replace('节点','') + '：' + ok + '/' + members.length + ' 可用' + (best != null ? '，最低 ' + Math.round(best) + 'ms' : ''));
      }
      const style = totalAll && totalOk / totalAll >= 0.6 ? 'good' : 'alert';
      done('机场健康 ' + totalOk + '/' + totalAll, lines.join('\n'), style);
    } catch (e) {
      done('机场健康', '读取失败：' + e, 'error');
    }
  });
});
