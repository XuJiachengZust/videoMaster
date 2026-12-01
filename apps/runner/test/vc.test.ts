// vc 命令：找工作区、输出约定、各子命令、决策页（文本快照、媒体快照、结果）、confirm 选项和内容状态、check。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { splitDecisions } from '../src/events.ts';
import { findExecutable } from '../src/proc.ts';
import { makeWorkspace, tmpDir, vc, vcBin, vcOk, VC_BIN } from './helpers.ts';

const FFMPEG = findExecutable('ffmpeg', process.env);
const sha256 = (buf: Buffer | string) => createHash('sha256').update(buf).digest('hex');

describe('vc 命令', () => {
  let env: ReturnType<typeof makeWorkspace>;
  let ws: string;
  beforeEach(() => {
    env = makeWorkspace();
    ws = env.ws;
  });
  afterEach(() => env.cleanup());

  test('bin/vc：经符号链接也能跑；往上找含 .video-core/ 的目录；stdout 最后一行 JSON，stderr 干净', async () => {
    const bin = tmpDir('vc-bin-');
    symlinkSync(VC_BIN, join(bin, 'vc'));
    const sub = join(ws, 'data/media/CNT-0001/edit');
    mkdirSync(sub, { recursive: true });
    const out = await vcBin(['ip', 'add', '--name', '王总'], { cwd: sub, env: { PATH: `${bin}:${process.env.PATH}` } });
    assert.deepEqual([out.code, out.stderr, out.stdout], [0, '', '{"id":"IP-0001","doc":"operations/ips/IP-0001.md"}\n']);
    // 经 PATH 上的链接调用
    const viaPath = execFileSync('vc', ['ip', 'list'], { cwd: sub, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, VC_WORKSPACE: '' }, encoding: 'utf8' });
    assert.equal(JSON.parse(viaPath.trim().split('\n').at(-1)!)[0].name, '王总');
    // VC_WORKSPACE 优先
    const other = makeWorkspace();
    try {
      const o = await vcBin(['content', 'add', '--title', 'x'], { cwd: sub, env: { VC_WORKSPACE: other.ws } });
      assert.equal(o.json.id, 'CNT-0001');
      assert.equal(vcOk(other.ws, 'content', 'list').length, 1);
      assert.equal(vcOk(ws, 'content', 'list').length, 0);
    } finally {
      other.cleanup();
      rmSync(bin, { recursive: true, force: true });
    }
    // 找不到工作区
    const nowhere = tmpDir('vc-nowhere-');
    const miss = await vcBin(['ip', 'list'], { cwd: nowhere });
    rmSync(nowhere, { recursive: true, force: true });
    assert.equal(miss.code, 1);
    assert.equal(miss.stdout, '');
    assert.match(miss.stderr, /找不到工作区/);
  });

  test('用法错误退出码 2，业务错误退出码 1，都写 stderr', () => {
    let out = vc(ws, []);
    assert.deepEqual([out.code, out.stdout], [2, '']);
    assert.match(out.stderr, /vc ip add --name/);
    assert.equal(vc(ws, ['help']).code, 0);
    out = vc(ws, ['nope']);
    assert.deepEqual([out.code, out.stderr], [2, '不认识的命令：vc nope（vc help 看用法）\n']);
    out = vc(ws, ['ip']);
    assert.equal(out.code, 2);
    out = vc(ws, ['ip', 'add', '--name', 'a', '--bogus', 'x']);
    assert.deepEqual([out.code, out.stderr], [2, '不认识的参数 --bogus\n']);
    out = vc(ws, ['ip', 'add', '--name']);
    assert.deepEqual([out.code, out.stderr], [2, '--name 要带值\n']);
    out = vc(ws, ['ip', 'show']);
    assert.deepEqual([out.code, out.stderr], [2, '缺少编号\n']);
    out = vc(ws, ['ip', 'show', 'IP-0404']);
    assert.deepEqual([out.code, out.stdout, out.stderr], [1, '', '没有 IP-0404 这个 IP\n']);
    out = vc(ws, ['ip', 'add']);
    assert.deepEqual([out.code, out.stderr], [1, '缺少 --name\n']);
  });

  test('ip、account：登记、改、列表、详情；定位说明路径缺省 operations/ips/<IP>.md', () => {
    const ip = vcOk(ws, 'ip', 'add', '--name', '王总');
    assert.deepEqual(ip, { id: 'IP-0001', doc: 'operations/ips/IP-0001.md' });
    assert.ok(!existsSync(join(ws, ip.doc)), '定位说明由 agent 之后写，vc 不建文件');
    // --doc 相对当前目录；出了工作区不行；不存在只提醒
    mkdirSync(join(ws, 'operations/ips'), { recursive: true });
    writeFileSync(join(ws, 'operations/ips/李律师.md'), '# 李律师\n');
    let out = vc(ws, ['ip', 'add', '--name', '李律师', '--doc', '李律师.md'], { cwd: join(ws, 'operations/ips') });
    assert.deepEqual([out.code, out.json, out.stderr], [0, { id: 'IP-0002', doc: 'operations/ips/李律师.md' }, '']);
    out = vc(ws, ['ip', 'add', '--name', '外面', '--doc', '/etc/hosts']);
    assert.deepEqual([out.code, out.stderr], [1, '定位说明要在工作区里：/etc/hosts\n']);
    out = vc(ws, ['ip', 'add', '--name', '后补', '--doc', 'operations/ips/后补.md']);
    assert.deepEqual([out.code, out.stderr], [0, '注意：定位说明还不存在：operations/ips/后补.md\n']);

    // ip set：改名字、换定位说明
    let set = vc(ws, ['ip', 'set', 'IP-0003', '--name', '后补的 IP', '--doc', 'operations/ips/李律师.md']);
    assert.deepEqual([set.code, set.json.name, set.json.doc, set.stderr], [0, '后补的 IP', 'operations/ips/李律师.md', '']);
    set = vc(ws, ['ip', 'set', 'IP-0003', '--doc', 'operations/ips/还没写.md']);
    assert.deepEqual([set.code, set.json.doc, set.stderr], [0, 'operations/ips/还没写.md', '注意：定位说明还不存在：operations/ips/还没写.md\n']);
    assert.equal(vc(ws, ['ip', 'set', 'IP-0003']).stderr, '没有要改的（--name、--doc、--style）\n');
    assert.equal(vc(ws, ['ip', 'set', 'IP-0404', '--name', 'x']).stderr, '没有 IP-0404 这个 IP\n');

    const acc = vcOk(ws, 'account', 'add', '--ip', 'IP-0001', '--platform', 'douyin', '--handle', '王总说获客', '--url', 'https://v.douyin.com/x');
    assert.deepEqual(acc, { id: 'ACC-0001' });
    vcOk(ws, 'account', 'add', '--ip', 'IP-0002', '--platform', 'xiaohongshu', '--handle', '李律师');
    assert.equal(vc(ws, ['account', 'add', '--ip', 'IP-0001', '--platform', 'weibo', '--handle', 'x']).stderr, '平台只能是 douyin、xiaohongshu、shipinhao：weibo\n');
    assert.equal(vc(ws, ['account', 'add', '--ip', 'IP-0404', '--platform', 'douyin', '--handle', 'x']).stderr, '没有 IP-0404 这个 IP\n');

    out = vc(ws, ['account', 'list', '--ip', 'IP-0001']);
    assert.equal(out.stdout.split('\n')[0], 'ACC-0001  IP-0001  douyin  王总说获客  https://v.douyin.com/x');
    assert.deepEqual(
      out.json.map((a: any) => [a.id, a.ip, a.platform, a.handle, a.url]),
      [['ACC-0001', 'IP-0001', 'douyin', '王总说获客', 'https://v.douyin.com/x']],
    );
    assert.equal(vcOk(ws, 'account', 'list').length, 2);
    assert.deepEqual(vcOk(ws, 'ip', 'list').map((i: any) => i.id), ['IP-0001', 'IP-0002', 'IP-0003']);
    vcOk(ws, 'content', 'add', '--title', '一条', '--ip', 'IP-0001');
    const show = vcOk(ws, 'ip', 'show', 'IP-0001');
    assert.deepEqual([show.ip.name, show.accounts.map((a: any) => a.id), show.contents.map((c: any) => c.id)], ['王总', ['ACC-0001'], ['CNT-0001']]);
  });

  test('content：add 建目录、账号带出 IP 和平台；set 校验阶段和状态；list、show', () => {
    vcOk(ws, 'ip', 'add', '--name', '王总');
    vcOk(ws, 'ip', 'add', '--name', '李律师');
    vcOk(ws, 'account', 'add', '--ip', 'IP-0001', '--platform', 'shipinhao', '--handle', '王总');
    const c = vcOk(ws, 'content', 'add', '--title', '三分钟讲清获客', '--account', 'ACC-0001');
    assert.deepEqual(c, { id: 'CNT-0001', dir: 'operations/contents/CNT-0001' });
    assert.ok(readFileSync(join(ws, '.video-core/vc.db')).length > 0);
    let out = vc(ws, ['content', 'add', '--title', '错配', '--ip', 'IP-0002', '--account', 'ACC-0001']);
    assert.deepEqual([out.code, out.stderr], [1, '账号 ACC-0001 属于 IP-0001，不是 IP-0002\n']);

    let set = vcOk(ws, 'content', 'set', 'CNT-0001', '--stage', '脚本', '--status', '待确认', '--next', '确认口播稿', '--title', '三分钟讲清怎么获客');
    assert.deepEqual(
      [set.title, set.stage, set.status, set.next, set.ip, set.account, set.platform],
      ['三分钟讲清怎么获客', '脚本', '待确认', '确认口播稿', 'IP-0001', 'ACC-0001', 'shipinhao'],
    );
    set = vcOk(ws, 'content', 'set', 'CNT-0001', '--next', '');
    assert.equal(set.next, null);
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--stage', '发布']).stderr, '阶段只能是 选题、脚本、录制、剪辑、成片、已交付：发布\n');
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001', '--status', '完成']).stderr, '状态只能是 进行中、待确认、已确认、暂停、取消：完成\n');
    assert.equal(vc(ws, ['content', 'set', 'CNT-0001']).code, 1);
    assert.equal(vc(ws, ['content', 'set', 'CNT-0404', '--stage', '脚本']).stderr, '没有 CNT-0404 这条内容\n');

    vcOk(ws, 'content', 'add', '--title', '第二条');
    set = vcOk(ws, 'content', 'set', 'CNT-0002', '--account', 'ACC-0001');
    assert.deepEqual([set.ip, set.account, set.platform], ['IP-0001', 'ACC-0001', 'shipinhao'], '设账号时带出 IP 和平台');

    out = vc(ws, ['content', 'list']);
    assert.deepEqual(out.stdout.split('\n').slice(0, 2), ['CNT-0001  脚本/待确认  三分钟讲清怎么获客  IP-0001  ACC-0001', 'CNT-0002  选题/进行中  第二条  IP-0001  ACC-0001']);
    assert.deepEqual(Object.keys(out.json[0]).sort(), ['account', 'createdAt', 'dir', 'id', 'ip', 'mode', 'next', 'platform', 'stage', 'status', 'style', 'title', 'updatedAt']);
    assert.equal(out.json[0].mode, 'fast', '缺省快速模式');

    writeFileSync(join(ws, 'operations/contents/CNT-0001/brief.md'), '# brief\n');
    vcOk(ws, 'decide', 'open', '--kind', '选题', '--content', 'CNT-0001', '--title', '选题', '--question', '哪个？', '--allow-text');
    const show = vcOk(ws, 'content', 'show', 'CNT-0001');
    assert.equal(show.content.id, 'CNT-0001');
    assert.equal(show.ip.name, '王总');
    assert.equal(show.account.handle, '王总');
    assert.deepEqual(show.files, ['operations/contents/CNT-0001/brief.md', 'operations/contents/CNT-0001/decisions/DEC-0001.md']);
    assert.deepEqual(show.decisions.map((d: any) => [d.id, d.status]), [['DEC-0001', '待决定']]);
    assert.equal(show.mode, 'fast');

    // --mode：快速模式、专家模式
    assert.equal(vcOk(ws, 'content', 'set', 'CNT-0001', '--mode', 'expert').mode, 'expert');
    out = vc(ws, ['content', 'show', 'CNT-0001']);
    assert.equal(out.json.mode, 'expert');
    assert.match(out.stdout, /\n {2}专家模式（还没有专家工程：到剪辑时先照快速模式写好 edit\/props\.json，再 vc-studio new CNT-0001 --from props）\n/);
    mkdirSync(join(ws, 'data/media/CNT-0001/studio'), { recursive: true });
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/theme.json'), '{}');
    assert.match(vc(ws, ['content', 'show', 'CNT-0001']).stdout, /还没有专家工程/, '只有 studio/ 目录、没有 project.json 不算有工程');
    writeFileSync(join(ws, 'data/media/CNT-0001/studio/project.json'), '{}');
    assert.match(vc(ws, ['content', 'show', 'CNT-0001']).stdout, /\n {2}专家模式（工程 data\/media\/CNT-0001\/studio\/，vc-studio 出片）\n/);
    assert.match(vc(ws, ['content', 'list']).stdout, /^CNT-0001 .*专家模式/);
    assert.deepEqual([vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'slow']).code, vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'slow']).stderr], [1, '模式只能是 fast（快速模式）或 expert（专家模式）：slow\n']);
    // 有专家工程了不能改回 fast（同 POST /api/contents/:cnt/mode 的 409）；拿掉工程就能改
    assert.deepEqual([vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'fast']).code, vc(ws, ['content', 'set', 'CNT-0001', '--mode', 'fast']).stderr], [1, '这条视频已经在视频工作台里精修过，不能退回快速模式\n']);
    rmSync(join(ws, 'data/media/CNT-0001/studio/project.json'));
    assert.equal(vcOk(ws, 'content', 'set', 'CNT-0001', '--mode', 'fast').mode, 'fast');
  });

  test('decide open：参数校验', () => {
    vcOk(ws, 'content', 'add', '--title', 't');
    const bad = (args: string[]) => vc(ws, ['decide', 'open', ...args]).stderr.trim();
    const base = ['--title', 't', '--question', 'q'];
    assert.equal(bad(['--kind', '发布', ...base, '--allow-text']), '--kind 只能是 选题、脚本、成片、其他：发布');
    assert.equal(bad(['--kind', '其他', '--question', 'q', '--allow-text']), '缺少 --title');
    assert.equal(bad(['--kind', '其他', ...base]), '至少给一个 --option，或者加 --allow-text');
    assert.equal(bad(['--kind', '其他', ...base, '--option', 'a']), '--option 要写成 <id>=<文字>[:<说明>]：a');
    assert.equal(bad(['--kind', '其他', ...base, '--option', 'a=甲', '--option', 'a=乙']), '选项 id 重复：a');
    assert.equal(bad(['--kind', '其他', ...base, ...Array.from({ length: 9 }, (_, i) => ['--option', `o${i}=选项${i}`]).flat()]), '选项最多 8 个');
    assert.equal(bad(['--kind', '脚本', '--content', 'CNT-0404', ...base, '--allow-text']), '没有 CNT-0404 这条内容');
    assert.equal(bad(['--kind', '脚本', ...base, '--allow-text', '--snapshot', 'operations/没有.md']), '快照文件不存在：operations/没有.md');
    assert.equal(bad(['--kind', '脚本', ...base, '--allow-text', '--snapshot', '/etc/hosts']), '快照要在工作区里：/etc/hosts');
    assert.equal(bad(['--kind', '脚本', ...base, '--allow-text', '--snapshot', 'operations']), '快照要是文件：operations');
    assert.equal(vcOk(ws, 'decide', 'list').length, 0, '失败的不建决策');
  });

  test('decide open → close：decision 代码块、决策页（文本快照全文和 sha256）、结果、确认改内容状态', () => {
    const c = vcOk(ws, 'content', 'add', '--title', '三分钟讲清获客');
    const script = '# 口播稿\n\n开头：你知道吗？\n\n```js\nconsole.log("代码块也要原样保留")\n```\n\n[参考](brief.md)\n';
    writeFileSync(join(ws, c.dir, '脚本.md'), script);
    const out = vc(ws, ['decide', 'open', '--kind', '脚本', '--content', c.id, '--title', '确认口播稿', '--question', '这版口播稿可以吗？', '--snapshot', '脚本.md', '--option', 'confirm=确认脚本:就按这版录', '--allow-text'], { cwd: join(ws, c.dir) });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(vcOk(ws, 'content', 'show', c.id).content.status, '待确认', '发起脚本确认时内容改为待确认');
    // stdout：先是给网页的 decision 代码块，最后一行 JSON
    const lines = out.stdout.trimEnd().split('\n');
    assert.equal(lines.length, 4);
    assert.equal(lines[0], '```decision');
    assert.equal(lines[2], '```');
    const spec = JSON.parse(lines[1]);
    assert.deepEqual(spec, {
      decision_id: 'DEC-0001',
      title: '确认口播稿',
      question: '这版口播稿可以吗？',
      options: [{ id: 'confirm', label: '确认脚本', detail: '就按这版录' }],
      allow_text: true,
    });
    // 和 runner 现有的解析兼容
    const parsed = splitDecisions(`看一下\n\n${lines.slice(0, 3).join('\n')}`);
    assert.equal(parsed.body, '看一下');
    assert.deepEqual(parsed.decisions[0], { decisionId: 'DEC-0001', title: '确认口播稿', question: '这版口播稿可以吗？', options: spec.options, allowText: true });
    const d = out.json;
    assert.deepEqual([d.id, d.kind, d.status, d.content, d.page, d.decidedAt], ['DEC-0001', '脚本', '待决定', c.id, `${c.dir}/decisions/DEC-0001.md`, null]);
    assert.deepEqual(d.snapshots, [{ path: `${c.dir}/脚本.md`, size: Buffer.byteLength(script), type: '文本', sha256: sha256(script) }]);

    const page = readFileSync(join(ws, d.page), 'utf8');
    assert.equal(
      page,
      [
        '# DEC-0001 确认口播稿',
        '',
        '| 项目 | 内容 |',
        '| --- | --- |',
        '| 编号 | DEC-0001 |',
        '| 类型 | 脚本 |',
        '| 所属视频 | CNT-0001 三分钟讲清获客 |',
        `| 发起时间 | ${d.createdAt} |`,
        '| 状态 | 待决定 |',
        '',
        '## 问题',
        '',
        '这版口播稿可以吗？',
        '',
        '## 选项',
        '',
        '| 编号 | 选项 | 说明 |',
        '| --- | --- | --- |',
        '| `confirm` | 确认脚本 | 就按这版录 |',
        '',
        '也可以直接回复文字。',
        '',
        '## 快照',
        '',
        '发起时成果的原样；成果文件之后再改，这里不变。',
        '',
        '### 1. `operations/contents/CNT-0001/脚本.md`',
        '',
        '| 项目 | 内容 |',
        '| --- | --- |',
        '| 类型 | 文本 |',
        `| 大小 | ${Buffer.byteLength(script)} 字节 |`,
        `| sha256 | \`${sha256(script)}\` |`,
        '',
        '````markdown',
        script + '````',
        '',
        '## 结果',
        '',
        '待决定。',
        '',
      ].join('\n'),
    );

    // 成果文件之后随便改，决策页里的快照不变
    writeFileSync(join(ws, c.dir, '脚本.md'), '改过了\n');
    const closed = vc(ws, ['decide', 'close', 'DEC-0001', '--words', '确认，就这版', '--option', 'confirm', '--source', '飞书', '--actor', '王总（飞书）', '--session', 'sess-1']);
    assert.equal(closed.code, 0, closed.stderr);
    assert.equal(closed.stdout.split('\n')[0], 'DEC-0001 已决定，CNT-0001 改为已确认');
    assert.deepEqual(closed.json.result, { source: '飞书', actor: '王总（飞书）', optionId: 'confirm', words: '确认，就这版', sessionId: 'sess-1', confirmed: true });
    assert.equal(closed.json.contentStatus, '已确认');
    assert.match(closed.json.decidedAt, /\+08:00$/);
    assert.equal(vcOk(ws, 'content', 'show', c.id).content.status, '已确认');
    const after = readFileSync(join(ws, d.page), 'utf8');
    const [head, result] = after.split('\n## 结果\n');
    assert.equal(head, page.split('\n## 结果\n')[0].replace('| 状态 | 待决定 |', '| 状态 | 已决定 |'), '只改头部状态一格');
    assert.ok(head.includes(script), '快照全文还是发起时的');
    assert.equal(
      result,
      [
        '',
        '| 项目 | 内容 |',
        '| --- | --- |',
        `| 时间 | ${closed.json.decidedAt} |`,
        '| 来源 | 飞书 |',
        '| 谁 | 王总（飞书） |',
        '| 选了 | `confirm` 确认脚本 |',
        '| 会话 | sess-1 |',
        '| 内容状态 | CNT-0001 改为已确认 |',
        '',
        '客户原话：',
        '',
        '> 确认，就这版',
        '',
      ].join('\n'),
    );
    // 已决定的不能再记、不能作废
    let again = vc(ws, ['decide', 'close', 'DEC-0001', '--words', '算了', '--source', '网页']);
    assert.deepEqual([again.code, again.stderr], [1, 'DEC-0001 已经是“已决定”，不能再记录\n']);
    again = vc(ws, ['decide', 'cancel', 'DEC-0001']);
    assert.deepEqual([again.code, again.stderr], [1, 'DEC-0001 已经是“已决定”，不能作废\n']);
    assert.equal(readFileSync(join(ws, d.page), 'utf8'), after);
  });

  test('decide open：媒体快照记路径、大小、sha256、时长和尺寸；其他文件只记大小和 sha256', { skip: !FFMPEG ? '本机没有 ffmpeg' : false }, () => {
    const c = vcOk(ws, 'content', 'add', '--title', '成片');
    const final = join(ws, 'data/media', c.id, 'final');
    mkdirSync(final, { recursive: true });
    execFileSync(FFMPEG!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=108x192:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(final, '成片-v001.mp4')]);
    execFileSync(FFMPEG!, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=orange:s=108x192', '-frames:v', '1', join(final, '封面-v001.jpg')]);
    writeFileSync(join(final, '说明.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x01]));
    const d = vcOk(
      ws,
      'decide', 'open', '--kind', '成片', '--content', c.id, '--title', '确认成片', '--question', '可以发吗？',
      '--snapshot', `data/media/${c.id}/final/成片-v001.mp4`,
      '--snapshot', `data/media/${c.id}/final/封面-v001.jpg`,
      '--snapshot', `data/media/${c.id}/final/说明.pdf`,
      '--option', 'confirm=确认成片',
    );
    const video = readFileSync(join(final, '成片-v001.mp4'));
    const cover = readFileSync(join(final, '封面-v001.jpg'));
    const [v, img, pdf] = d.snapshots;
    assert.deepEqual([v.type, v.size, v.sha256, v.width, v.height], ['视频', video.length, sha256(video), 108, 192]);
    assert.ok(v.durationSec >= 1.4 && v.durationSec <= 1.6, String(v.durationSec));
    assert.deepEqual(img, { path: `data/media/${c.id}/final/封面-v001.jpg`, size: cover.length, type: '图片', sha256: sha256(cover), width: 108, height: 192 });
    assert.deepEqual([pdf.type, pdf.size], ['文件', 7]);
    const page = readFileSync(join(ws, d.page), 'utf8');
    assert.ok(page.includes(`### 1. \`data/media/${c.id}/final/成片-v001.mp4\`\n\n| 项目 | 内容 |\n| --- | --- |\n| 类型 | 视频 |\n| 大小 | ${video.length} 字节（`));
    assert.ok(page.includes(`| sha256 | \`${sha256(video)}\` |\n| 时长 | ${v.durationSec} 秒 |\n| 尺寸 | 108×192 |`));
    assert.ok(page.includes(`| 类型 | 图片 |`) && !page.includes('````'), '媒体不抄内容');
    assert.ok(page.includes('只从上面的选项里选。'));
    assert.equal(vcOk(ws, 'content', 'show', c.id).content.status, '待确认');
    // 要改：不带 --option，原话照记，内容状态不动（agent 自己改回进行中）
    const closed = vcOk(ws, 'decide', 'close', d.id, '--words', '可以发，但是标题再短点', '--source', '网页');
    assert.deepEqual([closed.result.confirmed, closed.result.optionId, closed.contentStatus], [false, null, null]);
    assert.equal(vcOk(ws, 'content', 'show', c.id).content.status, '待确认');
    const page2 = readFileSync(join(ws, d.page), 'utf8');
    assert.ok(!page2.includes('内容状态'));
    assert.ok(page2.includes('| 选了 | 没选选项，直接回复文字 |'));
  });

  test('decide close／cancel／list：选项不对、来源不对；作废；按视频和状态筛选', () => {
    vcOk(ws, 'content', 'add', '--title', 'a');
    vcOk(ws, 'decide', 'open', '--kind', '选题', '--content', 'CNT-0001', '--title', '选题', '--question', '讲哪个？', '--option', 'a=讲获客', '--option', 'b=讲交付');
    vcOk(ws, 'decide', 'open', '--kind', '其他', '--title', '头像', '--question', '用哪张？', '--allow-text');
    const close = (...args: string[]) => vc(ws, ['decide', 'close', ...args]);
    assert.equal(close('DEC-0001', '--words', 'c', '--option', 'c', '--source', '网页').stderr, 'DEC-0001 没有选项 c（有：a、b）\n');
    assert.equal(close('DEC-0001', '--words', 'a', '--source', '微信').stderr, '--source 只能是 网页、飞书：微信\n');
    assert.equal(close('DEC-0001', '--source', '网页').stderr, '缺少 --words（客户原话）\n');
    assert.equal(close('DEC-0404', '--words', 'a', '--source', '网页').stderr, '没有 DEC-0404 这个决策\n');
    // 原话以 - 开头也能传
    const ok = vc(ws, ['decide', 'close', 'DEC-0001', '--words', '-讲交付吧', '--option', 'b', '--source', '网页']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.deepEqual([ok.json.result.words, ok.json.result.actor, ok.json.result.confirmed, ok.json.contentStatus], ['-讲交付吧', '客户', false, null]);

    const cancelled = vcOk(ws, 'decide', 'cancel', 'DEC-0002', '--reason', '客户说不用选了');
    assert.deepEqual([cancelled.status, cancelled.reason], ['作废', '客户说不用选了']);
    const page = readFileSync(join(ws, 'operations/decisions/DEC-0002.md'), 'utf8');
    assert.match(page, /\| 所属视频 \| 无 \|/);
    assert.match(page, /\| 状态 \| 作废 \|/);
    assert.ok(page.endsWith(`## 结果\n\n已作废（${cancelled.decidedAt}）：客户说不用选了。\n`));
    assert.equal(vc(ws, ['decide', 'close', 'DEC-0002', '--words', 'x', '--source', '网页']).stderr, 'DEC-0002 已经是“作废”，不能再记录\n');

    const list = vc(ws, ['decide', 'list']);
    assert.deepEqual(list.stdout.split('\n').slice(0, 2), [
      'DEC-0001  选题  已决定  CNT-0001  选题  operations/contents/CNT-0001/decisions/DEC-0001.md',
      'DEC-0002  其他  作废  —  头像  operations/decisions/DEC-0002.md',
    ]);
    assert.deepEqual(vcOk(ws, 'decide', 'list', '--content', 'CNT-0001').map((d: any) => d.id), ['DEC-0001']);
    assert.deepEqual(vcOk(ws, 'decide', 'list', '--status', '作废').map((d: any) => d.id), ['DEC-0002']);
    assert.deepEqual(vcOk(ws, 'decide', 'list', '--status', '待决定'), []);
    assert.equal(vc(ws, ['decide', 'list', '--status', '完成']).stderr, '状态只能是 待决定、已决定、作废：完成\n');
  });

  test('确认靠 confirm 选项：脚本、成片类改内容为已确认；其他类只记下；不按原话猜', () => {
    for (const kind of ['脚本', '成片', '选题', '其他']) {
      const c = vcOk(ws, 'content', 'add', '--title', kind);
      const d = vcOk(ws, 'decide', 'open', '--kind', kind, '--content', c.id, '--title', `确认${kind}`, '--question', '可以吗？', '--option', `confirm=确认${kind}`, '--allow-text');
      const before = vcOk(ws, 'content', 'show', c.id).content.status;
      const closed = vcOk(ws, 'decide', 'close', d.id, '--words', `确认${kind}`, '--option', 'confirm', '--source', '网页');
      const after = vcOk(ws, 'content', 'show', c.id).content.status;
      const confirmsContent = kind === '脚本' || kind === '成片';
      assert.deepEqual(
        [before, closed.result.confirmed, closed.contentStatus, after],
        confirmsContent ? ['待确认', true, '已确认', '已确认'] : ['进行中', true, null, '进行中'],
        kind,
      );
    }
    // 原话再像确认，不带 --option confirm 也不算
    const c = vcOk(ws, 'content', 'add', '--title', '文字确认');
    const d = vcOk(ws, 'decide', 'open', '--kind', '脚本', '--content', c.id, '--title', '确认脚本', '--question', '可以吗？', '--option', 'confirm=确认脚本', '--allow-text');
    const closed = vcOk(ws, 'decide', 'close', d.id, '--words', '确认，通过，就这版', '--source', '飞书', '--actor', '王总');
    assert.deepEqual([closed.result.confirmed, closed.contentStatus], [false, null]);
    assert.equal(vcOk(ws, 'content', 'show', c.id).content.status, '待确认');
  });

  test('usage：导入 vc-render 写的行，汇总花费、成片时长、渲染用时', () => {
    writeFileSync(join(ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: '2026-10-27T17:00:00+08:00', kind: 'render', seconds: 17, durationMs: 31518 }) + '\n');
    appendFileSync(join(ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: '2026-10-27T17:01:00+08:00', kind: 'render', seconds: 20.5, durationMs: 40000 }) + '\n');
    const out = vc(ws, ['usage']);
    assert.equal(out.stdout, '花费 $0，0 轮；渲染 2 次，成片 37.5 秒，渲染用时 71.518 秒\n{"totalCostUsd":0,"renderSeconds":37.5,"renderWallSeconds":71.518,"turns":0,"renders":2}\n');
    assert.equal(vcOk(ws, 'usage').renders, 2, '不重复导入');
  });

  test('check：只查不拦，列出缺文件、页面不一致、没登记的、断链；退出码 0', () => {
    let out = vc(ws, ['check']);
    assert.deepEqual([out.code, out.stdout], [0, '没发现问题\n{"ok":true,"problems":[]}\n']);
    vcOk(ws, 'ip', 'add', '--name', '王总');
    assert.deepEqual(vcOk(ws, 'check').problems.map((p: any) => p.text), ['IP-0001 的定位说明不在：operations/ips/IP-0001.md']);
    mkdirSync(join(ws, 'operations/ips'), { recursive: true });
    writeFileSync(join(ws, 'operations/ips/IP-0001.md'), '# 王总\n');
    vcOk(ws, 'content', 'add', '--title', 'a');
    vcOk(ws, 'content', 'add', '--title', 'b');
    writeFileSync(join(ws, 'operations/contents/CNT-0001/脚本.md'), '见 [brief](brief.md)、[外链](https://example.com)、[锚点](#x)\n\n```\n[代码块里的](不算.md)\n```\n');
    writeFileSync(join(ws, 'operations/contents/CNT-0001/brief.md'), '回到 [脚本](./脚本.md) 和 [IP](../../ips/IP-0001.md)\n');
    vcOk(ws, 'decide', 'open', '--kind', '脚本', '--content', 'CNT-0001', '--title', 't', '--question', 'q', '--allow-text', '--snapshot', 'operations/contents/CNT-0001/脚本.md');
    vcOk(ws, 'decide', 'open', '--kind', '其他', '--title', 't2', '--question', 'q', '--allow-text');
    assert.deepEqual(vcOk(ws, 'check'), { ok: true, problems: [] }, '快照里抄的链接在代码块里，不算断链');

    rmSync(join(ws, 'operations/ips/IP-0001.md'));
    rmSync(join(ws, 'operations/contents/CNT-0002'), { recursive: true });
    rmSync(join(ws, 'operations/decisions/DEC-0002.md'));
    const page = join(ws, 'operations/contents/CNT-0001/decisions/DEC-0001.md');
    writeFileSync(page, readFileSync(page, 'utf8').replace('| 状态 | 待决定 |', '| 状态 | 已决定 |'));
    mkdirSync(join(ws, 'operations/contents/CNT-0099'), { recursive: true });
    mkdirSync(join(ws, 'operations/decisions'), { recursive: true });
    writeFileSync(join(ws, 'operations/decisions/DEC-0098.md'), '# 手写的\n');
    writeFileSync(join(ws, 'operations/ips/IP-0097.md'), '# 手写的\n');
    appendFileSync(join(ws, 'operations/contents/CNT-0001/brief.md'), '[不在](没有这个.md)\n');
    out = vc(ws, ['check']);
    assert.equal(out.code, 0);
    assert.equal(out.json.ok, false);
    assert.deepEqual(out.json.problems.map((p: any) => p.text).sort(), [
      'CNT-0002 的成果目录不在：operations/contents/CNT-0002',
      'DEC-0001 的决策页状态和库里的“待决定”对不上：operations/contents/CNT-0001/decisions/DEC-0001.md',
      'DEC-0002 的决策页不在：operations/decisions/DEC-0002.md',
      'IP 定位说明没在库里登记：operations/ips/IP-0097.md',
      'IP-0001 的定位说明不在：operations/ips/IP-0001.md',
      'operations/contents/CNT-0001/brief.md: 断链 ../../ips/IP-0001.md',
      'operations/contents/CNT-0001/brief.md: 断链 没有这个.md',
      '内容目录没在库里登记：operations/contents/CNT-0099',
      '决策页没在库里登记：operations/decisions/DEC-0098.md',
    ]);
    assert.match(out.stdout, /^\[文件不在\] /m);
    assert.match(out.stdout, /发现 9 个问题\n\{"ok":false/);
  });
});
