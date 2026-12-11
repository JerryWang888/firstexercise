(() => {
  const panel = document.querySelector('.panel');
  if (!panel) return;
  const strip = document.createElement('div');
  strip.className = 'signal-strip';
  strip.innerHTML = '<div class="signal-head"><span class="signal-title">批价波谱</span><span class="signal-meta"></span></div><div class="signal-bars" aria-hidden="true"></div>';
  const panelIn = panel.querySelector('.panel-in');
  panel.insertBefore(strip, panelIn);
  const bars = strip.querySelector('.signal-bars');
  let signature = '';
  const render = () => {
    const path = document.querySelector('#panelBody .p-block svg path[stroke]');
    const titleNode = document.querySelector('#panelBody .p-title');
    const title = titleNode?.firstChild?.textContent?.trim() || '当前酒品';
    const range = document.querySelector('#panelBody .rng button.on')?.textContent || '30日';
    if (!path) return;
    const points = [];
    const re = /[ML]\s*([\d.]+)\s+([\d.]+)/g;
    let match;
    while ((match = re.exec(path.getAttribute('d') || ''))) points.push(Number(match[2]));
    if (points.length < 2) return;
    const nextSignature = title + range + points.join(',');
    if (nextSignature === signature) return;
    signature = nextSignature;
    const zh = document.documentElement.lang !== 'en';
    strip.querySelector('.signal-title').textContent = title + (zh ? ' · 批价波谱' : ' · Price spectrum');
    strip.querySelector('.signal-meta').textContent = range + (zh ? ' · 真实数据' : ' · REAL SERIES');
    bars.replaceChildren();
    const count = 36;
    for (let i = 0; i < count; i++) {
      const index = Math.round(i * (points.length - 1) / (count - 1));
      const y = points[index];
      const bar = document.createElement('i');
      bar.style.height = Math.max(10, Math.min(86, 92 - y * .82)) + '%';
      bars.appendChild(bar);
    }
  };
  new MutationObserver(render).observe(document.querySelector('#panelBody'), {childList:true,subtree:true,attributes:true});
  setTimeout(render, 100);
  setTimeout(render, 800);
})();

/* 左栏预警：把 P0/P1 提成独立等级标签，提高扫读醒目度（不改业务数据与交互） */
(() => {
  const list = document.querySelector('#sideAlerts');
  if (!list) return;
  const enhance = () => {
    list.querySelectorAll('.side-alert .m').forEach(meta => {
      if (meta.dataset.lv) return;
      const first = meta.firstChild;
      if (!first || first.nodeType !== 3) return;
      const match = first.nodeValue.match(/^\s*(P[012])(\s*·\s*)/);
      if (!match) return;
      const badge = document.createElement('b');
      badge.className = 'lv ' + match[1].toLowerCase();
      badge.textContent = match[1];
      first.nodeValue = ' ' + first.nodeValue.slice(match[0].length);
      meta.prepend(badge);
      meta.dataset.lv = '1';
    });
  };
  new MutationObserver(enhance).observe(list, {childList:true,subtree:true});
  enhance();
})();
