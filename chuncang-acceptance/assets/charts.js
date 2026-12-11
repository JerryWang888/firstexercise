(function () {
  var style = getComputedStyle(document.documentElement);
  var ink = style.getPropertyValue('--ink').trim();
  var muted = style.getPropertyValue('--muted').trim();
  var rule = style.getPropertyValue('--rule').trim();
  var bg2 = style.getPropertyValue('--bg2').trim();
  var pass = style.getPropertyValue('--accent2').trim();
  var partial = style.getPropertyValue('--partial').trim();
  var fail = style.getPropertyValue('--fail').trim();
  var el = document.getElementById('chart-results');
  if (!el || typeof echarts === 'undefined') return;

  var chart = echarts.init(el, null, { renderer: 'svg' });
  chart.setOption({
    animation: false,
    color: [pass, partial, fail],
    tooltip: {
      trigger: 'item',
      appendToBody: true,
      backgroundColor: bg2,
      borderColor: rule,
      textStyle: { color: ink },
      formatter: '{b}<br/>{c} 项 · {d}%'
    },
    legend: {
      bottom: 0,
      left: 'center',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 22,
      textStyle: { color: muted, fontSize: 12 }
    },
    title: {
      text: '20',
      subtext: '验收项',
      left: 'center',
      top: '35%',
      textStyle: { color: ink, fontSize: 38, fontWeight: 700 },
      subtextStyle: { color: muted, fontSize: 13, lineHeight: 24 }
    },
    series: [{
      name: '验收结果',
      type: 'pie',
      radius: ['56%', '76%'],
      center: ['50%', '44%'],
      avoidLabelOverlap: true,
      label: { show: false },
      itemStyle: { borderColor: bg2, borderWidth: 4 },
      emphasis: { disabled: true },
      data: [
        { value: 9, name: '通过' },
        { value: 8, name: '部分通过' },
        { value: 3, name: '未通过' }
      ]
    }]
  });
  window.addEventListener('resize', function () { chart.resize(); });
})();
