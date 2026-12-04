/* ==========================================================================
   Holiday top bar (December only): a string of twinkling lights along the bottom of the top bar,
   light snowfall, a Santa hat on the signed-in avatar, a candy-cane Celebrate button and a red/green
   blinking Live dot. Turns itself on Dec 1 and off after Dec 31 (Pacific). ?holiday=on|off overrides.
   Motion is skipped for people who ask their device for reduced motion.
   ========================================================================== */
(function () {
  const forced = (new URLSearchParams(location.search).get('holiday') || '').toLowerCase();
  const m = Number(new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric' }));
  if (forced === 'off' || (forced !== 'on' && m !== 12)) return;
  const bar = document.querySelector('.topbar');
  if (!bar) return;
  document.documentElement.classList.add('holiday');
  const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Lights: a drooping wire with a bulb at each low point, redrawn to the bar's width.
  const COLORS = ['#ff3b3b', '#2ecc71', '#ffc93c', '#3aa0ff', '#ff6fd8'];
  const lights = document.createElement('div');
  lights.className = 'hol-lights';
  lights.setAttribute('aria-hidden', 'true');
  bar.appendChild(lights);
  function drawLights() {
    const w = bar.clientWidth, gap = 46, n = Math.ceil(w / gap) + 1;
    let wire = 'M0 2', bulbs = '';
    for (let i = 0; i < n; i++) {
      const x0 = i * gap, x1 = x0 + gap, mid = x0 + gap / 2;
      wire += ` Q${mid} 16 ${x1} 2`;
      const c = COLORS[i % COLORS.length];
      bulbs += `<g class="hol-bulb" style="--c:${c};animation-delay:${(i * 0.37) % 2.4}s"><rect x="${mid - 2.5}" y="7" width="5" height="4" rx="1" fill="#556"/><ellipse cx="${mid}" cy="16.5" rx="4.2" ry="6" fill="${c}"/></g>`;
    }
    lights.innerHTML = `<svg width="${w}" height="26" viewBox="0 0 ${w} 26"><path d="${wire}" class="hol-wire" fill="none"/>${bulbs}</svg>`;
  }
  // Redraw whenever the bar's width changes, including when the page appears after sign-in
  // (the dashboard starts hidden behind the sign-in screen, at zero width).
  let t, lastW = -1;
  const redraw = () => { const w = bar.clientWidth; if (w && w !== lastW) { lastW = w; drawLights(); } };
  redraw();
  if (window.ResizeObserver) new ResizeObserver(() => { clearTimeout(t); t = setTimeout(redraw, 80); }).observe(bar);
  else window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(redraw, 120); });

  // Snow: a few slow flakes drifting through the bar only.
  if (!still) {
    const snow = document.createElement('div');
    snow.className = 'hol-snow';
    snow.setAttribute('aria-hidden', 'true');
    snow.innerHTML = Array.from({ length: 26 }, (_, i) => {
      const left = (i * 37) % 100, size = 3 + (i % 4), dur = 7 + (i % 6) * 1.6, delay = -((i * 1.9) % 12), drift = (i % 2 ? 1 : -1) * (8 + (i % 5) * 4);
      return `<i style="left:${left}%;width:${size}px;height:${size}px;animation-duration:${dur}s;animation-delay:${delay}s;--drift:${drift}px"></i>`;
    }).join('');
    bar.prepend(snow);
    // …and through the dark blue banner under it.
    const hero = document.querySelector('.hero');
    if (hero) {
      const hs = document.createElement('div');
      hs.className = 'hol-snow hol-snow-hero';
      hs.setAttribute('aria-hidden', 'true');
      hs.innerHTML = Array.from({ length: 55 }, (_, i) => {
        const left = (i * 53 + 7) % 100, size = 3 + (i % 5), dur = 11 + (i % 7) * 1.8, delay = -((i * 2.3) % 20), drift = (i % 2 ? 1 : -1) * (14 + (i % 6) * 6);
        return `<i style="left:${left}%;width:${size}px;height:${size}px;opacity:${0.35 + (i % 4) * 0.15};animation-duration:${dur}s;animation-delay:${delay}s;--drift:${drift}px"></i>`;
      }).join('');
      hero.prepend(hs);
    }
  }

  // Holiday art on the left of the banner, mirroring Merlin on the right.
  const heroInner = document.querySelector('.hero-inner');
  if (heroInner && !document.querySelector('.hol-art')) {
    const art = document.createElement('img');
    art.className = 'hol-art';
    art.src = 'assets/holiday-collage.webp';
    art.alt = 'Happy holidays: a Christmas tree, a menorah, a kinara, gifts and a snow globe';
    art.width = 640; art.height = 487;
    heroInner.prepend(art);
  }

  // Celebrate: 🎉 → 🎄 (the label stays).
  const cb = document.getElementById('celebrateBtn');
  if (cb) cb.textContent = cb.textContent.replace('🎉', '🎄');
})();
