// 客户库：表结构和升级、编号分配（多进程并发）、WAL 下 runner 和 vc 同时写、旧文件迁移、usage.jsonl 导入。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { Db, dbPath, migrate, openDb, VcError } from '../src/db/db.ts';
import { MIGRATIONS, SCHEMA_VERSION, type Migration } from '../src/db/schema.ts';
import { importUsageFile, summarizeUsage } from '../src/db/usage.ts';
import { FakeSdk, makeWorkspace, post, startRunner, testConfig, vcBin, vcOk } from './helpers.ts';

describe('客户库', () => {
  let env: ReturnType<typeof makeWorkspace>;
  beforeEach(() => (env = makeWorkspace()));
  afterEach(() => env.cleanup());

  test('新库：建表、版本号；每个连接都是 WAL、busy_timeout=5000、外键开着', () => {
    const db = openDb(env.ws);
    try {
      assert.equal(db.file, dbPath(env.ws));
      assert.equal(db.version(), SCHEMA_VERSION);
      const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => t.name);
      assert.deepEqual(tables, ['account', 'content', 'counter', 'decision', 'fetch', 'ip', 'knowledge_use', 'material', 'meta', 'session', 'style', 'upload_cursor', 'usage']);
      assert.equal(db.get<any>('PRAGMA journal_mode').journal_mode, 'wal');
      assert.equal(db.get<any>('PRAGMA busy_timeout').timeout, 5000);
      assert.equal(db.get<any>('PRAGMA foreign_keys').foreign_keys, 1);
      assert.deepEqual(db.all<any>('SELECT prefix, last FROM counter ORDER BY prefix').map((r) => [r.prefix, r.last]), [
        ['ACC', 0],
        ['CNT', 0],
        ['DEC', 0],
        ['IP', 0],
        ['STY', 0],
      ]);
      // 阶段、状态、平台都有约束
      assert.throws(() => db.run("INSERT INTO content (id, title, stage, dir, created_at, updated_at) VALUES ('CNT-9', 't', '发布', 'd', 'x', 'x')"), /CHECK/);
      assert.throws(() => db.run("INSERT INTO account (id, ip_id, platform, handle, created_at, updated_at) VALUES ('ACC-9', 'IP-404', 'douyin', 'h', 'x', 'x')"), /FOREIGN KEY/);
    } finally {
      db.close();
    }
    // 再开一个连接，pragma 也都设上
    const again = new Db(dbPath(env.ws));
    try {
      assert.equal(again.get<any>('PRAGMA busy_timeout').timeout, 5000);
      assert.equal(again.get<any>('PRAGMA foreign_keys').foreign_keys, 1);
    } finally {
      again.close();
    }
  });

  test('升级：打开时把旧版本补到最新，数据保留；库比程序新就拒绝', () => {
    const next = SCHEMA_VERSION + 1;
    const extra: Migration = {
      version: next,
      up(db) {
        db.exec("ALTER TABLE content ADD COLUMN publish_at TEXT; INSERT INTO meta (key, value) VALUES ('extra', 'yes')");
      },
    };
    let db = openDb(env.ws);
    vcOk(env.ws, 'content', 'add', '--title', '升级前');
    db.close();
    db = openDb(env.ws, [...MIGRATIONS, extra]);
    try {
      assert.equal(db.version(), next);
      assert.equal(db.getMeta('extra'), 'yes');
      assert.deepEqual({ ...db.get<any>('SELECT id, title, publish_at FROM content') }, { id: 'CNT-0001', title: '升级前', publish_at: null });
      migrate(db, env.ws, [...MIGRATIONS, extra]); // 已是最新，不再跑
      assert.equal(db.all('SELECT * FROM meta WHERE key = ?', 'extra').length, 1);
    } finally {
      db.close();
    }
    assert.throws(() => openDb(env.ws), (err: unknown) => err instanceof VcError && err.message === `客户库版本 ${next} 比这个程序认识的 ${SCHEMA_VERSION} 新，先升级 runner／vc`);
  });

  test('升级到 v2（动画风格）：旧库加 style 表和 ip.style、content.style 两列，数据不丢；STY 编号接着磁盘上已有的', () => {
    // 按 v1 建库、写数据（模拟上一个版本的 runner 留下的库）
    const v1 = openDb(env.ws, MIGRATIONS.filter((m) => m.version === 1));
    try {
      assert.equal(v1.version(), 1);
      v1.run("INSERT INTO ip (id, name, doc, created_at, updated_at) VALUES ('IP-0001', '王总', 'operations/ips/IP-0001.md', 't0', 't0')");
      v1.run("INSERT INTO content (id, title, ip_id, stage, status, dir, created_at, updated_at) VALUES ('CNT-0001', '老内容', 'IP-0001', '脚本', '待确认', 'operations/contents/CNT-0001', 't0', 't0')");
      v1.run("UPDATE counter SET last = 1 WHERE prefix IN ('IP', 'CNT')");
      assert.ok(!v1.all<any>('PRAGMA table_info(ip)').some((c) => c.name === 'style'));
    } finally {
      v1.close();
    }
    mkdirSync(join(env.ws, 'operations/styles'), { recursive: true });
    writeFileSync(join(env.ws, 'operations/styles/STY-0004.json'), '{}');
    const db = openDb(env.ws);
    try {
      assert.equal(db.version(), SCHEMA_VERSION);
      assert.ok(db.all<any>('PRAGMA table_info(fetch)').length, 'v3 的 fetch 表也一起建了');
      assert.deepEqual({ ...db.get<any>('SELECT id, name, doc, style FROM ip') }, { id: 'IP-0001', name: '王总', doc: 'operations/ips/IP-0001.md', style: null });
      assert.deepEqual({ ...db.get<any>('SELECT id, title, stage, status, style, mode FROM content') }, { id: 'CNT-0001', title: '老内容', stage: '脚本', status: '待确认', style: null, mode: 'fast' }, 'v9：老视频都是快速模式');
      assert.throws(() => db.run("UPDATE content SET mode = 'slow'"), /CHECK constraint failed/);
      assert.deepEqual(
        db.all<any>('PRAGMA table_info(style)').map((c) => c.name),
        ['id', 'name', 'base', 'file', 'doc', 'source', 'created_at', 'updated_at'],
      );
      assert.equal(db.get<any>("SELECT last FROM counter WHERE prefix = 'STY'").last, 4);
      assert.equal(db.get<any>("SELECT last FROM counter WHERE prefix = 'CNT'").last, 1, '别的计数不动');
    } finally {
      db.close();
    }
    assert.equal(vcOk(env.ws, 'content', 'add', '--title', '新内容').id, 'CNT-0002');
    assert.equal(vcOk(env.ws, 'content', 'set', 'CNT-0001', '--style', 'knowledge').style, 'knowledge');
  });

  test('编号从老工作区已用过的编号之后接着发', () => {
    mkdirSync(join(env.ws, 'operations/boss/content/CNT-0007'), { recursive: true });
    mkdirSync(join(env.ws, 'operations/boss/accounts'), { recursive: true });
    writeFileSync(join(env.ws, 'operations/boss/accounts/ACC-0002.md'), '');
    mkdirSync(join(env.ws, 'data/media/CNT-0012/uploads'), { recursive: true });
    writeFileSync(join(env.ws, 'operations/boss/IP-0003-profile.md'), '');
    assert.equal(vcOk(env.ws, 'content', 'add', '--title', '新的').id, 'CNT-0013');
    assert.equal(vcOk(env.ws, 'ip', 'add', '--name', '新 IP').id, 'IP-0004');
    assert.equal(vcOk(env.ws, 'account', 'add', '--ip', 'IP-0004', '--platform', 'xiaohongshu', '--handle', 'h').id, 'ACC-0003');
    assert.equal(vcOk(env.ws, 'decide', 'open', '--kind', '其他', '--title', 't', '--question', 'q', '--allow-text').id, 'DEC-0001');
  });

  test('多进程同时 vc content add（新库上同时建表）：编号不重复、不跳号，目录都建好', async () => {
    const wave = (n: number, tag: string) =>
      Promise.all(Array.from({ length: n }, (_, i) => vcBin(['content', 'add', '--title', `${tag}-${i}`], { cwd: env.ws })));
    const results = [...(await wave(12, 'a')), ...(await wave(12, 'b'))];
    for (const r of results) {
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stderr, '');
    }
    const ids = results.map((r) => r.json.id).sort();
    assert.deepEqual(ids, Array.from({ length: 24 }, (_, i) => `CNT-${String(i + 1).padStart(4, '0')}`));
    for (const id of ids) assert.ok(existsSync(join(env.ws, 'operations/contents', id)));
    const db = openDb(env.ws);
    try {
      assert.equal(db.get<any>('SELECT COUNT(*) AS n FROM content').n, 24);
      assert.equal(db.get<any>("SELECT last FROM counter WHERE prefix = 'CNT'").last, 24);
    } finally {
      db.close();
    }
  });

  test('WAL：runner 在写（会话、上传、用量）、另一个进程长时间占着写锁，vc 同时写也不报 busy', async () => {
    const r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query, scanMs: 20 });
    try {
      // 另一个进程反复拿写锁、每次占 30ms（比正常写事务长得多），逼 vc 和 runner 等锁
      const holder = spawn(
        process.execPath,
        [
          '--disable-warning=ExperimentalWarning',
          '-e',
          `const { DatabaseSync } = require('node:sqlite');
           const db = new DatabaseSync(${JSON.stringify(dbPath(env.ws))});
           db.exec('PRAGMA busy_timeout = 5000');
           const until = Date.now() + 1500;
           while (Date.now() < until) {
             db.exec('BEGIN IMMEDIATE');
             db.prepare("INSERT INTO meta (key, value) VALUES ('holder', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(Date.now()));
             const t = Date.now() + 30; while (Date.now() < t) {}
             db.exec('COMMIT');
           }
           db.close();`,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let holderErr = '';
      holder.stderr.on('data', (c: Buffer) => (holderErr += c));
      const holderDone = new Promise<number>((resolve) => holder.on('close', (code) => resolve(code ?? 1)));

      const runnerWrites = (async () => {
        const out: number[] = [];
        for (let i = 0; i < 15; i++) {
          out.push((await r.api('/api/sessions', { method: 'POST' })).status);
          out.push((await r.api(`/api/uploads?name=doc-${i}.txt`, { method: 'PUT', body: Buffer.from(`文档 ${i}`) })).status);
          appendFileSync(join(env.ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: 'x', kind: 'render', seconds: 1, durationMs: 1000 }) + '\n');
        }
        return out;
      })();
      const vcWrites = Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          i % 2
            ? vcBin(['content', 'add', '--title', `并发-${i}`], { cwd: env.ws })
            : vcBin(['decide', 'open', '--kind', '其他', '--title', `并发-${i}`, '--question', '?', '--allow-text'], { cwd: env.ws }),
        ),
      );
      const [statuses, vcs, holderCode] = await Promise.all([runnerWrites, vcWrites, holderDone]);
      assert.equal(holderCode, 0, holderErr);
      assert.ok(statuses.every((s) => s === 201), JSON.stringify(statuses));
      for (const v of vcs) {
        assert.equal(v.code, 0, v.stderr);
        assert.doesNotMatch(v.stderr, /busy|locked/i);
      }
      r.runner.tick();
      const usage = await r.json('/api/usage');
      assert.deepEqual([usage.renders, usage.renderSeconds], [15, 15]);
      assert.equal(r.runner.db.get<any>('SELECT COUNT(*) AS n FROM session').n, 15);
      assert.equal(r.runner.db.get<any>('SELECT COUNT(*) AS n FROM material').n, 15);
      assert.equal(r.runner.db.get<any>('SELECT COUNT(*) AS n FROM content').n, 5);
      assert.equal(r.runner.db.get<any>('SELECT COUNT(*) AS n FROM decision').n, 5);
    } finally {
      await r.close();
    }
  });

  test('旧文件迁移：materials.json、sessions/index.json、usage.jsonl 启动时导入一次', async () => {
    const vcDir = join(env.ws, '.video-core');
    mkdirSync(join(vcDir, 'sessions'), { recursive: true });
    mkdirSync(join(env.ws, 'data/media/_inbox/uploads'), { recursive: true });
    writeFileSync(join(env.ws, 'data/media/_inbox/uploads/a.pdf'), 'pdf');
    writeFileSync(
      join(vcDir, 'materials.json'),
      JSON.stringify([
        { id: '20261027-100000-001', name: 'a.pdf', kind: 'doc', scope: '_inbox', path: 'data/media/_inbox/uploads/a.pdf', size: 3, created: '2026-10-27T10:00:00+08:00', status: 'stored', steps: [], meta: {}, outputs: {} },
        { id: '20261027-100000-002', name: 'b.png', kind: 'image', scope: 'CNT-0001', path: 'data/media/CNT-0001/uploads/b.png', size: 9, created: '2026-10-27T10:00:01+08:00', status: 'done', steps: [{ name: '读取参数', status: 'done', detail: '64×48' }], meta: { width: 64, height: 48 }, outputs: { thumb: 'data/media/CNT-0001/uploads/b.png.work/thumb.jpg' } },
      ]),
    );
    const sid = '11111111-1111-4111-8111-111111111111';
    writeFileSync(
      join(vcDir, 'sessions/index.json'),
      JSON.stringify({ version: 1, sessions: [{ id: sid, source: 'web', title: '老会话', createdAt: '2026-10-27T09:00:00+08:00', updatedAt: '2026-10-27T09:05:00+08:00', claudeSessionId: sid, aliases: [sid], cursor: 42 }] }),
    );
    writeFileSync(join(vcDir, `sessions/${sid}.jsonl`), JSON.stringify({ kind: 'user', text: '你好', mode: 'boss', source: 'web', attachments: [], seq: 1, ts: '2026-10-27T09:00:00+08:00' }) + '\n');
    writeFileSync(
      join(vcDir, 'usage.jsonl'),
      [
        { ts: '2026-10-27T09:01:00+08:00', kind: 'turn', sessionId: sid, source: 'web', costUsd: 0.5, durationMs: 1000 },
        { ts: '2026-10-27T09:02:00+08:00', kind: 'render', seconds: 17, durationMs: 31518 },
      ]
        .map((x) => JSON.stringify(x) + '\n')
        .join(''),
    );

    let r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
    try {
      const materials = await r.json('/api/materials');
      assert.deepEqual(materials.map((m: any) => [m.id, m.origin, m.via, m.status]), [
        ['20261027-100000-001', 'upload', 'legacy', 'stored'],
        ['20261027-100000-002', 'upload', 'legacy', 'done'],
      ]);
      assert.equal(materials[1].thumbnail, 'data/media/CNT-0001/uploads/b.png.work/thumb.jpg');
      assert.deepEqual(materials[1].steps, [{ name: '读取参数', status: 'done', detail: '64×48' }]);
      const sessions = await r.json('/api/sessions');
      assert.deepEqual(sessions.map((s: any) => [s.id, s.title, s.source]), [[sid, '老会话', 'web']]);
      assert.equal((await r.json(`/api/sessions/${sid}/events`))[0].text, '你好');
      assert.equal(r.runner.db.get<any>('SELECT cursor FROM session WHERE id = ?', sid).cursor, 42);
      assert.deepEqual(await r.json('/api/usage'), { totalCostUsd: 0.5, renderSeconds: 17, renderWallSeconds: 31.518, turns: 1, renders: 1, thirdParty: false });
      assert.ok(existsSync(join(vcDir, 'materials.json.migrated')));
      assert.ok(existsSync(join(vcDir, 'sessions/index.json.migrated')));
      assert.ok(!existsSync(join(vcDir, 'materials.json')));
      assert.ok(existsSync(join(vcDir, 'usage.jsonl')), 'usage.jsonl 不改名，vc-render 还要往里追加');
    } finally {
      await r.close();
    }
    // 重启：不会重复导入
    r = await startRunner(testConfig(env.ws, env.claudeDir), { query: new FakeSdk().query });
    try {
      assert.equal((await r.json('/api/materials')).length, 2);
      assert.equal((await r.json('/api/sessions')).length, 1);
      assert.deepEqual((await r.json('/api/usage')).turns, 1);
    } finally {
      await r.close();
    }
  });

  test('usage.jsonl 导入：只导完整的行、记住偏移不重复；文件被换掉从头看、按 ref 去重', () => {
    const file = join(env.ws, '.video-core/usage.jsonl');
    const line = (s: number) => JSON.stringify({ ts: '2026-10-27T10:00:00+08:00', kind: 'render', seconds: s, durationMs: s * 2000 }) + '\n';
    const db = openDb(env.ws);
    try {
      assert.equal(importUsageFile(db, env.ws), 0, '没有文件');
      writeFileSync(file, line(10) + '{"kind":"render","sec');
      assert.equal(importUsageFile(db, env.ws), 1);
      assert.equal(importUsageFile(db, env.ws), 0, '半行等写完');
      appendFileSync(file, 'onds":5,"durationMs":1}\n' + '坏行\n' + JSON.stringify({ kind: 'other' }) + '\n' + line(3));
      assert.equal(importUsageFile(db, env.ws), 2);
      assert.equal(importUsageFile(db, env.ws), 0);
      assert.deepEqual(summarizeUsage(db), { totalCostUsd: 0, renderSeconds: 18, renderWallSeconds: 26.001, turns: 0, renders: 3 });
      // 另一个连接（另一个进程）同时导入：ref 去重
      const other = openDb(env.ws);
      other.setMeta('usage_jsonl_offset', '0');
      assert.equal(importUsageFile(other, env.ws), 0);
      other.close();
      // 文件被换成更短的新文件：从头看，新内容导入
      writeFileSync(file, line(7));
      assert.equal(importUsageFile(db, env.ws), 1);
      assert.equal(summarizeUsage(db).renderSeconds, 25);
      assert.equal(db.getMeta('usage_jsonl_offset'), String(readFileSync(file).length));
    } finally {
      db.close();
    }
  });

  test('runner 每轮结束写 usage 表，/api/usage 汇总花费、成片时长和渲染用时', async () => {
    const sdk = new FakeSdk();
    const r = await startRunner(testConfig(env.ws, env.claudeDir), { query: sdk.query });
    try {
      const { id } = await r.json('/api/sessions', { method: 'POST' });
      sdk.push({ type: 'result', subtype: 'success', is_error: false, duration_ms: 50, total_cost_usd: 0.25, permission_denials: [], session_id: 's' } as any);
      await r.api(`/api/sessions/${id}/messages`, post({ text: '一' }));
      await r.runner.sessions.idle();
      appendFileSync(join(env.ws, '.video-core/usage.jsonl'), JSON.stringify({ ts: '2026-10-27T10:00:00+08:00', kind: 'render', seconds: 17, durationMs: 31518 }) + '\n');
      assert.deepEqual(await r.json('/api/usage'), { totalCostUsd: 0.25, renderSeconds: 17, renderWallSeconds: 31.518, turns: 1, renders: 1, thirdParty: false });
      const row = r.runner.db.get<any>("SELECT * FROM usage WHERE kind = 'turn'");
      assert.deepEqual([row.session_id, row.source, row.cost_usd, row.duration_ms, row.ref], [id, 'web', 0.25, 50, null]);
    } finally {
      await r.close();
    }
  });
});
