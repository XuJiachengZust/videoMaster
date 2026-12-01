// 工作区模板（template/）里项目自己的文件：相对链接不断，不再出现旧档案（主卡、确认台账、ops.py）的说法，
// 每个 Skill 都有 .claude/skills 下的链接。改写自旧本机插件 test_vc.py 的 TemplateTest；上游 Skill 原样复制，不查。
// 2026-11-23 起是开源的本机版：没有桌面 App、飞书入口和登录，模板里不再提它们（feishu-delivery 拿掉了）。
// 桌面版（docs/mvp.md“工具改写成 Node”）：工作区不依赖 Python 和 git——模板里没有 Python 文件，规则里不叫人跑 python3、
// 不要求本地提交，放行清单里没有 python3 和 git；趋势研究、HyperFrames、media-use 不带；“模型能力”一节和 runner 的一致。
// 2026-11-03 起也不带 AI 实测类的三个 Skill、video-brief（并进 video-topic）和 11 个独立的 remotion-*（内容嵌在 remotion-best-practices 里）。
// Remotion 底座随 App 带着（docs/mvp.md“Remotion 底座：快速模式和专家模式”）：规则里不叫人装依赖、跑 npm／npx，
// Studio 桥接搬进了底座（packages/remotion-kit/studio/bridge.ts），模板里不再有 scripts/remotion/vc-studio-bridge.ts。
// 2026-11-04 起模式按视频只有快速、专家两种（docs/mvp.md“视频的模式：快速和专家”）：模板里不再出现 boss／流程模式和动作 to_expert，
// AGENTS.md 的标记表写的是 [网页输入][快速模式]／[网页输入][专家模式]。
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { SKILL_STATUS } from '../src/events.ts';
import type { Mode } from '../src/events.ts';
import { INTENTS } from '../src/intents.ts';
import { capabilityNote } from '../src/model.ts';
import { buildPrompt } from '../src/prompt.ts';
import { SKIP } from '../src/tools/workspace.ts';

const TEMPLATE = new URL('../../../template/', import.meta.url).pathname.replace(/\/$/, '');
const UPSTREAM = ['remotion-', 'humanizer-zh', 'UPSTREAM.md'];
/** fde 的历史复盘和成品范例：只作格式参考，里面是 fde 当时的做法（git 提交等），不当规则查。 */
const HISTORY = /^\.agents\/skills\/short-video-sop\/references\/(case-[^/]+\.md$|examples\/)/;
/** 桌面版不带的 Skill：趋势研究、HyperFrames、media-use（docs/mvp.md“工具改写成 Node”），AI 实测类三个和 video-brief，
 * 以及上游单独发布的 remotion-* 子 Skill（只带 remotion-best-practices，子 Skill 以 REFERENCE.md 嵌在里面）。 */
const DROPPED =
  /^(social-trend-radar|feishu-delivery|hyperframes(-.+)?|media-use|video-brief|video-storyboard|video-production-plan|video-ai-test-design|remotion-(?!best-practices$).+)$/;
/** 拿掉的项目 Skill 的名字，规则和 Skill 里不再点名。 */
const DROPPED_NAMES = ['social-trend-radar', 'feishu-delivery', 'video-brief', 'video-storyboard', 'video-production-plan', 'video-ai-test-design'];
const OLD = ['approvals.md', 'APR-', 'ops.py', 'confirm_policy', 'stage_status', 'Stop hook', '方案待定', 'next-id'];
const LINK = /\]\(([^)\s]+)\)/g;
/** Python 的 (?<![/\w])blob(?![/\w])：\w 含汉字、字母、数字和下划线。 */
const BLOB = /(?<![/\p{L}\p{N}_])blob(?![/\p{L}\p{N}_])/u;

/** 模板里项目自己的文件（不进上游 Skill 和 .claude/skills 链接，不看符号链接）。 */
function ownFiles(suffixes: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    const rel = relative(TEMPLATE, dir) || '.';
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      if (d.isDirectory()) {
        if (SKIP.includes(d.name)) continue;
        if (rel === '.agents/skills' && UPSTREAM.some((u) => d.name.startsWith(u))) continue;
        if (rel === '.claude' && d.name === 'skills') continue;
        walk(join(dir, d.name));
      } else if (d.isFile() && suffixes.includes(extname(d.name)) && !UPSTREAM.includes(d.name)) {
        out.push(join(dir, d.name));
      }
    }
  };
  walk(TEMPLATE);
  return out;
}

