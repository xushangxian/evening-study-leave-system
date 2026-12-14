-- ============================================================
-- 晚自习请假收集系统 · PostgreSQL 数据库初始化脚本
-- 适用：腾讯云 CloudBase 国内站 PostgreSQL 数据库
-- 用法：在 CloudBase 控制台数据库面板或 `tcb db execute` 中整段执行
-- ============================================================

-- ---------- 1. 数据表 ----------

-- 班级名单（含学号；学号仅服务端可读，前端走 roster_public 视图）
CREATE TABLE IF NOT EXISTS roster (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  student_id TEXT NOT NULL DEFAULT ''
);

-- 请假记录
CREATE TABLE IF NOT EXISTS leaves (
  id         BIGSERIAL PRIMARY KEY,
  leave_date DATE NOT NULL,
  name       TEXT NOT NULL,
  slot       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  device_id  TEXT NOT NULL DEFAULT '',
  UNIQUE (leave_date, name)
);
CREATE INDEX IF NOT EXISTS idx_leaves_date_device ON leaves (leave_date, device_id);

-- 请假码（服务端专属，匿名不可读；不能放 roster 否则会被离线爆破）
-- pin_plain 为明文码，仅供班长后台查看/设置（匿名不可读）
CREATE TABLE IF NOT EXISTS student_pins (
  name       TEXT PRIMARY KEY,
  pin_salt   TEXT NOT NULL,
  pin_hash   TEXT NOT NULL,
  pin_plain  TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 长期请假（班长后台设置：某人一段连续日期无需每日提交）
-- 一人同一时刻只会有一段长期请假，name 唯一；提前结束 = 改 end_date（保留历史区间）
CREATE TABLE IF NOT EXISTS long_leaves (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  reason     TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

-- 全局配置（密钥字段只存服务端，不进公开视图）
CREATE TABLE IF NOT EXISTS app_config (
  key              TEXT PRIMARY KEY,
  class_name       TEXT NOT NULL,
  slots            JSONB NOT NULL,
  deadline         TEXT NOT NULL,
  pass_salt        TEXT NOT NULL,
  admin_pass_hash  TEXT NOT NULL,
  open_time        TEXT NOT NULL DEFAULT '06:00',
  push_token       TEXT NOT NULL DEFAULT '',
  channels         JSONB DEFAULT '{"wecom":false,"dingtalk":true,"qq":false}'::jsonb,
  wecom_webhook    TEXT DEFAULT '',
  dingtalk_webhook TEXT DEFAULT '',
  dingtalk_secret  TEXT DEFAULT '',
  qq_appid         TEXT DEFAULT '',
  qq_appsecret     TEXT DEFAULT '',
  qq_group_openid  TEXT DEFAULT ''
);

-- ---------- 3. 行级安全（RLS） ----------
-- leaves：匿名不可直读（防前台看到"谁请假了"）。前台经 submit 云函数 action=mine 只取本设备记录；
--         班长后台经 admin 云函数（口令）读全部。定时推送云函数以服务端权限读全部。
-- app_config：匿名不可读基表，通过 config_public 视图只暴露必要字段。
-- roster 基表不对 anon 开放（学号保密）；前端读 roster_public 视图（仅 id/name/sort_order）。
ALTER TABLE roster       ENABLE ROW LEVEL SECURITY;
ALTER TABLE leaves       ENABLE ROW LEVEL SECURITY;
ALTER TABLE long_leaves  ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_config   ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_pins ENABLE ROW LEVEL SECURITY;

-- 不创建 anon_read_leaves 策略；leaves 基表不对 anon 开放 SELECT。

-- student_pins 不建任何 anon policy，且显式收回 anon 权限（仅云函数管理员可读写）
REVOKE ALL ON student_pins FROM anon;

-- long_leaves 不建任何 anon policy，显式收回 anon 权限（仅云函数管理员可读写）
REVOKE ALL ON long_leaves FROM anon;

-- roster 基表：收回匿名权限（含学号，不能暴露——请假码为学号后四位）
REVOKE ALL ON roster FROM anon;
DROP POLICY IF EXISTS anon_read_roster ON roster;

-- ---------- 3.1 匿名可读视图 ----------
-- config_public：配置白名单；roster_public：名单白名单（无学号）
CREATE OR REPLACE VIEW config_public AS
  SELECT key, class_name, slots, deadline, open_time
  FROM app_config;

CREATE OR REPLACE VIEW roster_public AS
  SELECT id, name, sort_order
  FROM roster;
GRANT SELECT ON config_public TO anon;
GRANT SELECT ON roster_public TO anon;

-- ---------- 4. 示例初始数据 ----------
-- 默认口令：admin888
-- 哈希算法：sha256(pass_salt + password)
--   pass_salt       = 'demo-salt-2026'
--   admin_pass_hash = 867d52f2a3bb34fdd556573f6ab427f6d662a1f6ef1a7703a7de6085f6a68902
-- 修改口令可用 tools/roster.js 或后台设置页。
INSERT INTO app_config (key, class_name, slots, deadline, open_time, pass_salt, admin_pass_hash, channels)
VALUES (
  'main',
  '示例班级',
  '["18:00-19:30","自选时段"]'::jsonb,
  '17:30',
  '06:00',
  'demo-salt-2026',
  '867d52f2a3bb34fdd556573f6ab427f6d662a1f6ef1a7703a7de6085f6a68902',
  '{"wecom":false,"dingtalk":true,"qq":false}'::jsonb
)
ON CONFLICT (key) DO NOTHING;
