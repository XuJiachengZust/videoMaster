// vc：客户库命令（工作区里的 agent 用，不直接写 SQL）。接口见 docs/mvp.md“vc 命令”。
// 成功：stdout 最后一行是 JSON（前面可能有给人看的几行），退出码 0；失败：stderr 说明原因，退出码非 0。
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addAccount, addContent, addIp, contentFiles, getAccount, getContent, getIp, hasStudioProject, listAccounts, listContents, listIps, setContent, setIp } from '../db/archive.ts';
import { checkWorkspace } from '../db/check.ts';
import { openDb, VcError, type Db } from '../db/db.ts';
import { cancelDecision, closeDecision, decisionBlock, listDecisions, openDecision, type Decision } from '../db/decisions.ts';
import { addStyle, getStyle, listStyles, previewPath, previewStyle, printStyle, resolveStyle, styleUsers, themeOwner } from '../db/styles.ts';
import { changeTheme, listFonts, makeFontSheet, saveTheme, viewTheme, type Theme, type ThemeChanged, type ThemeView } from '../db/themes.ts';
import { importUsageFile, summarizeUsage } from '../db/usage.ts';
import { getMaterial, linkMaterial, loadMaterials } from '../db/records.ts';
import { runFetch } from '../fetch/run.ts';
import { exitCodeFor, type ErrorCode } from '../fetch/types.ts';
import { addKnowledge, KnowledgeError } from '../knowledge/add.ts';
import { setKnowledgeScope } from '../knowledge/scope.ts';
import type { KnowledgeDeps } from '../knowledge/common.ts';
import { releaseVideo } from '../knowledge/pipeline.ts';
import { knowledgeDetail, knowledgeText, listLine, showLines, statusName } from '../knowledge/view.ts';
import { pending, type Material } from '../material.ts';
import { context, history, historyLines } from './history.ts';

export type Io = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  out: (text: string) => void;
  err: (text: string) => void;
  /** 知识库联网的地方（短链解析），测试里注入假的。 */
  knowledge?: KnowledgeDeps;
  /** 读 stdin（vc context --hook 读 hook 输入）；不给就读进程的 stdin。 */
  stdin?: () => string;
};