describe('工作区模板', () => {
  test('相对链接都能打开', () => {
    const broken: string[] = [];
    for (const path of ownFiles(['.md'])) {
      for (const m of readFileSync(path, 'utf8').matchAll(LINK)) {
        const target = m[1].split('#')[0];
        if (!target || target.includes('://') || target.startsWith('mailto:')) continue;
        if (!existsSync(resolve(dirname(path), target))) broken.push(`${relative(TEMPLATE, path)} → ${target}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('不再出现旧档案的说法', () => {
    const found: string[] = [];
    for (const path of ownFiles(['.md', '.py', '.json', '.yaml'])) {
      const text = readFileSync(path, 'utf8');
      const rel = relative(TEMPLATE, path);
      for (const term of OLD) if (text.includes(term)) found.push(`${rel}: ${term}`);
      if (BLOB.test(text)) found.push(`${rel}: blob`);
    }
    assert.deepEqual(found, []);
  });

  test('每个 Skill 在模板源码里都有 .claude/skills 下的同名链接', () => {
    // 新 Skill 放进 .agents/skills 后，模板源码里也要有 .claude/skills 下的同名链接（init 靠 entries() 补，源码里也要对得上）
    const missing: string[] = [];
    const skills = join(TEMPLATE, '.agents/skills');
    for (const name of readdirSync(skills).sort()) {
      if (!existsSync(join(skills, name, 'SKILL.md')) || !statSync(join(skills, name)).isDirectory()) continue;
      const link = join(TEMPLATE, '.claude/skills', name);
      const ok = lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(link) === `../../.agents/skills/${name}`;
      if (!ok) missing.push(name);
    }
    assert.deepEqual(missing, []);
  });

  test('模板里没有 Python 文件，也没有 doctor.py、radar.py 和 tests/', () => {
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const d of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, d.name);
        if (d.isDirectory()) walk(p);
        else if (['.py', '.pyc'].includes(extname(d.name)) || d.name === '__pycache__') found.push(relative(TEMPLATE, p));
      }
    };
    walk(TEMPLATE);
    assert.deepEqual(found, []);
    for (const gone of ['scripts/doctor.py', 'scripts/radar.py', 'config/radar.json', 'tests']) assert.ok(!existsSync(join(TEMPLATE, gone)), gone);
    assert.ok(!existsSync(join(TEMPLATE, 'scripts/remotion/vc-studio-bridge.ts')), 'Studio 桥接搬进了底座，模板里不再带');
  });

  test('规则里不叫人跑 python3、不要求本地提交（上游 Skill 和 fde 历史范例不查）', () => {
    const found: string[] = [];
    for (const path of ownFiles(['.md', '.json', '.yaml'])) {
      const rel = relative(TEMPLATE, path);
      if (HISTORY.test(rel)) continue;
      const text = readFileSync(path, 'utf8');
      for (const term of ['python3', 'git commit', 'git add', '本地提交', '收尾与提交', '不进 Git']) {
        if (term === '本地提交' ? /(?<!不做)本地提交/.test(text) : text.includes(term)) found.push(`${rel}: ${term}`);
      }
      for (const term of ['teardown.py', 'talking_cut.py', 'doctor.py', 'voiceover.py', 'extract_text.py', 'radar.py', 'vc.py']) {
        if (text.includes(term)) found.push(`${rel}: ${term}`);
      }
    }
    assert.deepEqual(found, []);
  });

  test('规则里不叫人装依赖、跑 npm／npx（App 不带 npm，Remotion 底座随 App 带着；上游 Skill 和 fde 历史范例不查）', () => {
    const found: string[] = [];
    const install = /\bnpm (?:i|install|ci|run|exec)\b|\bnpx [@\w]|\b(?:pnpm|yarn|bun) (?:add|install)\b|vc-studio-bridge|\[画面选中\]/;
    for (const path of ownFiles(['.md', '.json', '.yaml'])) {
      const rel = relative(TEMPLATE, path);
      if (HISTORY.test(rel)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (install.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
        });
    }
    assert.deepEqual(found, []);
  });

  test('放行清单没有 python3 和 git；vc、ffmpeg、ffprobe、vc-render、vc-studio、联网照旧，没有 lark-cli，压缩后补状态的 hook 照旧', () => {
    const settings = JSON.parse(readFileSync(join(TEMPLATE, '.claude/settings.json'), 'utf8'));
    const allow: string[] = settings.permissions.allow;
    assert.deepEqual(allow.filter((r) => /^Bash\((python|git)\b/.test(r)), []);
    for (const rule of ['Bash(vc:*)', 'Bash(ffmpeg:*)', 'Bash(ffprobe:*)', 'Bash(vc-render:*)', 'Bash(vc-studio:*)', 'WebSearch', 'WebFetch']) assert.ok(allow.includes(rule), rule);
    assert.ok(!allow.includes('Bash(lark-cli:*)'));
    assert.equal(settings.autoCompactWindow, 200000);
    assert.deepEqual(settings.hooks, { SessionStart: [{ matcher: 'compact', hooks: [{ type: 'command', command: 'vc context --hook' }] }] });
  });

  test('不带拿掉的 Skill（.agents/skills 和 .claude/skills 都没有），remotion-* 只留 remotion-best-practices', () => {
    const found: string[] = [];
    for (const dir of ['.agents/skills', '.claude/skills']) {
      for (const name of readdirSync(join(TEMPLATE, dir))) if (DROPPED.test(name)) found.push(`${dir}/${name}`);
    }
    assert.deepEqual(found, []);
    assert.ok(statSync(join(TEMPLATE, '.agents/skills/remotion-best-practices/remotion-captions/REFERENCE.md')).isFile(), '子 Skill 嵌在路由里');
    const rules = ['AGENTS.md', 'README.md', '.agents/skills/short-video-sop/SKILL.md'].map((f) => readFileSync(join(TEMPLATE, f), 'utf8')).join('\n');
    assert.ok(!rules.includes('.agents/skills/social-trend-radar'), '规则里不再指向趋势研究 Skill');
  });

  test('规则、Skill 和模板里不再点名拿掉的 Skill', () => {
    const found: string[] = [];
    for (const path of ownFiles(['.md', '.json', '.yaml'])) {
      const rel = relative(TEMPLATE, path);
      if (HISTORY.test(rel)) continue;
      let text = readFileSync(path, 'utf8');
      // 模板说明里“不带什么”那几行就是在列拿掉的东西，点名是对的；别处照查
      if (rel === 'README.md') text = text.split('\n').filter((line) => !line.includes('拿掉')).join('\n');
      for (const name of DROPPED_NAMES) if (text.includes(name)) found.push(`${rel}: ${name}`);
      // 独立的 remotion-* 子 Skill 不在了：点名时要写成 remotion-best-practices/<子 Skill>/REFERENCE.md
      const standalone = [
        /skills\/remotion-(?!best-practices)[a-z-]+/g,
        /(?<!remotion-best-practices\/)(?<![\w-])remotion-(captions|create|docs|interactivity|maps|markup|multimedia|render|saas|studio|upgrade)\//g,
      ];
      for (const re of standalone) for (const m of text.matchAll(re)) found.push(`${rel}: ${m[0]}`);
    }
    assert.deepEqual(found, []);
  });

  test('runner 点名的 Skill 都在模板里：进度说法覆盖每个项目 Skill，动作说明里提到的都还在', () => {
    const skills = readdirSync(join(TEMPLATE, '.agents/skills')).filter((n) => existsSync(join(TEMPLATE, '.agents/skills', n, 'SKILL.md')));
    assert.deepEqual(Object.keys(SKILL_STATUS).sort(), skills.filter((n) => !n.startsWith('remotion-')).sort());
    const named = new Set(Object.values(INTENTS).flatMap((s) => s.prompt.match(/(?<![\w-])(?:video-[a-z-]*[a-z]|short-video-sop|humanizer-zh|remotion-[a-z-]*[a-z])(?![\w-])/g) ?? []));
    assert.ok(named.size > 0);
    assert.deepEqual([...named].filter((n) => !skills.includes(n)), []);
  });

  test('开源本机版：不再提桌面 App、飞书、登录和自带程序（上游 Skill 不查）', () => {
    const found: string[] = [];
    const gone = [/飞书/, /lark/i, /feishu/i, /桌面 ?App/, /VideoMaster/i, /App ?(里|自带|带的|带着|的视频|上|启动)/, /重装 ?App/, /升级 App/, /随 App/];
    for (const path of ownFiles(['.md', '.json', '.yaml'])) {
      const rel = relative(TEMPLATE, path);
      if (HISTORY.test(rel)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const re of gone) if (re.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
        });
    }
    assert.deepEqual(found, []);
  });

  test('模式只剩按视频的快速、专家：不再出现 boss模式、流程模式和动作 to_expert，标记表用新写法（上游 Skill 不查）', () => {
    const found: string[] = [];
    const gone = [/boss\s*模式/i, /\[boss模式\]/, /流程模式/, /\[流程模式\]/, /to_expert/, /boss／流程/];
    for (const path of ownFiles(['.md', '.json', '.yaml'])) {
      const rel = relative(TEMPLATE, path);
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          for (const re of gone) if (re.test(line)) found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
        });
    }
    assert.deepEqual(found, []);
    // 标记表和 runner 实际加的标记一致（apps/runner/src/prompt.ts 的 buildPrompt）
    const agents = readFileSync(join(TEMPLATE, 'AGENTS.md'), 'utf8');
    const section = agents.split(/^## /m).find((s) => s.startsWith('入口和模式\n'));
    assert.ok(section, 'AGENTS.md 有“入口和模式”一节');
    const modes: Mode[] = ['fast', 'expert'];
    const tags = modes.map((m) => buildPrompt('', m, []).split('\n')[0]);
    assert.deepEqual(tags, ['[网页输入][快速模式]', '[网页输入][专家模式]']);
    for (const tag of tags) assert.ok(section.includes(`\`${tag}\``), `标记表里要有 ${tag}`);
  });

  test('AGENTS.md 的“模型能力”和 runner 加进系统提示词的“[模型能力]”一致', () => {
    const agents = readFileSync(join(TEMPLATE, 'AGENTS.md'), 'utf8');
    const section = agents.split(/^## /m).find((s) => s.startsWith('模型能力\n'));
    assert.ok(section, 'AGENTS.md 有“模型能力”一节');
    assert.ok(section.includes('[模型能力]'));
    const note = capabilityNote({ vision: false, webSearch: false })!;
    const lines = note.split('\n').slice(1);
    assert.equal(lines.length, 2);
    for (const line of lines) assert.ok(section.includes(line), `AGENTS.md 里要有原话：${line}`);
  });
});
