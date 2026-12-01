// mock 的专家模式部分（docs/mvp.md“统一改主题：vc theme”“专家模式：vc-studio 工程”“视频工作台”）：
// 主题 GET/PATCH /api/themes/:target、字体库 GET /api/fonts、Studio 的 open/close/状态/seek/versions，
// 外加一个假的 Studio 页面（/studio-mock/<CNT>/）：点画面里的元件就当是在 Studio 里选中了，网页每秒查到后加成画面引用。
// 字体预览、对比图、同帧截图都用 SVG 现画（真 runner 是 jpg／png）。
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Workspace } from './workspace.ts';

type Field = 'fonts.title' | 'fonts.body' | 'colors.accent' | 'colors.accent2';
const FIELDS: Field[] = ['fonts.title', 'fonts.body', 'colors.accent', 'colors.accent2'];

/** 字体库（编号、名字和 docs/mvp.md“字体库”一致）；css 是 mock 画预览图时用的系统字体，真 runner 用字体文件。 */
export const FONTS = [
  { id: 'sans', name: '思源黑体', use: '字幕、正文都稳', css: "'PingFang SC', 'Noto Sans SC', sans-serif", weight: 600 },
  { id: 'serif', name: '思源宋体', use: '讲道理、讲故事的标题', css: "'Songti SC', 'Noto Serif SC', serif", weight: 700 },
  { id: 'wenkai', name: '霞鹜文楷', use: '温和、有手写感的标题', css: "'Kaiti SC', 'STKaiti', 'KaiTi', serif", weight: 500 },
  { id: 'smiley', name: '得意黑', use: '有劲儿的大标题', css: "'PingFang SC', sans-serif", weight: 800, italic: true },
  { id: 'kuaile', name: '站酷快乐体', use: '活泼的综艺花字', css: "'Hannotate SC', 'HanziPen SC', 'PingFang SC', sans-serif", weight: 700 },
  { id: 'huangyou', name: '站酷庆科黄油体', use: '圆润的综艺标题', css: "'Yuanti SC', 'PingFang SC', sans-serif", weight: 800 },
  { id: 'xiaowei', name: '站酷小薇', use: '文艺、清新的标题', css: "'Weibei SC', 'Libian SC', 'Kaiti SC', serif", weight: 500 },
  { id: 'mashan', name: '马善政毛笔楷书', use: '书法感的大字', css: "'Xingkai SC', 'Kaiti SC', serif", weight: 600 },
  { id: 'mono', name: '等宽', use: '编号、日期这类标签', css: "'SF Mono', Menlo, monospace", weight: 500 },
];

