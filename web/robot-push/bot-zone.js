/* BOT and its installed web app share the selected strategy section. */
(() => {
  const main = document.querySelector('main');
  if (!main || window.RadarBotZone) return;

  const sectionUrl = ss => {
    const url = new URL(window.location.href);
    if (ss) url.searchParams.set('zone', 'ss');
    else url.searchParams.delete('zone');
    return url;
  };
  const readSection = () => new URLSearchParams(location.search).get('zone') === 'ss';
  let ss = readSection();
  window.RadarBotZone = {isSS: () => ss};

  const bar = document.createElement('div');
  bar.className = 'bot-zones';
  bar.setAttribute('role', 'navigation');
  bar.setAttribute('aria-label', 'BOT 策略专区');
  const links = [false, true].map(spot => {
    const link = document.createElement('a');
    link.textContent = spot ? 'SS 现货专区' : '常规推送';
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (ss === spot) return;
      history.pushState(history.state, '', sectionUrl(spot));
      sync();
    });
    bar.append(link);
    return link;
  });

  function sync() {
    const previous = ss;
    ss = readSection();
    links.forEach((link, index) => {
      const spot = index === 1;
      link.href = sectionUrl(spot).href;
      if (ss === spot) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    if (ss !== previous) {
      // The read-only detail lives outside its card and survives DOM replacement on Back.
      document.querySelector('dialog.bp-dialog[open]')?.close();
      window.dispatchEvent(new Event('radar-bot-zone-change'));
    }
  }

  main.before(bar);
  sync();
  window.addEventListener('popstate', sync);
  if (ss) window.dispatchEvent(new Event('radar-bot-zone-change'));
})();
