// 客户库表结构。版本号存在 PRAGMA user_version；加字段、加表就在 MIGRATIONS 末尾追加一版，已发布的版本不要改。
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db.ts';

export type Migration = {
  version: number;
  /** 事务外的准备（读文件系统等），结果传给 up。 */
  prepare?: (workspace: string) => unknown;
  up: (db: Db, prepared: unknown) => void;
};

export const PLATFORMS = ['douyin', 'xiaohongshu', 'shipinhao'] as const;
export const STAGES = ['选题', '脚本', '录制', '剪辑', '成片', '已交付'] as const;
export const STATUSES = ['进行中', '待确认', '已确认', '暂停', '取消'] as const;
export const DECISION_KINDS = ['选题', '脚本', '成片', '其他'] as const;
export const DECISION_STATUSES = ['待决定', '已决定', '作废'] as const;
export const SOURCES = ['网页', '飞书'] as const;
/** 视频出片的方式（docs/mvp.md“Remotion 底座”）：fast 快速模式（vc-render 按参数出片，缺省），expert 专家模式（vc-studio 工程）。 */
export const CONTENT_MODES = ['fast', 'expert'] as const;
/** 内置风格（vc-render 自带）。客户自己的模板编号 STY-0001 起，存在 style 表。 */
export const BUILTIN_STYLES = [
  { id: 'clean', name: '简洁口播' },
  { id: 'knowledge', name: '知识卡片' },
  { id: 'variety', name: '综艺花字' },
  { id: 'business', name: '商务稳重' },
] as const;

const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');

const V1 = `
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE counter (
  prefix TEXT PRIMARY KEY,
  last INTEGER NOT NULL
);

CREATE TABLE ip (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  doc TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE account (
  id TEXT PRIMARY KEY,
  ip_id TEXT NOT NULL REFERENCES ip (id),
  platform TEXT NOT NULL CHECK (platform IN (${list(PLATFORMS)})),
  handle TEXT NOT NULL,
  url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX account_ip ON account (ip_id);

CREATE TABLE content (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  ip_id TEXT REFERENCES ip (id),
  account_id TEXT REFERENCES account (id),
  platform TEXT CHECK (platform IN (${list(PLATFORMS)})),
  stage TEXT NOT NULL DEFAULT '选题' CHECK (stage IN (${list(STAGES)})),
  status TEXT NOT NULL DEFAULT '进行中' CHECK (status IN (${list(STATUSES)})),
  next TEXT,
  dir TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE decision (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN (${list(DECISION_KINDS)})),
  content_id TEXT REFERENCES content (id),
  title TEXT NOT NULL,
  question TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  allow_text INTEGER NOT NULL DEFAULT 0,
  snapshots TEXT NOT NULL DEFAULT '[]',
  page TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '待决定' CHECK (status IN (${list(DECISION_STATUSES)})),
  created_at TEXT NOT NULL,
  closed_at TEXT,
  source TEXT CHECK (source IN (${list(SOURCES)})),
  actor TEXT,
  option_id TEXT,
  words TEXT,
  session_id TEXT,
  confirmed INTEGER,
  reason TEXT
);
CREATE INDEX decision_content ON decision (content_id, status);
CREATE INDEX decision_status ON decision (status);

CREATE TABLE material (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  status TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}',
  outputs TEXT NOT NULL DEFAULT '{}',
  thumbnail TEXT,
  error TEXT,
  origin TEXT NOT NULL DEFAULT 'upload' CHECK (origin IN ('upload', 'scan', 'legacy')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE session (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('web', 'feishu')),
  title TEXT NOT NULL,
  claude_session_id TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  cursor INTEGER NOT NULL DEFAULT 0,
  active_turn INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'render')),
  session_id TEXT,
  source TEXT,
  cost_usd REAL,
  duration_ms INTEGER,
  seconds REAL,
  ref TEXT UNIQUE
);
CREATE INDEX usage_kind ON usage (kind, ts);
`;

