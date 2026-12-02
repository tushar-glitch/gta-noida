// HTML overlay: cash, objective, timer, big banners, prompts, speed and a rotating minimap.
export function createHud(world) {
  const $ = id => document.getElementById(id);
  const { half: H, roads, buildings, green, water } = world.data;
  const S = 0.35; // minimap pixels per metre
  const P = (x, z) => [(x + H) * S, (H - z) * S];

  // pre-render the whole map once
  const off = document.createElement('canvas');
  off.width = off.height = Math.ceil(H * 2 * S);
  const o = off.getContext('2d');
  const path = pts => { o.beginPath(); pts.forEach((p, i) => o[i ? 'lineTo' : 'moveTo'](...P(p[0], p[1]))); };
  o.fillStyle = '#3d423b'; o.fillRect(0, 0, off.width, off.height);
  o.fillStyle = '#4f7a4f'; green.forEach(p => { path(p); o.fill(); });
  o.fillStyle = '#4a90c2'; water.forEach(p => { path(p); o.fill(); });
  o.lineCap = o.lineJoin = 'round';
  for (const r of [...roads].sort((a, b) => a.w - b.w)) {
    o.strokeStyle = r.w >= 9 ? '#e6dfc3' : '#a9a9a9'; o.lineWidth = Math.max(2, r.w * S * 1.4);
    path(r.p); o.stroke();
  }
  o.fillStyle = '#6b6f7a'; buildings.forEach(b => { path(b.p); o.fill(); });

  const mm = $('minimap').getContext('2d');
  let bigTimer = 0, subTimer = 0;
  const flash = (el, text, ms, timer) => { el.textContent = text; el.style.opacity = 1; clearTimeout(timer); return setTimeout(() => (el.style.opacity = 0), ms); };

  return {
    isPaused: true,
    paused(p) { this.isPaused = p; $('overlay').style.display = p ? 'flex' : 'none'; },
    loaded() { $('loading').remove(); },
    objective(t) { $('objective').textContent = t || ''; },
    timer(s) {
      const el = $('timer');
      el.textContent = s == null ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
      el.classList.toggle('low', s != null && s < 10);
    },
    big(t, ms = 3000) { bigTimer = flash($('big'), t, ms, bigTimer); },
    sub(t, ms = 6000) { subTimer = flash($('sub'), t, ms, subTimer); },
    stars(n, flashing = false) {
      const el = $('stars');
      el.textContent = '★'.repeat(n) + '☆'.repeat(5 - n);
      el.style.display = n ? 'block' : 'none';
      el.classList.toggle('flash', flashing);
    },
    cash(n) { $('cash').textContent = '₹' + n.toLocaleString('en-IN'); },
    speed(kmh) { $('speed').textContent = kmh == null ? '' : `${Math.round(kmh)} km/h`; },
    prompt(t) { $('prompt').textContent = t || ''; },
    minimap(px, pz, yaw, heading, blips) {
      const R = 100;
      mm.save();
      mm.clearRect(0, 0, 200, 200);
      mm.beginPath(); mm.arc(R, R, R, 0, 7); mm.clip();
      mm.fillStyle = '#3d423b'; mm.fillRect(0, 0, 200, 200);
      mm.translate(R, R); mm.rotate(-yaw); // camera-forward is "up"
      const [cx, cy] = P(px, pz);
      mm.drawImage(off, -cx, -cy);
      for (const b of blips) {
        let x = (b.x - px) * S, y = -(b.z - pz) * S;
        const d = Math.hypot(x, y);
        if (d > R - 8) { x *= (R - 8) / d; y *= (R - 8) / d; } // pin to the edge when far
        mm.fillStyle = b.color; mm.strokeStyle = '#000'; mm.lineWidth = 2;
        mm.beginPath(); mm.arc(x, y, b.r || 6, 0, 7); mm.fill(); mm.stroke();
      }
      mm.rotate(heading);
      mm.fillStyle = '#fff'; mm.beginPath(); mm.moveTo(0, -8); mm.lineTo(6, 6); mm.lineTo(0, 3); mm.lineTo(-6, 6); mm.fill();
      mm.restore();
    },
  };
}