export const HELP = `vc：客户库命令（IP、账号、内容、决策、风格、知识库、用量）和工作区工具。工作区取 VC_WORKSPACE，缺省往上找含 .video-core/ 的目录。
成功时 stdout 最后一行是 JSON；失败退出码非 0，stderr 说明原因。

vc ip add --name <名字> [--doc <路径>]          （没给 --doc 记为 operations/ips/<IP>.md）
vc ip set <IP> [--name <名字>] [--doc <路径>] [--style <风格>]
vc ip list | vc ip show <IP>
vc account add --ip <IP> --platform douyin|xiaohongshu|shipinhao --handle <账号名> [--url <链接>]
vc account list [--ip <IP>]
vc content add --title <标题> [--ip <IP>] [--account <ACC>] [--platform <平台>]
vc content set <CNT> [--title <标题>] [--stage <阶段>] [--status <状态>] [--next <下一步>] [--ip <IP>] [--account <ACC>] [--platform <平台>] [--style <风格>]
               [--mode fast|expert]   （fast 快速模式，vc-render 出片；expert 专家模式，data/media/<CNT>/studio/ 工程，vc-studio 出片；
                                      已经有专家工程的不能改回 fast。客户在视频面板里切，数字员工一般不用改）
vc content list | vc content show <CNT>
vc decide open --kind 选题|脚本|成片|其他 [--content <CNT>] --title <标题> --question <问题>
               [--snapshot <文件>]... [--option <id>=<文字>[:<说明>]]... [--allow-text]
               （脚本、成片类带 --content 时把内容状态改为“待确认”）
vc decide close <DEC> --words <客户原话> [--option <id>] --source 网页 [--actor <谁>] [--session <会话>]
               （--option confirm 是确认：脚本、成片类把内容状态改为“已确认”；要改的不带 --option）
vc decide cancel <DEC> [--reason <原因>]
vc decide list [--content <CNT>] [--status 待决定|已决定|作废]
vc style list                                       （内置四种 + 本工作区的模板，标出各 IP 的默认）
vc style show <风格>
vc style add --name <名字> --file <json> [--doc <md>] [--source <来源>]   （先 vc-render --check-style，通过才登记）
vc style preview <风格> [--frame <图片或视频> [--at-ms <毫秒>]] [--layout avatar|split]
               （生成 data/media/_styles/<风格>.jpg；--layout 出头像版式、上下分屏版式的样子，存成 <风格>-<版式>.jpg）
vc style resolve <CNT>                              （内容上的 → IP 的 → clean）
vc theme fonts                                      （字体库，同时出预览图 data/media/_styles/fonts.jpg）
vc theme show <CNT|IP>                              （现在的主题：用的风格或专家工程的 theme.json、base、覆盖了哪些字段）
vc theme set <CNT|IP> <字段>=<值> ...                （字段是风格 schema 的路径，如 fonts.title=wenkai colors.accent=#FF7A1A captions.fontSize=72；
               值按 schema 解析，也可以写 JSON；先 vc-render --check-style，不通过不改。快速模式的视频和 IP 改它自己的主题（没有就新建一个 STY 指过去），
               专家模式的视频改 data/media/<CNT>/studio/theme.json）
vc theme reset <CNT|IP> [<字段> ...]                （去掉这些字段的覆盖；不给字段就全去掉）
vc theme save <CNT|IP> --name <名字>                （把现在的主题存成新的客户模板 STY，别的视频和 IP 可以直接用）
vc knowledge add "<链接或分享文案>" [--scope <CNT>] [--refetch] [--wait [--timeout <秒，缺省 1800>]]
               （平台视频或网页文章进知识库，后台导入；已有的直接返回那一条。--wait 等处理完：
               退出码 0 好了、2 需要客户上传（把 customer_message 原样发给客户）、3 链接不支持、4 网络错误、5 等超时）
vc knowledge list [--origin upload|link|article] [--scope <CNT>] [--q <关键词>]
vc knowledge show <编号>                             （元数据、处理状态、文字文件、联系表；重新导入的原视频路径）
vc knowledge text <编号>                             （字幕／转写按时间、文章正文，给数字员工直接读）
vc knowledge link <编号> --to <CNT 或 STY>           （记下这条资料用在了哪里）
vc knowledge set <编号> --scope <CNT 或 _inbox>      （改归属视频，只改记录，文件不搬）
vc knowledge release <编号>                          （删掉 --refetch 重新导入的视频和单张抽帧；不 release 也最多留 6 小时）
vc fetch <链接或整段分享文案> --out <目录>         （底层的视频导入，一般走 vc knowledge add；退出码 0 成功、2 请客户上传、3 链接不支持、4 网络错误）
vc usage
vc check
vc history [--content <CNT>] [--session <会话>] [--q <关键词>] [--limit <条数，缺省 20>]
               （以前对话里客户原话和数字员工的回复，最近的 N 条；--content 查涉及这条视频的所有对话，--q 的几个词都要有）
vc context [--session <会话>] [--hook]
               （现在的状态：会话绑的视频的阶段、待决定的决策、成果文件、成片版本；没绑就列在做的视频。
               --hook 给 SessionStart hook 用：从 stdin 读 session_id，只打印给数字员工看的几行）


工具（改写自模板里原来的 Python 脚本：参数和给人看的输出照旧，最后一行 JSON）：
vc workspace init <目录>                             （从模板建工作区，目录要是空的；模板目录取 VC_TEMPLATE_DIR，缺省是仓库里的 template/）
vc workspace upgrade [目录] [--force]                （按模板更新规则、Skill 和脚本，不碰 operations/ data/ reports/；你改过的文件跳过并列出来，--force 覆盖）
vc doctor [teardown|edit] [CNT-XXXX]                 （查 ffmpeg、ffprobe、whisper-cli、转写模型、vc-render、vc-studio、字体库、node，给了 CNT 再查它的专家工程；缺必需项退出码 1）
vc teardown <视频> …                                  （对标拆解：切镜抽帧、联系表、转写；缺 whisper 退出码 3）
vc cut plan|render|captions …                        （口播粗剪：建粗剪任务、出粗剪片、出对齐粗剪片的字幕）
vc voiceover count "<口播文本>" […] | vc voiceover count --file <文件>
                                                     （字数，按每秒 4.5～5 字估算朗读秒数）
vc voiceover compare <脚本.md> <分镜.md>              （分镜里每条“- 口播：”是否逐句出自脚本；不一致退出码 1）
vc extract-text <文件.docx|文件.pptx> […] [--out <文件>]
                                                     （抽出 Word、PPT 里的文字；PDF、图片直接读）

阶段：选题 脚本 录制 剪辑 成片 已交付；状态：进行中 待确认 已确认 暂停 取消。
风格：clean 简洁口播、knowledge 知识卡片、variety 综艺花字、business 商务稳重，或 STY-XXXX；--style "" 清空。
模式：fast 快速模式（缺省）、expert 专家模式。
`;

class UsageError extends VcError {}

/** positionals：要几个；rest：至少一个、个数不限（vc fetch 的整段文案没加引号时会被拆开）。 */
type Spec = { strings?: string[]; multi?: string[]; bools?: string[]; positionals?: number; rest?: boolean };
type Parsed = { opts: Record<string, string | undefined>; multi: Record<string, string[]>; bools: Record<string, boolean>; pos: string[] };

/** 简单的参数解析：--名字 值 或 --名字=值；值总是取下一个参数（哪怕以 - 开头，客户原话可能就是这样）。 */
export function parseArgs(args: string[], spec: Spec): Parsed {
  const strings = new Set(spec.strings ?? []);
  const multis = new Set(spec.multi ?? []);
  const boolset = new Set(spec.bools ?? []);
  const out: Parsed = { opts: {}, multi: {}, bools: {}, pos: [] };
  for (const m of multis) out.multi[m] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.pos.push(...args.slice(i + 1));
      break;
    }
    if (!a.startsWith('--') || a === '--') {
      out.pos.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq >= 0 ? eq : undefined);
    const inline = eq >= 0 ? a.slice(eq + 1) : undefined;
    if (boolset.has(name)) {
      if (inline !== undefined) throw new UsageError(`--${name} 不带值`);
      out.bools[name] = true;
      continue;
    }
    if (!strings.has(name) && !multis.has(name)) throw new UsageError(`不认识的参数 --${name}`);
    const value = inline ?? args[++i];
    if (value === undefined) throw new UsageError(`--${name} 要带值`);
    if (multis.has(name)) out.multi[name].push(value);
    else if (out.opts[name] !== undefined) throw new UsageError(`--${name} 只能给一次`);
    else out.opts[name] = value;
  }
  if (spec.rest) {
    if (!out.pos.length) throw new UsageError('缺少链接');
    return out;
  }
  const want = spec.positionals ?? 0;
  if (out.pos.length > want) throw new UsageError(`多余的参数：${out.pos.slice(want).join(' ')}`);
  if (out.pos.length < want) throw new UsageError('缺少编号');
  return out;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** VC_WORKSPACE，或从当前目录往上找含 .video-core/ 的目录。 */