const V2 = `
CREATE TABLE style (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base TEXT NOT NULL CHECK (base IN (${list(BUILTIN_STYLES.map((s) => s.id))})),
  file TEXT NOT NULL,
  doc TEXT,
  source TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
ALTER TABLE ip ADD COLUMN style TEXT;
ALTER TABLE content ADD COLUMN style TEXT;
`;

const V3 = `
CREATE TABLE fetch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  url TEXT NOT NULL,
  platform TEXT,
  item_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'needs_upload')),
  error_code TEXT,
  exit_code INTEGER,
  out_dir TEXT NOT NULL,
  counted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX fetch_started ON fetch (started_at);
`;

// 知识库：material 表加字段（来源、平台、元数据、文本、联系表、是否删了视频……），origin 改成知识库的来源
// （upload／link／article），原来的 upload／scan／legacy 挪到 via；用在哪里记在 knowledge_use；fetch 日志分 video／article 两类限额。
// SQLite 改不了 CHECK 约束，material 表按“建新表、搬数据、改名”重建。
const V5 = `
CREATE TABLE material_v5 (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL,
  status TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '[]',
  meta TEXT NOT NULL DEFAULT '{}',
  outputs TEXT NOT NULL DEFAULT '{}',
  thumbnail TEXT,
  error TEXT,
  origin TEXT NOT NULL DEFAULT 'upload' CHECK (origin IN ('upload', 'link', 'article')),
  via TEXT NOT NULL DEFAULT 'web' CHECK (via IN ('web', 'scan', 'legacy', 'link')),
  platform TEXT,
  source_url TEXT,
  source_key TEXT,
  title TEXT,
  uploader TEXT,
  published_at TEXT,
  duration REAL,
  stats TEXT,
  cover TEXT,
  texts TEXT NOT NULL DEFAULT '[]',
  sheets TEXT NOT NULL DEFAULT '[]',
  video_deleted INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  customer_message TEXT,
  job TEXT CHECK (job IN ('keep', 'refetch')),
  keep_until TEXT,
  search_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO material_v5 (id, name, kind, scope, path, size, status, steps, meta, outputs, thumbnail, error, origin, via, title, duration, texts, sheets,
    created_at, updated_at)
  SELECT id, name, kind, scope, path, size, status, steps, meta, outputs, thumbnail, error, 'upload',
    CASE origin WHEN 'scan' THEN 'scan' WHEN 'legacy' THEN 'legacy' ELSE 'web' END, name,
    CASE WHEN json_valid(meta) THEN json_extract(meta, '$.duration') END,
    CASE WHEN json_valid(outputs) AND json_type(outputs, '$.transcript') = 'text' THEN json_array(json_extract(outputs, '$.transcript')) ELSE '[]' END,
    CASE WHEN json_valid(outputs) AND json_type(outputs, '$.sheet') = 'text' THEN json_array(json_extract(outputs, '$.sheet')) ELSE '[]' END,
    created_at, updated_at
  FROM material;
DROP TABLE material;
ALTER TABLE material_v5 RENAME TO material;
CREATE INDEX material_status ON material (status);
CREATE INDEX material_source_key ON material (source_key);
CREATE TABLE knowledge_use (
  material_id TEXT NOT NULL REFERENCES material (id),
  target TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (material_id, target)
);
ALTER TABLE fetch ADD COLUMN kind TEXT NOT NULL DEFAULT 'video' CHECK (kind IN ('video', 'article'));
`;

// 知识库条目的字数（文章正文、文档抽出的文字、字幕或转写），和“客户上传补上的”（导入不了的链接条目由客户上传视频补上：原文件名、存放路径、大小、时间，JSON）。
const V6 = `
ALTER TABLE material ADD COLUMN chars INTEGER;
ALTER TABLE material ADD COLUMN customer_upload TEXT;
`;

