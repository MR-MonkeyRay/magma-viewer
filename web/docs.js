// The API reference. The page reads without this script; it adds copy buttons and puts this site's own address and a
// real board into the samples, so a request can be pasted and run as it is.
(() => {
  'use strict';

  const SAMPLE_SITE = 'https://viewer.example.com';
  const SAMPLE_BOARD = 'b-0123456789abcdef';
  const $ = (sel) => document.querySelector(sel);
  const { t } = i18n;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');

  // ---------- samples ----------
  function fill(from, to) {
    document.querySelectorAll('.code pre code').forEach((n) => { n.textContent = n.textContent.replaceAll(from, to); });
  }
  fill(SAMPLE_SITE, location.origin);
  fetch('/api/v1/boards').then((r) => r.json()).then(({ items }) => {
    if (items.length) fill(SAMPLE_BOARD, items[0].id);
  }).catch(() => { /* the sample ID stays */ });

  // navigator.clipboard needs a secure context; plain-http deployments fall back to execCommand.
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { /* unsupported */ }
      ta.remove();
      return ok;
    }
  }

  let announceTimer = 0;
  function announce(msg) {
    const status = $('#status');
    status.textContent = '';
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => { status.textContent = msg; }, 60);
  }

  document.querySelectorAll('.code').forEach((figure) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'icon-btn';
    button.dataset.i18nTitle = button.dataset.i18nLabel = 'docs.copy';
    button.innerHTML = '<svg aria-hidden="true"><use href="#i-copy"/></svg>';
    let timer = 0;
    button.addEventListener('click', async () => {
      const code = figure.querySelector('code');
      const ok = await copyText(code.textContent);
      button.focus({ preventScroll: true });
      announce(t(ok ? 'docs.copied' : 'docs.copyFailed'));
      if (!ok) { getSelection().selectAllChildren(code); return; }
      button.classList.remove('done');
      if (!motion.matches) void button.offsetWidth;
      button.classList.add('done');
      button.querySelector('use').setAttribute('href', '#i-check');
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.classList.remove('done');
        button.querySelector('use').setAttribute('href', '#i-copy');
      }, 1500);
    });
    figure.querySelector('figcaption').append(button);
  });

  // ---------- navigation ----------
  const bar = $('#bar');
  const nav = $('#nav');
  const links = [...nav.querySelectorAll('a')];
  const sections = links.map((a) => $(a.getAttribute('href')));
  const indicator = document.createElement('i');
  indicator.className = 'docs-nav-indicator';
  indicator.setAttribute('aria-hidden', 'true');
  indicator.hidden = true;
  nav.prepend(indicator);

  let activeLink = null;
  let scrollLine = 100;
  let scrollRaf = 0;
  let measureRaf = 0;

  function placeIndicator(link, animate) {
    if (!link || !link.offsetWidth || !link.offsetHeight) return;
    indicator.classList.toggle('moving', animate && !indicator.hidden);
    indicator.style.left = `${link.offsetLeft}px`;
    indicator.style.top = `${link.offsetTop}px`;
    indicator.style.width = `${link.offsetWidth}px`;
    indicator.style.height = `${link.offsetHeight}px`;
    indicator.hidden = false;
    nav.classList.add('has-indicator');
  }
  // The bar is lower on narrow screens; the contents list sticks right below it.
  function measure() {
    document.documentElement.style.setProperty('--bar-h', bar.offsetHeight + 'px');
    scrollLine = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + 40;
    markSection(false);
    placeIndicator(activeLink, false);
  }
  function markSection(animate = true) {
    const scrolled = scrollY > 4;
    const i = sections.findLastIndex((s) => s.getBoundingClientRect().top <= scrollLine);
    const current = links[Math.max(i, 0)];
    if (current !== activeLink) {
      const left = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
      const top = current.offsetTop - (nav.clientHeight - current.offsetHeight) / 2;
      if (activeLink) activeLink.removeAttribute('aria-current');
      current.setAttribute('aria-current', 'true');
      activeLink = current;
      placeIndicator(current, animate);
      // Keep the current entry visible when the list scrolls sideways (phones) or vertically (short screens).
      nav.scrollTo({ left, top });
    }
    bar.classList.toggle('scrolled', scrolled);
  }
  addEventListener('scroll', () => {
    if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; markSection(true); });
  }, { passive: true });
  addEventListener('resize', () => {
    if (!measureRaf) measureRaf = requestAnimationFrame(() => { measureRaf = 0; measure(); });
  });
  if (typeof ResizeObserver === 'function') {
    let sized = false;
    new ResizeObserver(() => { if (sized) placeIndicator(activeLink, false); sized = true; }).observe(nav);
  }

  // ---------- theme, language and reduced motion ----------
  function stillMascots() {
    const sprite = $('#sprite');
    if (motion.matches) { sprite.pauseAnimations(); sprite.setCurrentTime(0); } else sprite.unpauseAnimations();
  }
  function renderTheme() {
    const style = getComputedStyle(document.documentElement);
    $('#theme use').setAttribute('href', style.colorScheme === 'dark' ? '#i-sun' : '#i-moon');
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = style.getPropertyValue('--board').trim(); });
  }
  function toggleTheme() {
    const apply = () => {
      const theme = getComputedStyle(document.documentElement).colorScheme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
      try { localStorage.setItem('mv.theme', theme); } catch (e) { /* private mode */ }
      renderTheme();
    };
    if (!document.startViewTransition || motion.matches) return apply();
    // Reveal the new theme as a circle growing from the toggle button, as the gallery and admin console do.
    const r = $('#theme').getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(apply).ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'cubic-bezier(.4, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' });
    }).catch(() => {});
  }
  function toggleLang() {
    i18n.set(i18n.lang === 'zh' ? 'en' : 'zh');
    i18n.apply();
    measure();
  }
  $('#theme').addEventListener('click', toggleTheme);
  $('#lang').addEventListener('click', toggleLang);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderTheme);
  motion.addEventListener('change', stillMascots);
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === 't') toggleTheme();
    else if (e.key.toLowerCase() === 'l') toggleLang();
  });

  i18n.apply();
  stillMascots();
  renderTheme();
  measure();
  // Reveal below-the-fold sections once on scroll; CSS handles :target, print and reduced-motion visibility.
  if (!motion.matches && typeof IntersectionObserver === 'function') {
    const vh = innerHeight;
    const pending = sections.filter((s) => s && s.getBoundingClientRect().top >= vh);
    if (pending.length) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (!e.isIntersecting) return;
          e.target.classList.add('docs-revealed');
          io.unobserve(e.target);
        });
      });
      pending.forEach((s) => { s.classList.add('docs-reveal'); io.observe(s); });
    }
  }
  document.fonts?.ready.then(() => placeIndicator(activeLink, false));
})();
