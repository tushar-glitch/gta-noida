// Tiny synthesized audio (no sound files): engine hum, siren, horn, crash.
let ctx, eng, engGain, sirenGain, noise;

export function initAudio() {
  if (ctx) return ctx.resume();
  ctx = new AudioContext();
  eng = ctx.createOscillator(); eng.type = 'sawtooth';
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380;
  engGain = ctx.createGain(); engGain.gain.value = 0;
  eng.connect(lp).connect(engGain).connect(ctx.destination); eng.start();

  const siren = ctx.createOscillator(); siren.type = 'square'; siren.frequency.value = 850;
  const lfo = ctx.createOscillator(), lfoGain = ctx.createGain(); lfo.frequency.value = .9; lfoGain.gain.value = 280;
  lfo.connect(lfoGain).connect(siren.frequency);
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
  sirenGain = ctx.createGain(); sirenGain.gain.value = 0;
  siren.connect(f).connect(sirenGain).connect(ctx.destination); siren.start(); lfo.start();

  noise = ctx.createBuffer(1, ctx.sampleRate * .5, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
}

const at = (param, v) => ctx && param.setTargetAtTime(v, ctx.currentTime, .1);

export const sound = {
  engine(speed, on) {
    if (!ctx) return;
    at(engGain.gain, on ? .045 : 0);
    const s = Math.abs(speed), gear = Math.min(4, Math.floor(s / 12));
    at(eng.frequency, 38 + (s - gear * 12) * 5 + gear * 12);
  },
  siren(level) { if (ctx) at(sirenGain.gain, Math.max(0, Math.min(1, level)) * .04); },
  beep(freq, dur, vol) {
    if (!ctx || vol <= .001) return;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square'; o.frequency.value = freq; g.gain.value = vol;
    g.gain.setTargetAtTime(0, ctx.currentTime + dur * .7, .03);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + dur);
  },
  honk(vol = .03) { this.beep(415, .3, vol); this.beep(520, .3, vol * .8); },
  crash(strength) {
    if (!ctx) return;
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = noise; g.gain.value = Math.min(.35, strength * .015);
    s.connect(g).connect(ctx.destination); s.start();
  },
};
