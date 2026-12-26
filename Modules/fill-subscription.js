// SurgeNex 订阅填入:把模块参数「订阅地址」写进主配置 [Proxy Group] 的 policy-path
const url = ($argument || '').trim();
const isPanel = typeof $script !== 'undefined' && $script.name === 'SurgeNex订阅填入';
function finish(title, content, ok) {
  if (isPanel) {
    $done({ title: title, content: content, icon: ok ? 'checkmark.circle.fill' : 'exclamationmark.triangle.fill', 'icon-color': ok ? '#34C759' : '#FF9500' });
  } else {
    $done();
  }
}
if (!url || !/^https?:\/\//.test(url) || url.includes('example.com') || url.includes('请粘贴')) {
  $notification.post('SurgeNex 订阅', '未填写订阅地址', '在模块「编辑参数」的订阅地址中粘贴机场订阅链接');
  finish('填入订阅', '点按写入订阅地址', false);
} else {
  $httpAPI('GET', '/v1/profiles/section?name=' + encodeURIComponent('Proxy Group'), null, (res) => {
    const content = (res && res.content) || '';
    if (!content) { $notification.post('SurgeNex 订阅', '读取配置失败', JSON.stringify(res).slice(0, 120)); finish('订阅填入', '读取配置失败', false); return; }
    if (content.includes('policy-path=' + url)) { finish('订阅已填入', '节点自动拉取中', true); return; }
    const next = content.replace(/policy-path=[^,\s]+/, () => 'policy-path=' + url);
    if (next === content) { $notification.post('SurgeNex 订阅', '未找到 policy-path', '请确认使用 SurgeNex 主配置'); finish('订阅填入', '未找到 policy-path', false); return; }
    $httpAPI('POST', '/v1/profiles/section', { name: 'Proxy Group', content: next, revision: res.revision }, (r2) => {
      if (r2 && !r2.error) { $notification.post('SurgeNex 订阅', '订阅已写入', '节点将自动拉取'); finish('订阅已填入', '节点自动拉取中', true); }
      else { $notification.post('SurgeNex 订阅', '写入失败', JSON.stringify(r2).slice(0, 120)); finish('订阅填入', '写入失败', false); }
    });
  });
}
