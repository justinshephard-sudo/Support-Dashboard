/* ==========================================================================
   New Year theme, the same one Apex uses (cs-platform dashboard/platform-newyear.js), sized for this banner:
   the new year's number with little fireworks, slow confetti in the blue header, Merlin in his New Year hat.
   Shows December 1 to January 15 (Pacific) and then turns itself off. ?newyear=on|off overrides.
   Nothing moves for people who ask their device for reduced motion.
   ========================================================================== */
(function () {
  const forced = (new URLSearchParams(location.search).get('newyear') || '').toLowerCase();
  const [m, d, y] = new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', year: 'numeric' }).split('/').map(Number);
  if (forced === 'off' || (forced !== 'on' && !(m === 12 || (m === 1 && d <= 15)))) return;
  const year = m === 12 ? y + 1 : y;
  // Merlin in his New Year top hat is the first look while the theme is on (js/boot.js cycles through the rest on click).
  window.NEW_YEAR_MERLIN = { src: 'assets/merlin-newyear.webp', alt: 'Merlin in a Happy New Year top hat and gold bow tie, raising a glass' };
  const merlin = document.querySelector('#heroMerlin img');
  if (merlin) { merlin.src = window.NEW_YEAR_MERLIN.src; merlin.alt = window.NEW_YEAR_MERLIN.alt; merlin.width = 560; merlin.height = 454; }
  const COLORS = ['#00e0d0', '#1e90ff', '#8f3bff', '#ffd23f', '#ffffff'];

  const css = document.createElement('style');
  css.textContent = `.hero{position:relative}.hero-inner{z-index:1}
    .ny-conf{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:0}
    .ny-conf i{position:absolute;top:-12px;border-radius:1.5px;opacity:.55;animation:nyFall linear infinite}
    @keyframes nyFall{to{transform:translate(var(--x),440px) rotate(var(--r))}}
    .ny-art{position:absolute;left:0;bottom:44px;width:250px;padding:0;border:0;background:none;cursor:pointer;z-index:2;transition:transform .2s}
    .ny-art:hover{transform:translateY(-3px)}.ny-art svg{display:block;width:100%;height:auto;overflow:visible}
    .ny-fw{transform-box:fill-box;transform-origin:center;animation:nyPop 3.6s ease-out infinite}
    @keyframes nyPop{0%{transform:scale(.1);opacity:0}12%{opacity:1}45%{transform:scale(1);opacity:.95}75%,100%{transform:scale(1.12);opacity:0}}
    .ny-bubble{position:absolute;left:50%;top:-4px;transform:translateX(-50%);white-space:nowrap;background:#fff;color:#233043;font:700 13px var(--font);border-radius:999px;padding:5px 12px;box-shadow:0 8px 20px rgba(0,0,0,.3)}
    @media(max-width:1180px){.ny-art{width:180px}}@media(max-width:900px){.ny-art{display:none}}
    @media(prefers-reduced-motion:reduce){.ny-conf{display:none}.ny-fw{animation:none}}`;
  document.head.appendChild(css);

  const hero = document.querySelector('.hero'), inner = document.querySelector('.hero-inner');
  if (!hero || !inner) return;
  const conf = document.createElement('div');
  conf.className = 'ny-conf'; conf.setAttribute('aria-hidden', 'true');
  conf.innerHTML = Array.from({ length: 34 }, (_, i) => `<i style="left:${(i * 53 + 7) % 100}%;width:${4 + (i % 3)}px;height:${7 + (i % 4) * 2}px;background:${COLORS[i % COLORS.length]};animation-duration:${10 + (i % 7) * 1.7}s;animation-delay:${-((i * 2.3) % 20)}s;--x:${(i % 2 ? 1 : -1) * (14 + (i % 6) * 7)}px;--r:${180 + (i % 5) * 120}deg"></i>`).join('');
  hero.prepend(conf);

  const firework = (cx, cy, r, color, delay) => `<g class="ny-fw" style="animation-delay:${delay}s" stroke="${color}" stroke-width="2.4" stroke-linecap="round">${Array.from({ length: 10 }, (_, i) => {
    const a = i * Math.PI / 5, p = (k) => `${(cx + Math.cos(a) * r * k).toFixed(1)}`, q = (k) => `${(cy + Math.sin(a) * r * k).toFixed(1)}`;
    return `<line x1="${p(0.45)}" y1="${q(0.45)}" x2="${p(1)}" y2="${q(1)}"/>`; }).join('')}</g>`;
  const art = document.createElement('button');
  art.type = 'button'; art.className = 'ny-art'; art.title = 'Happy New Year!'; art.setAttribute('aria-label', `Happy New Year ${year}`);
  art.innerHTML = `<svg viewBox="0 0 220 120" fill="none" aria-hidden="true"><defs><linearGradient id="nyG" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#9b4dff"/><stop offset=".5" stop-color="#2f9bff"/><stop offset="1" stop-color="#00e5d4"/></linearGradient></defs>
    ${firework(40, 28, 22, '#ffd23f', 0)}${firework(112, 20, 17, '#00e0d0', -1.3)}${firework(182, 30, 24, '#b07bff', -2.4)}
    <text x="110" y="108" text-anchor="middle" font-family="Barlow,Arial,sans-serif" font-weight="800" font-size="72" letter-spacing="-1" fill="url(#nyG)">${year}</text></svg>`;
  art.addEventListener('click', () => {
    art.querySelector('.ny-bubble')?.remove();
    const b = document.createElement('div'); b.className = 'ny-bubble'; b.textContent = 'Happy New Year! 🎆';
    art.appendChild(b); setTimeout(() => b.remove(), 2200);
    try { launchConfetti(); } catch (e) { /* not loaded yet */ }   // eslint-disable-line no-undef
  });
  inner.prepend(art);
})();