export function findWorkspace(cwd: string, env: NodeJS.ProcessEnv): string {
  const given = env.VC_WORKSPACE?.trim();
  if (given) {
    const ws = resolve(cwd, given);
    if (!isDir(ws)) throw new VcError(`VC_WORKSPACE 不存在：${ws}`);
    return realpathSync(ws);
  }
  let dir = resolve(cwd);
  for (;;) {
    if (isDir(join(dir, '.video-core'))) return realpathSync(dir);
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new VcError('找不到工作区：设 VC_WORKSPACE，或在含 .video-core/ 的目录里运行');
}

/** raw：只打印 lines，不打最后一行 JSON（vc context --hook 的输出直接进数字员工的上下文）。 */
type Output = { lines?: string[]; json: unknown; warnings?: string[]; raw?: boolean };

const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - [...s].length));

function mustMaterial(db: Db, id: string): Material {
  const m = getMaterial(db, id);
  if (!m) throw new VcError(`没有 ${id} 这条资料（vc knowledge list 看有哪些）`);
  return m;
}

/** vc knowledge show／add 的 JSON：记录、原视频路径、meta.json（全文用 vc knowledge text 看）。 */
function showJson(ws: string, m: Material) {
  const { text: _text, ...rest } = knowledgeDetail(ws, m);
  return rest;
}

function decisionLine(d: Decision): string {
  return [d.id, d.kind, d.status, d.content ?? '—', d.title, d.page].join('  ');
}

