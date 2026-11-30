-- ============================================================
-- 晚自习请假收集系统 · PostgreSQL 数据库初始化脚本
-- 适用：腾讯云 CloudBase 国内站 PostgreSQL 数据库
-- 用法：在 CloudBase 控制台数据库面板或 `tcb db execute` 中整段执行
-- ============================================================

-- ---------- 1. 数据表 ----------

-- 班级名单
CREATE TABLE IF NOT EXISTS roster (
  id         BIGSERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL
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
CREATE TABLE IF NOT EXISTS student_pins (
  name       TEXT PRIMARY KEY,
  pin_salt   TEXT NOT NULL,
  pin_hash   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 全局配置（密钥字段只存服务端，不进公开视图）
CREATE TABLE IF NOT EXISTS app_config (
  key              TEXT PRIMARY KEY,
  class_name       TEXT NOT NULL,
  slots            JSONB NOT NULL,
  deadline         TEXT NOT NULL,
  pass_salt        TEXT NOT NULL,
  admin_pass_hash  TEXT NOT NULL,
  push_token       TEXT NOT NULL DEFAULT '',
  channels         JSONB DEFAULT '{"wecom":false,"dingtalk":true,"qq":false}'::jsonb,
  wecom_webhook    TEXT DEFAULT '',
  dingtalk_webhook TEXT DEFAULT '',
  dingtalk_secret  TEXT DEFAULT '',
  qq_appid         TEXT DEFAULT '',
  qq_appsecret     TEXT DEFAULT '',
  qq_group_openid  TEXT DEFAULT ''
);

-- ---------- 2. 公开配置视图 ----------
-- 前端匿名只能读这个视图，物理密钥字段（口令哈希、Webhook、Secret）不暴露。
CREATE OR REPLACE VIEW config_public AS
  SELECT key, class_name, slots, deadline
  FROM app_config;

-- ---------- 3. 行级安全策略（RLS）----------
-- 说明：CloudBase 匿名登录用户需要能读名单与当日请假记录以及公开配置。
-- 写操作统一走云函数（服务端权限），不对匿名开放。
ALTER TABLE roster      ENABLE ROW LEVEL SECURITY;
ALTER TABLE leaves      ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_config  ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_pins ENABLE ROW LEVEL SECURITY;
-- student_pins 不建任何 anon policy，且显式收回 anon 权限（仅云函数管理员可读写）
REVOKE ALL ON student_pins FROM anon;

DROP POLICY IF EXISTS anon_read_roster ON roster;
CREATE POLICY anon_read_roster ON roster FOR SELECT TO anon USING (true);

DROP POLICY IF EXISTS anon_read_leaves ON leaves;
CREATE POLICY anon_read_leaves ON leaves FOR SELECT TO anon USING (true);

-- 注意：前端读的是 config_public 视图，需对该视图授予 SELECT；
-- app_config 基表不对 anon 开放。
GRANT SELECT ON config_public TO anon;

-- ---------- 4. 示例初始数据 ----------
-- 默认口令：admin888
-- 哈希算法：sha256(pass_salt + password)
--   pass_salt       = 'demo-salt-2026'
--   admin_pass_hash = 867d52f2a3bb34fdd556573f6ab427f6d662a1f6ef1a7703a7de6085f6a68902
-- 修改口令可用 tools/roster.js 或后台设置页。
INSERT INTO app_config (key, class_name, slots, deadline, pass_salt, admin_pass_hash, channels)
VALUES (
  'main',
  '示例班级',
  '["18:00-19:30","自选时段"]'::jsonb,
  '17:30',
  'demo-salt-2026',
  '867d52f2a3bb34fdd556573f6ab427f6d662a1f6ef1a7703a7de6085f6a68902',
  '{"wecom":false,"dingtalk":true,"qq":false}'::jsonb
)
ON CONFLICT (key) DO NOTHING;
