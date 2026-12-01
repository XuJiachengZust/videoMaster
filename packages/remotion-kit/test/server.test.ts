// 素材服务：Range、CORS、路径限制。
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {after, before, describe, test} from 'node:test';
import {parseRange, startAssetServer, type AssetServer} from '../cli/server.ts';
import {joinAssetUrl} from '../src/lib/assets.ts';

describe('parseRange', () => {
  test('单段 Range', () => {
    assert.equal(parseRange(undefined, 100), null);
    assert.deepEqual(parseRange('bytes=0-9', 100), {start: 0, end: 9});
    assert.deepEqual(parseRange('bytes=90-', 100), {start: 90, end: 99});
    assert.deepEqual(parseRange('bytes=-10', 100), {start: 90, end: 99});
    assert.deepEqual(parseRange('bytes=50-1000', 100), {start: 50, end: 99});
    assert.equal(parseRange('bytes=100-', 100), 'invalid');
    assert.equal(parseRange('bytes=5-1', 100), 'invalid');
    assert.equal(parseRange('bytes=0-1,5-6', 100), 'invalid');
  });
});

describe('startAssetServer', () => {
  let dir = '';
  let server: AssetServer;
  const body = Buffer.from('0123456789abcdef');

  before(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'vc-render-srv-'));
    dir = path.join(root, 'edit');
    await mkdir(path.join(dir, 'assets'), {recursive: true});
    await writeFile(path.join(dir, 'assets', '产品 图.mp4'), body);
    await writeFile(path.join(root, 'secret.txt'), 'secret');
    server = await startAssetServer(dir);
  });
  after(async () => {
    await server.close();
    await rm(path.dirname(dir), {recursive: true, force: true});
  });

  test('整份读，带 CORS 和类型', async () => {
    const response = await fetch(joinAssetUrl(server.url, 'assets/产品 图.mp4'));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), body);
  });

  test('Range 分段读', async () => {
    const response = await fetch(joinAssetUrl(server.url, 'assets/产品 图.mp4'), {headers: {Range: 'bytes=4-7'}});
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), 'bytes 4-7/16');
    assert.equal(await response.text(), '4567');
    const bad = await fetch(joinAssetUrl(server.url, 'assets/产品 图.mp4'), {headers: {Range: 'bytes=99-'}});
    assert.equal(bad.status, 416);
    await bad.arrayBuffer();
  });

  test('HEAD 和 OPTIONS', async () => {
    const head = await fetch(joinAssetUrl(server.url, 'assets/产品 图.mp4'), {method: 'HEAD'});
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), '16');
    const options = await fetch(server.url + '/assets/x', {method: 'OPTIONS'});
    assert.equal(options.status, 204);
    assert.match(options.headers.get('access-control-allow-headers') ?? '', /Range/);
  });

  test('目录外、目录本身、不存在的都是 404', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets', '/nope.mp4', '/%E0%A4%A']) {
      const response = await fetch(server.url + p);
      assert.equal(response.status, 404, p);
      await response.arrayBuffer();
    }
  });
});