/** 内置风格的字体和配色（同 packages/remotion-kit/src/builtin-styles.ts），算合并后的值用。 */
const BASES: Record<string, Record<Field, string>> = {
  clean: { 'fonts.title': 'sans', 'fonts.body': 'sans', 'colors.accent': '#FFD23F', 'colors.accent2': '#4CC9F0' },
  knowledge: { 'fonts.title': 'sans', 'fonts.body': 'sans', 'colors.accent': '#2563EB', 'colors.accent2': '#FFC940' },
  variety: { 'fonts.title': 'sans', 'fonts.body': 'sans', 'colors.accent': '#FF2E88', 'colors.accent2': '#FFE14D' },
  business: { 'fonts.title': 'serif', 'fonts.body': 'sans', 'colors.accent': '#C9A45C', 'colors.accent2': '#8FB3D9' },
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function fontPreviewPath(id: string): string {
  return `data/media/_styles/fonts/${id}.svg`;
}

/** 每款字体一张预览：名字 + 一句样例（白字透明底，放在暗色下拉里）。 */
export function writeFontPreviews(ws: Workspace) {
  for (const f of FONTS) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="56" viewBox="0 0 560 56">
<text x="0" y="40" fill="#eceef2" font-family="${esc(f.css)}" font-size="32" font-weight="${f.weight}"${f.italic ? ' font-style="italic"' : ''}>${esc(f.name)}　一句话讲清楚</text>
</svg>`;
    ws.write(fontPreviewPath(f.id), svg);
  }
}

/** 一帧画面（9:16）：背景、字卡标题、字幕。对比图的改前改后、同帧截图都用它。 */
export function frameSvg(o: { title: string; titleFont: string; titleSize: number; accent: string; caption: string; frame: number }): string {
  const font = FONTS.find((f) => f.id === o.titleFont) || FONTS[0];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="960" viewBox="0 0 540 960">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2f38"/><stop offset="1" stop-color="#0d0f13"/></linearGradient></defs>
<rect width="540" height="960" fill="url(#g)"/>
<circle cx="270" cy="470" r="150" fill="#3a404b"/>
<rect x="190" y="600" width="160" height="300" rx="60" fill="#3a404b"/>
<rect x="40" y="170" width="460" height="${o.titleSize * 2.3}" rx="18" fill="#0b0c0f" opacity="0.82"/>
<rect x="40" y="170" width="10" height="${o.titleSize * 2.3}" rx="4" fill="${o.accent}"/>
<text x="74" y="${170 + o.titleSize * 1.5}" fill="#ffffff" font-family="${esc(font.css)}" font-weight="${font.weight}" font-size="${o.titleSize}">${esc(o.title)}</text>
<text x="270" y="840" text-anchor="middle" fill="#ffffff" font-family="'PingFang SC', sans-serif" font-weight="600" font-size="34" stroke="#000" stroke-width="6" paint-order="stroke">${esc(o.caption)}</text>
<text x="500" y="930" text-anchor="end" fill="#8b929b" font-family="Menlo, monospace" font-size="18">${o.frame}</text>
</svg>`;
}

/* ---------- 主题 ---------- */

export interface ThemeTarget {
  id: string;
  mode: 'fast' | 'expert';
  /** 现在实际用的风格编号 */
  style: string;
  /** 内置风格底子 */
  base: string;
  from: string;
}

export class ThemeStore {
  /** 每个目标上的覆盖（字段路径 → 值） */
  overrides = new Map<string, Partial<Record<Field, string>>>();

  show(t: ThemeTarget) {
    const own = this.overrides.get(t.id) || {};
    const base = BASES[t.base] || BASES.clean;
    const nested = (vals: Partial<Record<Field, string>>) => {
      const out: Record<string, Record<string, string>> = {};
      for (const [k, v] of Object.entries(vals)) {
        const [a, b] = k.split('.');
        (out[a] ||= {})[b] = v as string;
      }
      return out;
    };
    const expert = t.mode === 'expert';
    return {
      target: t.id,
      mode: t.mode,
      style: expert ? `${t.id} 的工程主题` : Object.keys(own).length ? `${t.id}-theme` : t.style,
      from: expert ? 'studio' : Object.keys(own).length ? `theme:${t.id}` : t.from,
      ...(expert ? { file: `data/media/${t.id}/studio/theme.json` } : Object.keys(own).length ? { file: `operations/styles/${t.id}-theme.json` } : {}),
      base: t.base,
      overrides: nested(own),
      // 合并后的值：mvp 里没写，前端有就用来显示“随风格”时的实际字体和颜色（见 apps/web/README.md）
      resolved: nested({ ...base, ...own }),
    };
  }

  /** PATCH：{set, reset}；不通过返回每个字段的原因（一行一个“字段：原因”），都不写。 */
  patch(t: ThemeTarget, body: Record<string, unknown>): { status: number; body: unknown } {
    const set = body.set && typeof body.set === 'object' ? (body.set as Record<string, unknown>) : {};
    const reset = Array.isArray(body.reset) ? body.reset.map(String) : [];
    const errors: string[] = [];
    const next: Partial<Record<Field, string>> = { ...(this.overrides.get(t.id) || {}) };
    for (const k of reset) {
      if (!FIELDS.includes(k as Field)) errors.push(`${k}：主题一栏不管这个字段`);
      else delete next[k as Field];
    }
    for (const [k, v] of Object.entries(set)) {
      const value = typeof v === 'string' ? v.trim() : '';
      if (k === 'fonts.title' || k === 'fonts.body') {
        if (!FONTS.some((f) => f.id === value && f.id !== 'mono')) errors.push(`${k}：字体库里没有 ${value || '（空）'}`);
        else next[k] = value;
      } else if (k === 'colors.accent' || k === 'colors.accent2') {
        if (!/^#[0-9a-f]{6}$/i.test(value)) errors.push(`${k}：不是颜色，要写成 #RRGGBB`);
        else next[k] = value.toUpperCase();
      } else errors.push(`${k}：主题一栏不管这个字段`);
    }
    // 演示用的检查规则：两个强调色不能一样（真 runner 是 vc-render --check-style 的结果）
    const merged = { ...(BASES[t.base] || BASES.clean), ...next };
    if (!errors.length && merged['colors.accent'].toUpperCase() === merged['colors.accent2'].toUpperCase()) errors.push('colors.accent2：和强调色一样，画面上分不出来');
    if (errors.length) return { status: 400, body: { error: errors.join('\n') } };
    this.overrides.set(t.id, next);
    return { status: 200, body: this.show(t) };
  }

  /** 专家工程里的字卡标题现在用的字体（对比图用）。 */
  titleFont(t: ThemeTarget): string {
    return this.overrides.get(t.id)?.['fonts.title'] || (BASES[t.base] || BASES.clean)['fonts.title'];
  }
  accent(t: ThemeTarget): string {
    return this.overrides.get(t.id)?.['colors.accent'] || (BASES[t.base] || BASES.clean)['colors.accent'];
  }
}

/* ---------- Studio ---------- */

interface Selection {
  seq: number;
  frame: number;
  composition: string;
  element: string;
  label: string;
  source: string;
  image?: string;
}

interface StudioRec {
  running: boolean;
  selection: Selection | null;
  seq: number;
  /** 网页让 Studio 跳到的帧（假页面每 0.7 秒取一次） */
  seek: { frame: number; n: number } | null;
}

const ELEMENTS = [
  { element: 'CardTitle', label: '<CardTitle> 字卡标题', source: 'src/scenes/Hook.tsx:42' },
  { element: 'Caption', label: '<Caption> 字幕', source: 'src/scenes/Hook.tsx:58' },
  { element: 'Speaker', label: '<TalkingHead> 口播画面', source: 'src/scenes/Hook.tsx:21' },
  { element: 'Brand', label: '<BrandMark> 角标', source: 'src/scenes/Hook.tsx:64' },
];

export class StudioMock {
  studios = new Map<string, StudioRec>();
  ws: Workspace;
  /** 能不能开（专家模式的视频才行） */
  isExpert: (id: string) => boolean;
  /** 有没有专家工程（和 runner 一样：没有工程时版本列表是空的、打不开） */
  hasProject: (id: string) => boolean;
  /** 假 Studio 页面的地址前缀（http://127.0.0.1:<mock 端口>） */
  origin: string;
  speed: number;

  constructor(o: { ws: Workspace; isExpert: (id: string) => boolean; hasProject: (id: string) => boolean; origin: string; speed: number }) {
    this.ws = o.ws;
    this.isExpert = o.isExpert;
    this.hasProject = o.hasProject;
    this.origin = o.origin;
    this.speed = o.speed;
  }

  rec(cnt: string): StudioRec {
    let r = this.studios.get(cnt);
    if (!r) {
      r = { running: false, selection: null, seq: 0, seek: null };
      this.studios.set(cnt, r);
    }
    return r;
  }

  url(cnt: string): string {
    return `${this.origin}/studio-mock/${encodeURIComponent(cnt)}/`;
  }

  /** /api/studio/...；不是这里的返回 false。 */
  async api(method: string, p: string, body: () => Promise<Record<string, unknown>>, send: (status: number, body?: unknown) => void): Promise<boolean> {
    const m = /^\/api\/studio\/([^/]+)(?:\/(open|close|seek|versions))?$/.exec(p);
    if (!m) return false;
    const cnt = decodeURIComponent(m[1]);
    const action = m[2] || '';
    if (!this.isExpert(cnt)) {
      send(action === '' && method === 'GET' ? 200 : 400, action === '' && method === 'GET' ? { running: false } : { error: `${cnt} 不是专家模式的视频` });
      return true;
    }
    if (!this.hasProject(cnt)) {
      if (action === 'versions' && method === 'GET') send(200, []);
      else if (action === '' && method === 'GET') send(200, { running: false });
      else send(400, { error: `${cnt} 还没有专家工程` });
      return true;
    }
    const r = this.rec(cnt);
    if (action === 'open' && method === 'POST') {
      // 起 Studio 要几秒（真的要打包）：mock 等一下，看得到“正在打开”
      if (!r.running) await new Promise((res) => setTimeout(res, 1200 * this.speed));
      // 同时最多开 2 个，多了先关最早的
      const open = [...this.studios.entries()].filter(([id, x]) => x.running && id !== cnt);
      if (open.length >= 2) open[0][1].running = false;
      r.running = true;
      send(200, { url: this.url(cnt), port: Number(new URL(this.origin).port) });
    } else if (action === 'close' && method === 'POST') {
      r.running = false;
      send(200, { ok: true });
    } else if (action === 'seek' && method === 'POST') {
      const b = await body();
      const frame = Number(b.frame);
      if (!Number.isInteger(frame) || frame < 0) send(400, { error: 'frame 要是非负整数' });
      else {
        r.seek = { frame, n: (r.seek?.n || 0) + 1 };
        send(200, { ok: true });
      }
    } else if (action === 'versions' && method === 'GET') {
      const now = Date.now();
      send(200, [
        { version: '003', at: new Date(now - 6 * 60e3).toISOString(), files: ['src/scenes/Hook.tsx', 'theme.json'] },
        { version: '002', at: new Date(now - 52 * 60e3).toISOString(), files: ['src/scenes/Points.tsx', 'src/scenes/Outro.tsx', 'theme.json'] },
        { version: '001', at: new Date(now - 3 * 3600e3).toISOString(), files: ['src/Root.tsx', 'src/scenes/Hook.tsx', 'src/scenes/Points.tsx', 'src/scenes/Outro.tsx', 'theme.json'] },
      ]);
    } else if (action === '' && method === 'GET') {
      send(200, { running: r.running, ...(r.running ? { url: this.url(cnt) } : {}), ...(r.selection ? { selection: r.selection } : {}) });
    } else send(404, { error: '没有这个接口' });
    return true;
  }

  /** 假 Studio 页面：/studio-mock/<CNT>/、/state、/select。不是这里的返回 false。 */
  async page(req: IncomingMessage, res: ServerResponse, p: string, body: () => Promise<Record<string, unknown>>, theme: { font: string; accent: string }): Promise<boolean> {
    const m = /^\/studio-mock\/([^/]+)\/(state|select)?$/.exec(p);
    if (!m) return false;
    const cnt = decodeURIComponent(m[1]);
    const r = this.rec(cnt);
    const json = (status: number, b: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(b));
    };
    if (m[2] === 'state') return json(200, { seek: r.seek, running: r.running }), true;
    if (m[2] === 'select' && req.method === 'POST') {
      const b = await body();
      const el = ELEMENTS.find((e) => e.element === b.element) || ELEMENTS[0];
      const frame = Math.max(0, Math.round(Number(b.frame) || 0));
      r.seq += 1;
      const image = `data/media/${cnt}/studio/stills/frame-${frame}.svg`;
      this.ws.write(image, frameSvg({ title: '一台设备的十年', titleFont: theme.font, titleSize: 44, accent: theme.accent, caption: '我们修了十年，没让客户停过一天产', frame }));
      r.selection = { seq: r.seq, frame, composition: 'Main', element: el.element, label: el.label, source: el.source, image };
      return json(200, { ok: true, seq: r.seq }), true;
    }
    if (!r.running) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Studio 没开');
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(studioHtml(cnt, theme));
    return true;
  }
}

/** 假 Studio：左边合成列表，中间 9:16 画面（几个能点的元件），右边属性，底下时间线；←→ 一帧一帧走。 */
function studioHtml(cnt: string, theme: { font: string; accent: string }): string {
  const font = FONTS.find((f) => f.id === theme.font) || FONTS[0];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Remotion Studio（mock）</title>
<style>
*{box-sizing:border-box}html,body{margin:0;height:100%;background:#1b1d22;color:#d6d9de;font:13px/1.5 -apple-system,'PingFang SC',sans-serif;overflow:hidden}
.app{display:grid;grid-template-columns:200px 1fr 260px;grid-template-rows:1fr 150px;height:100%}
.side{grid-row:1/3;border-right:1px solid #2c2f36;padding:12px}
.side h3,.props h3{margin:0 0 10px;font-size:11px;color:#8b929b;font-weight:600;letter-spacing:.04em}
.comp{padding:6px 8px;border-radius:6px}.comp.on{background:#2f6fec;color:#fff}
.canvas{grid-column:2;grid-row:1;display:flex;align-items:center;justify-content:center;background:#111317;position:relative;min-height:0}
.frame{position:relative;height:88%;aspect-ratio:9/16;background:linear-gradient(#2a2f38,#0d0f13);border-radius:4px;overflow:hidden;box-shadow:0 0 0 1px #2c2f36}
.el{position:absolute;cursor:pointer;outline:1px dashed transparent;outline-offset:2px}
.el:hover{outline-color:#5b8cff}.el.sel{outline:2px solid #2f6fec}
.title{left:7%;right:7%;top:17%;padding:4% 5%;background:rgba(11,12,15,.82);border-left:6px solid ${theme.accent};border-radius:10px;color:#fff;font:${font.weight} 26px/1.2 ${font.css}}
.speaker{left:28%;right:28%;top:40%;bottom:8%;background:#3a404b;border-radius:48% 48% 30% 30%}
.caption{left:6%;right:6%;bottom:9%;text-align:center;color:#fff;font:600 19px/1.3 'PingFang SC',sans-serif;text-shadow:0 0 4px #000,0 0 4px #000}
.brand{right:5%;top:4%;padding:2px 8px;border-radius:4px;background:${theme.accent};color:#111;font:700 11px/1.6 sans-serif}
.props{grid-column:3;grid-row:1;border-left:1px solid #2c2f36;padding:12px}
.row{display:grid;grid-template-columns:70px 1fr;gap:6px;padding:4px 0;border-bottom:1px solid #262930}
.row span:first-child{color:#8b929b}.empty{color:#6b717a}
.timeline{grid-column:2/4;grid-row:2;border-top:1px solid #2c2f36;padding:10px 14px;position:relative}
.bar{position:relative;height:22px;margin-top:8px;background:#23262c;border-radius:4px}
.seq{position:absolute;top:3px;height:16px;border-radius:3px;background:#3d4a63}
.head{position:absolute;top:-6px;bottom:-30px;width:2px;background:#ff4d4d}
.tc{font:600 13px Menlo,monospace;color:#e9ebed}
.tracks{margin-top:10px;display:grid;gap:6px}.track{height:16px;background:#23262c;border-radius:3px;position:relative}
.track i{position:absolute;top:2px;bottom:2px;border-radius:2px;background:#4a5b7d}
</style></head><body><div class="app">
<div class="side"><h3>合成</h3><div class="comp on">Main</div><div class="comp">Cover</div></div>
<div class="canvas"><div class="frame">
<div class="el speaker" data-el="Speaker"></div>
<div class="el title" data-el="CardTitle">一台设备的十年</div>
<div class="el caption" data-el="Caption">我们修了十年，没让客户停过一天产</div>
<div class="el brand" data-el="Brand">李总说设备</div>
</div></div>
<div class="props"><h3>属性</h3><div id="props" class="empty">在画面上点一个元件</div></div>
<div class="timeline"><span class="tc" id="tc">0000</span> <span style="color:#8b929b">/ 0900 · 30 fps · ${cnt}</span>
<div class="bar"><div class="seq" style="left:0;width:34%"></div><div class="seq" style="left:35%;width:40%"></div><div class="seq" style="left:76%;width:24%"></div><div class="head" id="head"></div></div>
<div class="tracks"><div class="track"><i style="left:2%;width:30%"></i><i style="left:40%;width:22%"></i></div><div class="track"><i style="left:0;width:100%"></i></div></div>
</div></div>
<script>
let frame=361,seekN=0;const total=900;
const tc=document.getElementById('tc'),head=document.getElementById('head'),props=document.getElementById('props');
function show(){tc.textContent=String(frame).padStart(4,'0');head.style.left=(frame/total*100)+'%'}
show();
const info={CardTitle:[['元件','CardTitle'],['文字','一台设备的十年'],['字体','${font.name}'],['位置','src/scenes/Hook.tsx:42']],Caption:[['元件','Caption'],['文字','我们修了十年…'],['位置','src/scenes/Hook.tsx:58']],Speaker:[['元件','TalkingHead'],['素材','../cut/a-roll.mp4'],['位置','src/scenes/Hook.tsx:21']],Brand:[['元件','BrandMark'],['文字','李总说设备'],['位置','src/scenes/Hook.tsx:64']]};
document.querySelectorAll('.el').forEach(el=>el.addEventListener('click',e=>{e.stopPropagation();
document.querySelectorAll('.el').forEach(x=>x.classList.remove('sel'));el.classList.add('sel');
const k=el.dataset.el;props.className='';props.innerHTML=info[k].map(([a,b])=>'<div class="row"><span>'+a+'</span><span>'+b+'</span></div>').join('');
fetch('select',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({element:k,frame})});
}));
addEventListener('keydown',e=>{if(e.key==='ArrowRight'){frame=Math.min(total,frame+1);show()}if(e.key==='ArrowLeft'){frame=Math.max(0,frame-1);show()}});
setInterval(async()=>{try{const s=await (await fetch('state')).json();if(s.seek&&s.seek.n!==seekN){seekN=s.seek.n;frame=s.seek.frame;show()}}catch{}},700);
</script></body></html>`;
}
