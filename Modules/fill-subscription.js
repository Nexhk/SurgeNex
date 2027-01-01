// SurgeNex 订阅填入:把模块参数「订阅地址」写进主配置 [Proxy Group] 的「我的节点」组 policy-path
// 安全约束:只改「我的节点」那一行、跳过注释、完整值比较、拒绝含空白/换行的地址
const url = ($argument || '').trim();
const isPanel = typeof $script !== 'undefined' && $script.name === 'SurgeNex订阅填入';
function finish(title, content, ok) {
  if (isPanel) {
    $done({ title: title, content: content, icon: ok ? 'checkmark.circle.fill' : 'exclamationmark.triangle.fill', 'icon-color': ok ? '#34C759' : '#FF9500' });
  } else {
    $done();
  }
}
if (!url || !/^https?:\/\/[^\s,]+$/.test(url) || url.includes('example.com') || url.includes('请粘贴')) {
  $notification.post('SurgeNex 订阅', '未填写订阅地址', '在模块「编辑参数」的订阅地址中粘贴机场订阅链接');
  finish('填入订阅', '点按写入订阅地址', false);
} else {
  $httpAPI('GET', '/v1/profiles/section?name=' + encodeURIComponent('Proxy Group'), null, (res) => {
    const content = (res && res.content) || '';
    if (!content) { $notification.post('SurgeNex 订阅', '读取配置失败', '请确认 SurgeNex 为当前配置'); finish('订阅填入', '读取配置失败', false); return; }
    if (!content.includes('# SURGENEX-SUBSCRIPTION-TARGET')) {
      $notification.post('SurgeNex 订阅', '当前配置不属于 SurgeNex', '已跳过自动填入');
      finish('订阅填入', '非 SurgeNex 配置', false); return;
    }
    const lines = content.split('\n');
    const idx = lines.findIndex((l) => /^\s*我的节点\s*=/.test(l) && l.includes('policy-path='));
    if (idx < 0) { $notification.post('SurgeNex 订阅', '未找到「我的节点」组', '请确认使用 SurgeNex 主配置'); finish('订阅填入', '未找到目标组', false); return; }
    const all = lines[idx].match(/policy-path=/g) || [];
    if (all.length !== 1) { $notification.post('SurgeNex 订阅', '目标组 policy-path 不唯一', '请手动检查「我的节点」'); finish('订阅填入', '参数不唯一', false); return; }
    const m = lines[idx].match(/policy-path=([^,\s]+)/);
    if (!m) { $notification.post('SurgeNex 订阅', '目标组 policy-path 为空', '请手动编辑「我的节点」'); finish('订阅填入', '地址为空', false); return; }
    if (m && m[1] === url) { finish('订阅已填入', '节点自动拉取中', true); return; }
    lines[idx] = lines[idx].replace(/policy-path=[^,\s]+/, () => 'policy-path=' + url);
    $httpAPI('POST', '/v1/profiles/section', { name: 'Proxy Group', content: lines.join('\n'), revision: res.revision }, (r2) => {
      if (r2 && !r2.error) { $notification.post('SurgeNex 订阅', '订阅已写入', '节点将自动拉取'); finish('订阅填入', '节点自动拉取中', true); }
      else { $notification.post('SurgeNex 订阅', '写入失败', '请重试或手动编辑「我的节点」'); finish('订阅填入', '写入失败', false); }
    });
  });
}
