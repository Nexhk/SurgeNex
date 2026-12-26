// SurgeNex 订阅填入:把模块参数 url 写进主配置 [Proxy Group] 的 policy-path
const url = ($argument || '').trim();
if (!url || !/^https?:\/\//.test(url) || url.includes('example.com')) {
  $notification.post('SurgeNex 订阅', '未填写订阅地址', '在模块「编辑参数」的 url 中粘贴机场订阅链接');
  $done();
} else {
  $httpAPI('GET', '/v1/profiles/section?name=' + encodeURIComponent('Proxy Group'), null, (res) => {
    const content = (res && res.content) || '';
    if (!content) { $notification.post('SurgeNex 订阅', '读取配置失败', JSON.stringify(res).slice(0, 120)); $done(); return; }
    if (content.includes('policy-path=' + url)) { $done(); return; }
    const next = content.replace(/policy-path=[^,\s]+/, 'policy-path=' + url);
    if (next === content) { $notification.post('SurgeNex 订阅', '未找到 policy-path', '请确认使用 SurgeNex 主配置'); $done(); return; }
    $httpAPI('POST', '/v1/profiles/section', { name: 'Proxy Group', content: next, revision: res.revision }, (r2) => {
      if (r2 && !r2.error) $notification.post('SurgeNex 订阅', '订阅已写入', '节点将自动拉取');
      else $notification.post('SurgeNex 订阅', '写入失败', JSON.stringify(r2).slice(0, 120));
      $done();
    });
  });
}