function run(cmd: string, sub: string | undefined, args: string[], db: Db, ws: string, io: Io): Output {
  const key = sub ? `${cmd} ${sub}` : cmd;
  switch (key) {
    case 'ip add': {
      const a = parseArgs(args, { strings: ['name', 'doc'] });
      const { ip, warnings } = addIp(db, ws, { name: a.opts.name ?? '', doc: a.opts.doc, cwd: io.cwd });
      return { json: { id: ip.id, doc: ip.doc }, warnings };
    }
    case 'ip set': {
      const a = parseArgs(args, { strings: ['name', 'doc', 'style'], positionals: 1 });
      const { ip, warnings } = setIp(db, ws, a.pos[0], { name: a.opts.name, doc: a.opts.doc, style: a.opts.style, cwd: io.cwd });
      return { json: ip, warnings };
    }
    case 'ip list': {
      parseArgs(args, {});
      const ips = listIps(db);
      return { lines: ips.map((i) => [i.id, i.name, i.doc ?? '', i.style ? `风格 ${i.style}` : ''].filter(Boolean).join('  ')), json: ips };
    }
    case 'ip show': {
      const a = parseArgs(args, { positionals: 1 });
      const ip = getIp(db, a.pos[0]);
      if (!ip) throw new VcError(`没有 ${a.pos[0]} 这个 IP`);
      const accounts = listAccounts(db, ip.id);
      const contents = listContents(db, { ip: ip.id });
      return {
        lines: [[ip.id, ip.name, ip.doc ?? '', ip.style ? `风格 ${ip.style}` : ''].filter(Boolean).join('  '), ...accounts.map((x) => `  账号 ${x.id}  ${x.platform}  ${x.handle}`), ...contents.map((c) => `  内容 ${c.id}  ${c.stage}/${c.status}  ${c.title}`)],
        json: { ip, accounts, contents },
      };
    }
    case 'account add': {
      const a = parseArgs(args, { strings: ['ip', 'platform', 'handle', 'url'] });
      const acc = addAccount(db, { ip: a.opts.ip ?? '', platform: a.opts.platform ?? '', handle: a.opts.handle ?? '', url: a.opts.url });
      return { json: { id: acc.id } };
    }
    case 'account list': {
      const a = parseArgs(args, { strings: ['ip'] });
      const accounts = listAccounts(db, a.opts.ip);
      return { lines: accounts.map((x) => `${x.id}  ${x.ip}  ${x.platform}  ${x.handle}${x.url ? `  ${x.url}` : ''}`), json: accounts };
    }
    case 'content add': {
      const a = parseArgs(args, { strings: ['title', 'ip', 'account', 'platform'] });
      const c = addContent(db, ws, { title: a.opts.title ?? '', ip: a.opts.ip, account: a.opts.account, platform: a.opts.platform });
      return { json: { id: c.id, dir: c.dir } };
    }
    case 'content set': {
      const a = parseArgs(args, { strings: ['title', 'stage', 'status', 'next', 'ip', 'account', 'platform', 'style', 'mode'], positionals: 1 });
      return { json: setContent(db, ws, a.pos[0], a.opts) };
    }
    case 'content list': {
      parseArgs(args, {});
      const contents = listContents(db);
      const w = Math.max(0, ...contents.map((c) => `${c.stage}/${c.status}`.length));
      return {
        lines: contents.map((c) =>
          [c.id, pad(`${c.stage}/${c.status}`, w), c.title, c.ip ?? '', c.account ?? '', c.style ? `风格 ${c.style}` : '', c.mode === 'expert' ? '专家模式' : '', c.next ? `下一步：${c.next}` : ''].filter(Boolean).join('  '),
        ),
        json: contents,
      };
    }
    case 'content show': {
      const a = parseArgs(args, { positionals: 1 });
      const content = getContent(db, a.pos[0]);
      if (!content) throw new VcError(`没有 ${a.pos[0]} 这条内容`);
      const ip = content.ip ? getIp(db, content.ip) : null;
      const account = content.account ? getAccount(db, content.account) : null;
      const decisions = listDecisions(db, { content: content.id });
      const files = contentFiles(ws, content.dir);
      const style = resolveStyle(db, content.id);
      return {
        lines: [
          `${content.id}  ${content.title}`,
          `  阶段 ${content.stage}，状态 ${content.status}${content.next ? `，下一步：${content.next}` : ''}`,
          `  IP ${ip ? `${ip.id} ${ip.name}` : '—'}；账号 ${account ? `${account.id} ${account.platform} ${account.handle}` : '—'}；平台 ${content.platform ?? '—'}；风格 ${style.style}（${{ content: '这条指定', ip: 'IP 默认', default: '缺省' }[style.from]}）`,
          `  ${
            content.mode !== 'expert'
              ? '快速模式（vc-render 出片）'
              : hasStudioProject(ws, content.id)
                ? `专家模式（工程 data/media/${content.id}/studio/，vc-studio 出片）`
                : `专家模式（还没有专家工程：到剪辑时先照快速模式写好 edit/props.json，再 vc-studio new ${content.id} --from props）`
          }`,
          `  目录 ${content.dir}`,
          ...files.map((f) => `    ${f}`),
          ...decisions.map((d) => `  决策 ${decisionLine(d)}`),
        ],
        json: { content, ip, account, style, mode: content.mode, decisions, files },
      };
    }
    case 'decide open': {
      const a = parseArgs(args, { strings: ['kind', 'content', 'title', 'question'], multi: ['snapshot', 'option'], bools: ['allow-text'] });
      const d = openDecision(db, ws, {
        kind: a.opts.kind ?? '',
        content: a.opts.content,
        title: a.opts.title ?? '',
        question: a.opts.question ?? '',
        snapshots: a.multi.snapshot,
        options: a.multi.option,
        allowText: Boolean(a.bools['allow-text']),
        cwd: io.cwd,
        env: io.env,
      });
      return { lines: [decisionBlock(d)], json: d };
    }
    case 'decide close': {
      const a = parseArgs(args, { strings: ['words', 'option', 'source', 'actor', 'session'], positionals: 1 });
      const out = closeDecision(db, ws, {
        id: a.pos[0],
        words: a.opts.words ?? '',
        option: a.opts.option,
        source: a.opts.source ?? '',
        actor: a.opts.actor,
        session: a.opts.session,
      });
      const warnings = out.pageError ? [`已记进库，但决策页没写成：${out.pageError}`] : [];
      return {
        lines: [`${out.decision.id} 已决定${out.contentStatus ? `，${out.decision.content} 改为${out.contentStatus}` : ''}`],
        json: { ...out.decision, contentStatus: out.contentStatus },
        warnings,
      };
    }
    case 'decide cancel': {
      const a = parseArgs(args, { strings: ['reason'], positionals: 1 });
      const out = cancelDecision(db, ws, { id: a.pos[0], reason: a.opts.reason });
      return { json: out.decision, warnings: out.pageError ? [`已记进库，但决策页没写成：${out.pageError}`] : [] };
    }
    case 'decide list': {
      const a = parseArgs(args, { strings: ['content', 'status'] });
      const list = listDecisions(db, { content: a.opts.content, status: a.opts.status });
      return { lines: list.map(decisionLine), json: list };
    }
    case 'style list': {
      parseArgs(args, {});
      const styles = listStyles(db).map((st) => ({ ...st, defaultFor: styleUsers(db, st.id).ips }));
      return {
        lines: styles.map((st) =>
          [
            st.id,
            st.name,
            st.kind === 'builtin' ? '内置' : `基于 ${st.base}`,
            themeOwner(st) ? `${themeOwner(st)} 的专属主题（不拿来给别的视频用）` : '',
            st.defaultFor.length ? `默认：${st.defaultFor.join('、')}` : '',
          ]
            .filter(Boolean)
            .join('  '),
        ),
        json: styles,
      };
    }
    case 'style show': {
      const a = parseArgs(args, { positionals: 1 });
      const st = getStyle(db, a.pos[0]);
      if (!st) throw new VcError(`没有 ${a.pos[0]} 这个风格（vc style list 看有哪些）`);
      const users = styleUsers(db, st.id);
      let spec: unknown = null;
      if (st.file) {
        try {
          spec = JSON.parse(readFileSync(join(ws, st.file), 'utf8'));
        } catch {
          spec = null;
        }
      }
      const preview = previewPath(st.id);
      const merged = printStyle(ws, process.env, st.id);
      const json = { ...st, defaultFor: users.ips, contents: users.contents, preview: existsSync(join(ws, preview)) ? preview : null, ...(st.file ? { spec } : {}), style: merged.style, ...(merged.style ? {} : { styleError: merged.why }) };
      return {
        lines: [
          `${st.id}  ${st.name}  ${st.kind === 'builtin' ? '内置' : `自定义，基于 ${st.base}`}`,
          ...(st.file ? [`  文件 ${st.file}${spec ? '' : '（读不到）'}`] : []),
          ...(st.doc ? [`  说明 ${st.doc}`] : []),
          ...(st.source ? [`  来源 ${st.source}`] : []),
          `  预览 ${json.preview ?? '还没生成（vc style preview）'}`,
          `  IP 默认：${users.ips.join('、') || '—'}；内容指定：${users.contents.join('、') || '—'}`,
        ],
        json,
      };
    }
    case 'style add': {
      const a = parseArgs(args, { strings: ['name', 'file', 'doc', 'source'] });
      const st = addStyle(db, ws, { name: a.opts.name ?? '', file: a.opts.file ?? '', doc: a.opts.doc, source: a.opts.source, cwd: io.cwd, env: io.env });
      return { json: { id: st.id, file: st.file, doc: st.doc } };
    }
    case 'style preview': {
      const a = parseArgs(args, { strings: ['frame', 'at-ms', 'layout'], positionals: 1 });
      return { json: previewStyle(db, ws, { id: a.pos[0], frame: a.opts.frame, atMs: a.opts['at-ms'], layout: a.opts.layout, cwd: io.cwd, env: io.env }) };
    }
    case 'style resolve': {
      const a = parseArgs(args, { positionals: 1 });
      return { json: resolveStyle(db, a.pos[0]) };
    }
    case 'knowledge list': {
      const a = parseArgs(args, { strings: ['origin', 'scope', 'q'] });
      if (a.opts.origin && !['upload', 'link', 'article'].includes(a.opts.origin)) throw new UsageError('--origin 只能是 upload、link 或 article');
      const items = loadMaterials(db, { origin: a.opts.origin, scope: a.opts.scope, q: a.opts.q });
      return { lines: items.length ? items.map(listLine) : ['没有符合的资料'], json: items };
    }
    case 'knowledge show': {
      const a = parseArgs(args, { positionals: 1 });
      const m = mustMaterial(db, a.pos[0]);
      return { lines: showLines(knowledgeDetail(ws, m)), json: showJson(ws, m) };
    }
    case 'knowledge text': {
      const a = parseArgs(args, { positionals: 1 });
      const m = mustMaterial(db, a.pos[0]);
      const text = knowledgeText(ws, m);
      if (!text) {
        if (pending(m)) throw new VcError(`${m.id} 还在${statusName(m.status)}，等处理完再读（vc knowledge show ${m.id} 看进度）`);
        const why = m.steps.find((st) => st.name === '抽文字' && st.status !== 'done')?.detail;
        throw new VcError(`${m.id} 没有文字（状态 ${statusName(m.status)}${why ? `；${why}` : ''}${m.customerMessage ? `；customer_message：${m.customerMessage}` : ''}）`);
      }
      return { lines: [text], json: { id: m.id, title: m.title ?? m.name, texts: m.texts, chars: [...text].length } };
    }
    case 'knowledge link': {
      const a = parseArgs(args, { strings: ['to'], positionals: 1 });
      const m = mustMaterial(db, a.pos[0]);
      const to = a.opts.to?.trim() ?? '';
      if (/^CNT-\d{4,}$/.test(to)) {
        if (!getContent(db, to)) throw new VcError(`没有 ${to} 这条内容`);
      } else if (/^STY-\d{4,}$/.test(to)) {
        if (!getStyle(db, to)) throw new VcError(`没有 ${to} 这个模板`);
      } else throw new UsageError('--to 要是 CNT-XXXX 或 STY-XXXX');
      const added = linkMaterial(db, m.id, to);
      const usedBy = mustMaterial(db, m.id).usedBy;
      return { lines: [`${m.id} ${added ? '记下' : '之前已经记过'}用在 ${to}；现在用在 ${usedBy.join('、')}`], json: { id: m.id, usedBy } };
    }
    case 'knowledge set': {
      const a = parseArgs(args, { strings: ['scope'], positionals: 1 });
      if (a.opts.scope === undefined) throw new UsageError('缺少 --scope <CNT-XXXX 或 _inbox>');
      const before = mustMaterial(db, a.pos[0]);
      const m = setKnowledgeScope(db, before.id, a.opts.scope);
      const line = before.scope === m.scope ? `${m.id} 本来就归在 ${m.scope}` : `${m.id} 从 ${before.scope} 归到 ${m.scope}（文件没搬）`;
      return { lines: [line], json: showJson(ws, m) };
    }
    case 'knowledge release': {
      const a = parseArgs(args, { positionals: 1 });
      const m = mustMaterial(db, a.pos[0]);
      if (m.origin !== 'link') throw new VcError(`${m.id} 不是链接导入的视频；客户自己上传的文件不删`);
      if (pending(m)) throw new VcError(`${m.id} 正在${statusName(m.status)}，等处理完再 release`);
      const had = Boolean(m.outputs.video) || !m.videoDeleted;
      const out = releaseVideo(db, ws, m, '用完了');
      return { lines: [had ? `${m.id} 的原视频和单张抽帧已删` : `${m.id} 的原视频之前就删了`], json: showJson(ws, out) };
    }
    case 'usage': {
      parseArgs(args, {});
      importUsageFile(db, ws);
      const u = summarizeUsage(db);
      return {
        lines: [`花费 $${u.totalCostUsd}，${u.turns} 轮；渲染 ${u.renders} 次，成片 ${u.renderSeconds} 秒，渲染用时 ${u.renderWallSeconds} 秒`],
        json: u,
      };
    }
    case 'history': {
      const a = parseArgs(args, { strings: ['content', 'session', 'q', 'limit'] });
      const limit = a.opts.limit === undefined ? 20 : Number(a.opts.limit);
      if (!Number.isInteger(limit) || limit < 1) throw new UsageError(`--limit 要正整数：${a.opts.limit}`);
      const items = history(db, ws, io.env, { content: a.opts.content, session: a.opts.session, q: a.opts.q, limit });
      return { lines: historyLines(items), json: items };
    }
    case 'context': {
      const a = parseArgs(args, { strings: ['session'], bools: ['hook'] });
      let session = a.opts.session ?? null;
      if (a.bools.hook && !session) {
        try {
          const input = JSON.parse((io.stdin ?? (() => readFileSync(0, 'utf8')))() || '{}');
          session = typeof input?.session_id === 'string' ? input.session_id : null;
        } catch {
          session = null;
        }
      }
      const out = context(db, ws, session);
      return a.bools.hook ? { lines: ['[压缩前面的对话之后补的最新状态]', ...out.lines], json: null, raw: true } : out;
    }
    case 'check': {
      parseArgs(args, {});
      const problems = checkWorkspace(db, ws);
      return {
        lines: problems.length ? [...problems.map((p) => `[${p.kind}] ${p.text}`), `发现 ${problems.length} 个问题`] : ['没发现问题'],
        json: { ok: problems.length === 0, problems },
      };
    }
    default:
      throw new UsageError(`不认识的命令：vc ${key}（vc help 看用法）`);
  }
}

