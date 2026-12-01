// 背景光尘：对话区底下一层缓慢上飘的光点，像放映机光束里的灰尘（DESIGN.md“光尘层”）。
// 动起来只回答“还在跑”：有对话在跑时飘得快一些、橙色的多一些。空白页光点多、鼠标附近连细线；对话里稀、只轻轻让开鼠标。
// 系统开了“减少动态效果”时只画一帧静止的星点。画布不接鼠标（pointer-events: none），不挡任何点击。
import { useEffect, useRef } from 'react';

type Dot = {
  x: number;
  y: number;
  z: number; // 远近 0.25–1：越近越大、越亮、飘得越快
  rank: number; // 0–1，小于当前密度的才显示
  heat: number; // 0–1，小于当前暖色比例的画成橙色
  phase: number;
  vis: number; // 0–1，淡入淡出
};

const COOL = [214, 224, 255];
const WARM = [255, 146, 72];
const AREA_PER_DOT = 8200; // 空白页的密度：每 8200 平方像素一个
const MAX_DOTS = 280;
const NEAR = 170; // 鼠标影响半径
const LINK = 110; // 连线距离

/** 一张发光圆点贴图（中心实、外圈柔），每帧按大小和透明度贴，比每个点画渐变省 */
function sprite(rgb: number[]): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  if (!g) return c;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  const [r, gr, b] = rgb;
  grad.addColorStop(0, `rgba(${r},${gr},${b},1)`);
  grad.addColorStop(0.18, `rgba(${r},${gr},${b},0.85)`);
  grad.addColorStop(0.45, `rgba(${r},${gr},${b},0.18)`);
  grad.addColorStop(1, `rgba(${r},${gr},${b},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return c;
}

function seed(w: number, h: number): Dot {
  const z = 0.25 + Math.random() * 0.75;
  return { x: Math.random() * w, y: Math.random() * h, z, rank: Math.random(), heat: Math.random(), phase: Math.random() * Math.PI * 2, vis: 0 };
}

export function Particles({ hero, busy }: { hero: boolean; busy: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef({ hero, busy });
  useEffect(() => {
    state.current = { hero, busy };
  }, [hero, busy]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const cool = sprite(COOL);
    const warm = sprite(WARM);
    let w = 0;
    let h = 0;
    const dots: Dot[] = [];
    const mouse = { x: -9999, y: -9999, on: false };
    // 这几个量平滑地追目标值，切换空白页／开始跑的时候不跳
    let density = state.current.hero ? 1 : 0.42;
    let speed = 1;
    let warmth = 0.07;
    let bright = state.current.hero ? 1 : 0.7;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nw = window.innerWidth;
      const nh = window.innerHeight;
      canvas.width = Math.round(nw * dpr);
      canvas.height = Math.round(nh * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const want = Math.min(MAX_DOTS, Math.round((nw * nh) / AREA_PER_DOT));
      if (w && h)
        for (const d of dots) {
          d.x *= nw / w;
          d.y *= nh / h;
        }
      w = nw;
      h = nh;
      while (dots.length < want) {
        const d = seed(w, h);
        // 静止时直接按对话里的密度画好，不淡入
        if (still) d.vis = d.rank < 0.42 ? 1 : 0;
        dots.push(d);
      }
      dots.length = want;
    };

    const draw = (links: boolean) => {
      ctx.clearRect(0, 0, w, h);
      const near: Dot[] = [];
      for (const d of dots) {
        if (d.vis <= 0.01) continue;
        const tw = 0.75 + 0.25 * Math.sin(d.phase);
        const a = (0.12 + d.z * 0.5) * tw * d.vis * bright;
        const size = (1.2 + d.z * 3.4) * 2.6;
        ctx.globalAlpha = a;
        ctx.drawImage(d.heat < warmth ? warm : cool, d.x - size / 2, d.y - size / 2, size, size);
        if (links && mouse.on && Math.hypot(d.x - mouse.x, d.y - mouse.y) < NEAR) near.push(d);
      }
      // 鼠标附近的光点之间连细线，越近越亮
      if (near.length > 1) {
        ctx.lineWidth = 0.6;
        for (let i = 0; i < near.length; i++) {
          for (let j = i + 1; j < near.length; j++) {
            const p = near[i];
            const q = near[j];
            const dist = Math.hypot(p.x - q.x, p.y - q.y);
            if (dist > LINK) continue;
            const fromMouse = Math.hypot((p.x + q.x) / 2 - mouse.x, (p.y + q.y) / 2 - mouse.y);
            ctx.globalAlpha = (1 - dist / LINK) * (1 - fromMouse / NEAR) * 0.5 * Math.min(p.vis, q.vis);
            ctx.strokeStyle = p.heat < warmth && q.heat < warmth ? `rgb(${WARM})` : `rgb(${COOL})`;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 1;
    };

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(3, (now - last) / 16.67); // 按 60 帧归一；切回标签页时不一下子跳太远
      last = now;
      const { hero: isHero, busy: isBusy } = state.current;
      const ease = 1 - Math.pow(0.96, dt);
      density += ((isHero ? 1 : 0.42) - density) * ease;
      bright += ((isHero ? 1 : 0.7) - bright) * ease;
      speed += ((isBusy ? 2.6 : 1) - speed) * ease;
      warmth += ((isBusy ? 0.3 : 0.07) - warmth) * ease;
      for (const d of dots) {
        d.vis += ((d.rank < density ? 1 : 0) - d.vis) * 0.04 * dt;
        d.phase += 0.02 * dt * (0.5 + d.z);
        d.y -= (0.06 + d.z * 0.22) * speed * dt;
        d.x += Math.sin(d.phase * 0.35) * 0.08 * d.z * dt;
        // 轻轻让开鼠标
        if (mouse.on) {
          const dx = d.x - mouse.x;
          const dy = d.y - mouse.y;
          const dist = Math.hypot(dx, dy);
          if (dist < NEAR && dist > 0.1) {
            const push = (1 - dist / NEAR) * 0.9 * d.z * dt;
            d.x += (dx / dist) * push;
            d.y += (dy / dist) * push;
          }
        }
        if (d.y < -12) Object.assign(d, { y: h + 12, x: Math.random() * w });
        if (d.x < -12) d.x = w + 12;
        else if (d.x > w + 12) d.x = -12;
      }
      draw(isHero);
      raf = requestAnimationFrame(tick);
    };

    const onMove = (e: PointerEvent) => Object.assign(mouse, { x: e.clientX, y: e.clientY, on: true });
    const onLeave = () => (mouse.on = false);
    const onResize = () => {
      resize();
      if (still) draw(false);
    };

    resize();
    window.addEventListener('resize', onResize);
    if (still) {
      draw(false);
    } else {
      window.addEventListener('pointermove', onMove, { passive: true });
      document.documentElement.addEventListener('pointerleave', onLeave);
      raf = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  return <canvas ref={ref} className="particles" aria-hidden="true" />;
}