// 会话涉及的所有视频（JSON 数组）；用量多一种 compact（压缩上下文那次调用的花费）。SQLite 改不了 CHECK，usage 重建一张。
const V7 = `
ALTER TABLE session ADD COLUMN videos TEXT NOT NULL DEFAULT '[]';
CREATE TABLE usage_v7 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('turn', 'render', 'compact')),
  session_id TEXT,
  source TEXT,
  cost_usd REAL,
  duration_ms INTEGER,
  seconds REAL,
  ref TEXT UNIQUE
);
INSERT INTO usage_v7 (id, ts, kind, session_id, source, cost_usd, duration_ms, seconds, ref)
  SELECT id, ts, kind, session_id, source, cost_usd, duration_ms, seconds, ref FROM usage;
DROP TABLE usage;
ALTER TABLE usage_v7 RENAME TO usage;
CREATE INDEX usage_kind ON usage (kind, ts);
`;

const ID_NAME = /^(IP|ACC|CNT|DEC|STY)-(\d{1,9})(?!\d)/;

/**
 * 老工作区里已经用过的编号（目录名、文件名，如 operations/<IP>/content/CNT-0003/、data/media/CNT-0005/），
 * 新库的计数从它们之后接着发，免得新的 CNT-0001 撞上老素材目录。
 */
export function existingIds(workspace: string): Record<string, number> {
  const max: Record<string, number> = { IP: 0, ACC: 0, CNT: 0, DEC: 0, STY: 0 };
  const seen = (name: string) => {
    const m = ID_NAME.exec(name);
    if (m) max[m[1]] = Math.max(max[m[1]], Number(m[2]));
  };
  const walk = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      seen(e.name);
      if (e.isDirectory() && depth > 0) walk(join(dir, e.name), depth - 1);
    }
  };
  walk(join(workspace, 'operations'), 5);
  walk(join(workspace, 'data', 'media'), 0);
  return max;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    prepare: existingIds,
    up(db, prepared) {
      db.exec(V1);
      const seeds = (prepared ?? {}) as Record<string, number>;
      for (const prefix of ['IP', 'ACC', 'CNT', 'DEC']) {
        db.run('INSERT INTO counter (prefix, last) VALUES (?, ?)', prefix, seeds[prefix] ?? 0);
      }
    },
  },
  {
    // 动画风格：客户自己的模板（style 表，STY-0001 起）；IP 的默认风格、内容指定的风格
    version: 2,
    prepare: existingIds,
    up(db, prepared) {
      db.exec(V2);
      const seeds = (prepared ?? {}) as Record<string, number>;
      db.run('INSERT INTO counter (prefix, last) VALUES (?, ?) ON CONFLICT (prefix) DO NOTHING', 'STY', seeds.STY ?? 0);
    },
  },
  {
    // vc fetch 的调用日志（也用来算每天的限额）
    version: 3,
    up(db) {
      db.exec(V3);
    },
  },
  {
    // 会话绑定视频（网页工作台的视频详情页右侧对话）
    version: 4,
    up(db) {
      db.exec('ALTER TABLE session ADD COLUMN content TEXT');
    },
  },
  {
    // 知识库（见上面 V5 的说明）
    version: 5,
    up(db) {
      db.exec(V5);
    },
  },
  {
    // 知识库条目的字数、客户上传补上的视频
    version: 6,
    up(db) {
      db.exec(V6);
    },
  },
  {
    // 会话涉及的所有视频；用量记压缩上下文的花费（docs/mvp.md“会话压缩”）
    version: 7,
    up(db) {
      db.exec(V7);
    },
  },
  {
    // 会话数据上报读到哪里（docs/mvp.md“数据收集记录”，src/telemetry/）：一个来源一行，position 的格式由来源自己定
    version: 8,
    up(db) {
      db.exec(`CREATE TABLE upload_cursor (
  source TEXT PRIMARY KEY,
  position TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
    },
  },
  {
    // 快速模式和专家模式（docs/mvp.md“Remotion 底座”）：content.mode，老的视频都是快速模式
    version: 9,
    up(db) {
      db.exec(`ALTER TABLE content ADD COLUMN mode TEXT NOT NULL DEFAULT 'fast' CHECK (mode IN (${list(CONTENT_MODES)}))`);
    },
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;
