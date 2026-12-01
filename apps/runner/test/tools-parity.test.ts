// 对比测试：vc voiceover、vc extract-text 和模板里的 Python 原版结果一样。
// 金标准在 test/parity/golden/*.json，由 test/parity/gen_golden_small.py 用 Python 原版跑出来（改了用例或原版时重跑）。
// 比的是：退出码；成功时 stdout（Node 版末尾多一行 JSON）和 --out 写出的文件；sys.exit 的报错（stderr）。
// 用法错误（退出码 2）只比退出码：Python 把说明打到 stdout，vc 照惯例打到 stderr。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { main } from '../src/vc/main.ts';

type Case = {
  name: string;
  argv: string[];
  files: Record<string, string>;
  stdout: string;
  code: number;
  error?: string;
  exception?: string;
  outputs?: Record<string, string>;
};

const GOLDEN = new URL('./parity/golden/', import.meta.url).pathname;

function load(name: string): Case[] {
  return JSON.parse(readFileSync(join(GOLDEN, name), 'utf8')).cases;
}

async function runCase(tool: string, c: Case) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vc-parity-')));
  try {
    for (const [rel, b64] of Object.entries(c.files)) writeFileSync(join(dir, rel), Buffer.from(b64, 'base64'));
    let stdout = '';
    let stderr = '';
    const code = await main([tool, ...c.argv], {
      cwd: dir,
      env: { ...process.env, VC_WORKSPACE: '' },
      out: (t) => (stdout += t),
      err: (t) => (stderr += t),
    });
    const outputs: Record<string, string> = {};
    for (const rel of Object.keys(c.outputs ?? {})) outputs[rel] = readFileSync(join(dir, rel), 'utf8');
    return { code, stdout, stderr, outputs };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function check(c: Case, got: Awaited<ReturnType<typeof runCase>>) {
  assert.equal(got.code, c.code, `${c.name}：退出码（stderr：${got.stderr}）`);
  if (c.code === 2) return;
  if (c.error !== undefined) {
    assert.equal(got.stderr, c.error + '\n', `${c.name}：报错`);
    assert.equal(got.stdout, '', `${c.name}：出错时 stdout 应为空`);
    return;
  }
  if (c.exception !== undefined) {
    assert.equal(got.stdout, '', `${c.name}：出错时 stdout 应为空`);
    assert.notEqual(got.stderr, '', `${c.name}：出错要说原因`);
    return;
  }
  assert.ok(got.stdout.startsWith(c.stdout), `${c.name}：stdout\n期望：${JSON.stringify(c.stdout)}\n实际：${JSON.stringify(got.stdout)}`);
  const rest = got.stdout.slice(c.stdout.length);
  assert.match(rest, /^\{.*\}\n$/, `${c.name}：末尾一行 JSON`);
  JSON.parse(rest);
  assert.deepEqual(got.outputs, c.outputs ?? {}, `${c.name}：写出的文件`);
}

describe('和 Python 原版对比', () => {
  for (const [tool, file] of [
    ['voiceover', 'voiceover.json'],
    ['extract-text', 'extract_text.json'],
  ] as const) {
    test(`vc ${tool}：${file} 里的用例逐个一致`, async () => {
      const cases = load(file);
      assert.ok(cases.length > 50, '用例太少，金标准是不是没生成全');
      for (const c of cases) check(c, await runCase(tool, c));
    });
  }
});
