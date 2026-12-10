/* BOT and its installed web app share the selected strategy section. */
(() => {
  const main = document.querySelector('main');
  if (!main || window.RadarBotZone) return;

  const sections = new Map([['regular', '常规推送'], ['ss', 'SS 现货专区'], ['us-stocks', '美股专区']]);
  const sectionUrl = section => {
    const url = new URL(window.location.href);
    if (section !== 'regular') url.searchParams.set('zone', section);
    else url.searchParams.delete('zone');
    return url;
  };
  const readSection = () => {
    const name = new URLSearchParams(location.search).get('zone');
    return sections.has(name) ? name : 'regular';
  };
  let section = readSection();
  window.RadarBotZone = {current: () => section, isSS: () => section === 'ss'};

  const bar = document.createElement('div');
  bar.className = 'bot-zones';
  bar.setAttribute('role', 'navigation');
  bar.setAttribute('aria-label', 'BOT 策略专区');
  const links = new Map();
  for (const [name, label] of sections) {
    const link = document.createElement('a');
    link.textContent = label;
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (section === name) return;
      history.pushState(history.state, '', sectionUrl(name));
      sync();
    });
    bar.append(link);
    links.set(name, link);
  }

  function sync() {
    const previous = section;
    section = readSection();
    document.documentElement.dataset.botZone = section;
    links.forEach((link, name) => {
      link.href = sectionUrl(name).href;
      if (section === name) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (section !== previous) {
      // The read-only detail lives outside its card and survives DOM replacement on Back.
      document.querySelector('dialog.bp-dialog[open]')?.close();
      window.dispatchEvent(new Event('radar-bot-zone-change'));
    }
  }

  main.before(bar);
  sync();
  window.addEventListener('popstate', sync);
  if (section !== 'regular') window.dispatchEvent(new Event('radar-bot-zone-change'));
})();
