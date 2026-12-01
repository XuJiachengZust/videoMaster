// 生成内置音效 src/sfx/<名字>.wav（44.1kHz、单声道、16 位）：全是合成的（正弦、噪声加滤波），没有采样，没有版权问题。
// 结果是确定的（噪声用固定种子），改了这里重新跑一遍再提交：
//
//   node scripts/make-sfx.ts
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const RATE = 44100;
const OUT = fileURLToPath(new URL('../src/sfx/', import.meta.url));

// 固定种子的噪声
const noise = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
};

// RBJ 带通，中心频率逐点给
const bandpass = (q: number) => {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  return (x: number, fc: number) => {
    const w0 = (2 * Math.PI * fc) / RATE;
    const alpha = Math.sin(w0) / (2 * q);
    const a0 = 1 + alpha;
    const y = (alpha * x - alpha * x2 + 2 * Math.cos(w0) * y1 - (1 - alpha) * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    return y;
  };
};

const lowpass = (fc: number) => {
  const k = 1 - Math.exp((-2 * Math.PI * fc) / RATE);
  let y = 0;
  return (x: number) => (y += k * (x - y));
};

const render = (seconds: number, sample: (t: number, i: number) => number) => {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = sample(i / RATE, i);
  // 收尾 5ms 淡出，峰值归到 -3 dBFS
  const fade = Math.round(0.005 * RATE);
  for (let i = 0; i < fade; i++) out[n - 1 - i]! *= i / fade;
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  return out.map((v) => (v / peak) * 0.708);
};

const SOUNDS: Record<string, () => Float32Array> = {
  // 啵：短促的音高下滑
  pop: () => {
    let phase = 0;
    const rnd = noise(1);
    return render(0.14, (t) => {
      phase += (2 * Math.PI * (220 + 700 * Math.exp(-t / 0.018))) / RATE;
      const env = (1 - Math.exp(-t / 0.002)) * Math.exp(-t / 0.035);
      return Math.sin(phase) * env + rnd() * 0.25 * Math.exp(-t / 0.003);
    });
  },
  // 呼：带通噪声，中心频率先升后降
  whoosh: () => {
    const rnd = noise(2);
    const bp = bandpass(1.1);
    const T = 0.5;
    return render(T, (t) => {
      const u = t / T;
      const fc = 380 + 2600 * Math.sin(Math.PI * u ** 0.8);
      return bp(rnd(), fc) * Math.sin(Math.PI * u) ** 1.6;
    });
  },
  // 唰：更短更亮的呼
  swish: () => {
    const rnd = noise(3);
    const bp = bandpass(0.9);
    const T = 0.22;
    return render(T, (t) => {
      const u = t / T;
      return bp(rnd(), 900 + 4200 * u) * u ** 0.5 * (1 - u) ** 1.5;
    });
  },
  // 叮：铃声的几个泛音，各自衰减
  ding: () =>
    render(1.0, (t) => {
      const f = 1318.5;
      const attack = 1 - Math.exp(-t / 0.002);
      const partials: [number, number, number][] = [
        [1, 1, 0.35],
        [2, 0.2, 0.2],
        [2.76, 0.35, 0.12],
        [5.4, 0.15, 0.06],
      ];
      return attack * partials.reduce((sum, [k, amp, decay]) => sum + amp * Math.sin(2 * Math.PI * f * k * t) * Math.exp(-t / decay), 0);
    }),
  // 咔哒：极短的噪声加一点高音
  click: () => {
    const rnd = noise(4);
    let prev = 0;
    return render(0.06, (t) => {
      const x = rnd();
      const hp = x - prev;
      prev = x;
      return hp * Math.exp(-t / 0.004) + 0.5 * Math.sin(2 * Math.PI * 2200 * t) * Math.exp(-t / 0.012);
    });
  },
  // 盖章：低频闷响加一下纸面的碰撞声
  stamp: () => {
    const rnd = noise(5);
    const hit = lowpass(1500);
    const rustle = lowpass(3000);
    let phase = 0;
    return render(0.38, (t) => {
      phase += (2 * Math.PI * (55 + 90 * Math.exp(-t / 0.03))) / RATE;
      const thump = Math.sin(phase) * Math.exp(-t / 0.09);
      const n = rnd();
      return thump + hit(n) * 0.9 * Math.exp(-t / 0.015) + rustle(n) * 0.18 * Math.exp(-t / 0.06);
    });
  },
};

const wav = (samples: Float32Array) => {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

await mkdir(OUT, {recursive: true});
const durations: Record<string, number> = {};
for (const [name, make] of Object.entries(SOUNDS)) {
  const samples = make();
  durations[name] = Math.round((samples.length / RATE) * 1000);
  await writeFile(path.join(OUT, `${name}.wav`), wav(samples));
}
process.stdout.write(JSON.stringify(durations) + '\n');
