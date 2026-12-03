// Procedural Foley for the dowel launch film. No samples, no downloads:
// every cue is synthesized here and written as 48 kHz mono 16-bit WAV into public/sfx.
// Run: node scripts/make-sfx.mjs
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const RATE = 48000;
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sfx');
mkdirSync(OUT, {recursive: true});

// Deterministic noise so the files are byte-identical on every run.
const rng = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0xffffffff * 2 - 1;
  };
};

const buffer = (seconds) => new Float64Array(Math.round(seconds * RATE));
const decay = (t, tau) => Math.exp(-t / tau);
const attack = (t, a) => Math.min(1, t / a);

/** One-pole low-pass, in place. */
const lowpass = (x, cutoff) => {
  const a = 1 - Math.exp((-2 * Math.PI * cutoff) / RATE);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y += a * (x[i] - y);
    x[i] = y;
  }
  return x;
};

/** One-pole high-pass, in place. */
const highpass = (x, cutoff) => {
  const low = lowpass(Float64Array.from(x), cutoff);
  for (let i = 0; i < x.length; i++) {
    x[i] -= low[i];
  }
  return x;
};

const normalize = (x, peak) => {
  let max = 0;
  for (const v of x) {
    max = Math.max(max, Math.abs(v));
  }
  const gain = max > 0 ? peak / max : 1;
  for (let i = 0; i < x.length; i++) {
    x[i] *= gain;
  }
  return x;
};

/** Short fade so no cue ends on a click. */
const tail = (x, seconds = 0.004) => {
  const n = Math.round(seconds * RATE);
  for (let i = 0; i < n; i++) {
    x[x.length - 1 - i] *= i / n;
  }
  return x;
};

const write = (name, x, peak) => {
  normalize(tail(x), peak);
  const data = Buffer.alloc(x.length * 2);
  for (let i = 0; i < x.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x[i])) * 32767), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(join(OUT, name), Buffer.concat([header, data]));
  console.log(`wrote public/sfx/${name} (${(x.length / RATE).toFixed(2)}s)`);
};

// Soft key click: a filtered noise tick over a small low "thock".
const key = (seed, bright, pitch) => {
  const x = buffer(0.045);
  const noise = rng(seed);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    x[i] = noise() * decay(t, 0.0035) * attack(t, 0.0004);
  }
  highpass(lowpass(x, bright), 900);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    x[i] += 0.5 * Math.sin(2 * Math.PI * pitch * t) * decay(t, 0.009);
  }
  return x;
};
write('key-1.wav', key(11, 5200, 190), 0.5);
write('key-2.wav', key(23, 4300, 170), 0.5);
write('key-3.wav', key(37, 6000, 210), 0.5);

// Wooden dowel snap: three damped wood modes and a very short contact tick.
{
  const x = buffer(0.2);
  const noise = rng(5);
  const modes = [
    [640, 0.02, 1.0],
    [1210, 0.013, 0.55],
    [1930, 0.008, 0.3],
    [310, 0.03, 0.35],
  ];
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    let v = 0;
    for (const [freq, tau, gain] of modes) {
      v += gain * Math.sin(2 * Math.PI * freq * (1 - 0.04 * t / 0.2) * t) * decay(t, tau);
    }
    x[i] = v * attack(t, 0.0006) + 0.5 * noise() * decay(t, 0.0012);
  }
  write('snap.wav', lowpass(x, 5500), 0.7);
}

// Muted low deny thud: a falling sine with a soft, short air puff.
{
  const x = buffer(0.34);
  const puff = buffer(0.34);
  const noise = rng(9);
  let phase = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const freq = 58 + 54 * decay(t, 0.05);
    phase += (2 * Math.PI * freq) / RATE;
    x[i] = Math.sin(phase) * decay(t, 0.075) * attack(t, 0.003);
    puff[i] = noise() * decay(t, 0.02) * attack(t, 0.002);
  }
  lowpass(puff, 420);
  for (let i = 0; i < x.length; i++) {
    x[i] += 0.6 * puff[i];
  }
  write('thud.wav', x, 0.8);
}

// Warm resolve chime: a soft fifth with a quiet octave below.
{
  const x = buffer(1.7);
  const partials = [
    [261.63, 0.55, 0.22],
    [523.25, 0.5, 1.0],
    [783.99, 0.42, 0.6],
    [1046.5, 0.26, 0.22],
    [1568.0, 0.14, 0.07],
  ];
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    let v = 0;
    for (const [freq, tau, gain] of partials) {
      v += gain * Math.sin(2 * Math.PI * freq * t) * decay(t, tau);
    }
    x[i] = v * attack(t, 0.012);
  }
  write('chime.wav', lowpass(tail(x, 0.2), 4200), 0.6);
}

// Tiny tick for a line landing.
{
  const x = buffer(0.03);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    x[i] = Math.sin(2 * Math.PI * 1320 * t) * decay(t, 0.004) * attack(t, 0.0005);
  }
  write('tick.wav', x, 0.35);
}

// Pencil swish for the strike-through.
{
  const x = buffer(0.38);
  const noise = rng(17);
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const bell = Math.sin(Math.PI * Math.min(1, t / 0.38)) ** 2;
    x[i] = noise() * bell;
  }
  write('swish.wav', highpass(lowpass(x, 3200), 1100), 0.3);
}