const SUBS: Record<string, string[]> = {
  ip: ['add', 'set', 'list', 'show'],
  account: ['add', 'list'],
  content: ['add', 'set', 'list', 'show'],
  decide: ['open', 'close', 'cancel', 'list'],
  style: ['list', 'show', 'add', 'preview', 'resolve'],
  theme: ['fonts', 'show', 'set', 'reset', 'save'],
  knowledge: ['add', 'list', 'show', 'text', 'link', 'set', 'release'],
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** --wait 缺省最多等多久（秒）：长视频要转写，给足 30 分钟。 */
export const WAIT_SECONDS = 1800;
export const WAIT_TIMEOUT_EXIT = 5;

/** 条目的结果对应的退出码：好了 0，需要客户上传按 vc fetch 的规则（2／3／4），处理出错 1。 */
function itemExit(m: Material): number {
  if (m.status === 'needs_upload') return exitCodeFor((m.errorCode as ErrorCode | null) ?? 'parse_changed');
  if (m.status === 'error') return 1;
  return 0;
}

/** vc knowledge add：异步（短链要解析一跳；--wait 要等 runner 处理完）。 */
async function knowledgeAddCommand(args: string[], io: Io): Promise<number> {
  let db: Db | null = null;
  try {
    const a = parseArgs(args, { strings: ['scope', 'timeout'], bools: ['refetch', 'wait'], rest: true });
    const timeout = a.opts.timeout === undefined ? WAIT_SECONDS : Number(a.opts.timeout);
    if (!Number.isFinite(timeout) || timeout <= 0) throw new UsageError('--timeout 要是正数（秒）');
    const ws = findWorkspace(io.cwd, io.env);
    db = openDb(ws);
    const input = { text: a.pos.join(' '), scope: a.opts.scope, refetch: Boolean(a.bools.refetch), env: io.env };
    let out = await addKnowledge(db, ws, input, io.knowledge);
    let item = out.item;
    const until = Date.now() + timeout * 1000;
    let timedOut = false;
    if (a.bools.wait) {
      for (;;) {
        while (pending(item) && Date.now() < until) {
          await sleep(500);
          item = mustMaterial(db, item.id);
        }
        if (pending(item)) {
          timedOut = true;
          break;
        }
        // 要重新导入、但刚才那条还在导入：导入完了再排一次重新导入
        if (input.refetch && item.origin === 'link' && item.status === 'done' && !item.outputs.video && out.note?.startsWith('正在导入')) {
          out = await addKnowledge(db, ws, input, io.knowledge);
          item = out.item;
          continue;
        }
        break;
      }
    }
    const lines = showLines(knowledgeDetail(ws, item));
    if (out.note) lines.unshift(`${item.id}：${out.note}`);
    for (const line of lines) io.out(line + '\n');
    if (item.status === 'needs_upload') io.err(`${item.errorCode}：${item.customerMessage ?? ''}\n`);
    if (timedOut) io.err(`等了 ${timeout} 秒还没处理完（${statusName(item.status)}），过一会儿用 vc knowledge show ${item.id} 看\n`);
    io.out(JSON.stringify({ ...showJson(ws, item), added: out.created, note: out.note }) + '\n');
    return timedOut ? WAIT_TIMEOUT_EXIT : a.bools.wait ? itemExit(item) : item.status === 'needs_upload' ? itemExit(item) : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`${err.message}\n`);
      return 2;
    }
    if (err instanceof KnowledgeError) {
      io.err(`${err.message}\n${err.errorCode}：${err.customerMessage}\n`);
      io.out(JSON.stringify({ status: 'needs_upload', errorCode: err.errorCode, customerMessage: err.customerMessage }) + '\n');
      return 3;
    }
    io.err(`${err instanceof VcError ? '' : '出错了：'}${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    db?.close();
  }
}

const FROM_NAMES: Record<Theme['from'], string> = { content: '这条视频指定的风格', ip: 'IP 的默认风格', default: '缺省风格', studio: '专家工程' };

/** 覆盖的字段摊平成 fonts.title=wenkai 这样的一行一个。 */
function flatOverrides(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) return flatOverrides(v as Record<string, unknown>, path);
    return [`${path}=${typeof v === 'string' ? v : JSON.stringify(v)}`];
  });
}

function themeLines(t: ThemeView | ThemeChanged | Theme): string[] {
  const where = t.from === 'studio' ? `专家模式，${t.file ?? `data/media/${t.target}/studio/theme.json（还没建，改的时候建）`}` : `${t.style} ${t.name}，${FROM_NAMES[t.from]}`;
  const flat = flatOverrides(t.overrides);
  return [
    `${t.target} 的主题：${where}；基于 ${t.base}`,
    ...(t.from !== 'studio' && t.file ? [`  文件 ${t.file}`] : []),
    flat.length ? `  覆盖：${flat.join('  ')}` : '  没有覆盖（和基础风格一样）',
    ...('updatedProps' in t && t.updatedProps?.length ? [`  包装参数里的 style 已改成 ${t.style}：${t.updatedProps.join('、')}`] : []),
  ];
}

const useText = (use: unknown) => (Array.isArray(use) ? use.join('、') : typeof use === 'string' ? use : '');

/** vc theme：异步（要调 vc-render 取 schema、校验、出字体预览图）。 */
async function themeCommand(sub: string, args: string[], io: Io): Promise<number> {
  let db: Db | null = null;
  try {
    // set、reset 的参数是 <目标> 和若干 字段=值／字段，自己拆（值可能以 - 开头）
    const [target, ...rest] = args;
    const needTarget = () => {
      if (!target || target.startsWith('--')) throw new UsageError('缺少目标（视频编号 CNT-XXXX 或 IP 编号 IP-XXXX）');
      return target;
    };
    const ws = findWorkspace(io.cwd, io.env);
    db = openDb(ws);
    let out: Output;
    switch (sub) {
      case 'fonts': {
        parseArgs(args, {});
        const fonts = await listFonts(ws, io.env);
        const warnings: string[] = [];
        let preview: string | null = null;
        try {
          preview = await makeFontSheet(ws, io.env);
        } catch (err) {
          warnings.push(`字体预览图没出成：${err instanceof Error ? err.message : String(err)}`);
        }
        const w = Math.max(0, ...fonts.map((f) => [...f.id].length));
        out = {
          lines: [
            ...fonts.map((f) => [pad(f.id, w), f.name, useText(f.use), f.license ?? '', f.available ? '' : '缺字体文件（渲染时退回系统字体）'].filter(Boolean).join('  ')),
            ...(preview ? [`预览图 ${preview}`] : []),
          ],
          json: { fonts, preview },
          warnings,
        };
        break;
      }
      case 'show': {
        const a = parseArgs(args, { positionals: 1 });
        const view = await viewTheme(db, ws, io.env, a.pos[0]);
        out = { lines: themeLines(view), json: view, warnings: view.resolvedError ? [`没取到合并后的完整主题：${view.resolvedError}`] : [] };
        break;
      }
      case 'set': {
        const id = needTarget();
        if (!rest.length) throw new UsageError('缺少要改的字段：vc theme set <CNT|IP> <字段>=<值> ...');
        const set: Record<string, string> = {};
        for (const pair of rest) {
          const i = pair.indexOf('=');
          if (i <= 0) throw new UsageError(`要写成 <字段>=<值>：${pair}`);
          set[pair.slice(0, i).trim()] = pair.slice(i + 1);
        }
        const theme = await changeTheme(db, ws, io.env, id, { set });
        out = { lines: themeLines(theme), json: theme };
        break;
      }
      case 'reset': {
        const id = needTarget();
        const bad = rest.find((f) => f.startsWith('--') || f.includes('='));
        if (bad) throw new UsageError(`reset 只写字段名：${bad}`);
        const theme = await changeTheme(db, ws, io.env, id, { reset: rest.length ? rest : true });
        out = { lines: themeLines(theme), json: theme };
        break;
      }
      case 'save': {
        const a = parseArgs(args, { strings: ['name'], positionals: 1 });
        const st = await saveTheme(db, ws, io.env, a.pos[0], a.opts.name ?? '');
        out = { lines: [`存成了模板 ${st.id} ${st.name}（${st.file}）；别的视频和 IP 用 vc content set／vc ip set --style ${st.id}`], json: { id: st.id, name: st.name, base: st.base, file: st.file } };
        break;
      }
      default:
        throw new UsageError(`不认识的命令：vc theme ${sub}`);
    }
    for (const w of out.warnings ?? []) io.err(`注意：${w}\n`);
    for (const line of out.lines ?? []) io.out(line + '\n');
    io.out(JSON.stringify(out.json) + '\n');
    return 0;
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`${err.message}\n`);
      return 2;
    }
    io.err(`${err instanceof VcError ? '' : '出错了：'}${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    db?.close();
  }
}

/** vc fetch：异步；stdout 最后一行是 meta.json 的内容，失败时 stderr 写原因和给客户的话。 */
async function fetchCommand(args: string[], io: Io): Promise<number> {
  let db: Db | null = null;
  try {
    const a = parseArgs(args, { strings: ['out'], rest: true });
    if (!a.opts.out?.trim()) throw new UsageError('缺少 --out <目录>');
    const ws = findWorkspace(io.cwd, io.env);
    db = openDb(ws);
    const result = await runFetch(db, ws, { text: a.pos.join(' '), out: a.opts.out, cwd: io.cwd, env: io.env });
    for (const line of result.log) io.err(`${line}\n`);
    if (result.meta.error_code) io.err(`${result.meta.error_code}：${result.meta.customer_message}\n`);
    io.out(JSON.stringify(result.meta) + '\n');
    return result.code;
  } catch (err) {
    if (err instanceof UsageError) {
      io.err(`${err.message}\n`);
      return 2;
    }
    io.err(`${err instanceof VcError ? '' : '出错了：'}${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    db?.close();
  }
}

/**
 * 工具类子命令（docs/mvp.md“工具改写成 Node”）：各自的模块导出 run(args, io): Promise<number>，args 是 vc <工具> 后面的全部参数
 * （vc cut plan … 传 ['plan', …]）。按需加载，不拖慢别的命令；模块文件还没有时报错退出 1。
 */
export const TOOLS: Record<string, string> = {
  workspace: '../tools/workspace.ts',
  doctor: '../tools/doctor.ts',
  voiceover: '../tools/voiceover.ts',
  'extract-text': '../tools/extract-text.ts',
  cut: '../tools/cut/cli.ts',
  teardown: '../tools/teardown/cli.ts',
};

type ToolModule = { run?: (args: string[], io: Io) => Promise<number> };

async function toolCommand(cmd: string, args: string[], io: Io): Promise<number> {
  const url = new URL(TOOLS[cmd], import.meta.url);
  if (!existsSync(fileURLToPath(url))) {
    io.err(`vc ${cmd} 还没装好：缺 ${fileURLToPath(url)}\n`);
    return 1;
  }
  let mod: ToolModule;
  try {
    mod = await import(url.href);
  } catch (err) {
    io.err(`vc ${cmd} 加载失败：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
  if (typeof mod.run !== 'function') {
    io.err(`vc ${cmd} 加载失败：${fileURLToPath(url)} 没有导出 run\n`);
    return 1;
  }
  try {
    return await mod.run(args, io);
  } catch (err) {
    io.err(`出错了：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

/** 跑一条 vc 命令，返回退出码（vc fetch、vc knowledge add 和工具类子命令返回 Promise）。 */
export function main(argv: string[], io: Io): number | Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    (cmd ? io.out : io.err)(HELP);
    return cmd ? 0 : 2;
  }
  if (Object.hasOwn(TOOLS, cmd)) return toolCommand(cmd, rest, io);
  let sub: string | undefined;
  let args = rest;
  if (Object.hasOwn(SUBS, cmd)) {
    sub = rest[0];
    args = rest.slice(1);
    if (!sub || !SUBS[cmd].includes(sub)) {
      io.err(`vc ${cmd} 后面要接 ${SUBS[cmd].join('｜')}（vc help 看用法）\n`);
      return 2;
    }
    if (cmd === 'knowledge' && sub === 'add') return knowledgeAddCommand(args, io);
    if (cmd === 'theme') return themeCommand(sub, args, io);
  } else if (cmd === 'fetch') {
    return fetchCommand(rest, io);
  } else if (!['usage', 'check', 'history', 'context'].includes(cmd)) {
    io.err(`不认识的命令：vc ${cmd}（vc help 看用法）\n`);
    return 2;
  }
  let db: Db | null = null;
  try {
    const ws = findWorkspace(io.cwd, io.env);
    db = openDb(ws);
    const out = run(cmd, sub, args, db, ws, io);
    for (const w of out.warnings ?? []) io.err(`注意：${w}\n`);
    for (const line of out.lines ?? []) io.out(line + '\n');
    if (!out.raw) io.out(JSON.stringify(out.json) + '\n');
    return 0;
  } catch (err) {
    // hook 里出错不打扰会话：什么都不补，退出码 0
    if (cmd === 'context' && args.includes('--hook')) {
      io.err(`vc context 没取到状态：${err instanceof Error ? err.message : String(err)}\n`);
      return 0;
    }
    if (err instanceof UsageError) {
      io.err(`${err.message}\n`);
      return 2;
    }
    if (err instanceof VcError) {
      io.err(`${err.message}\n`);
      return 1;
    }
    io.err(`出错了：${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  } finally {
    db?.close();
  }
}
