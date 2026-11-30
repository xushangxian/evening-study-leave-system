-- ============================================================
-- 迁移 001：防代填 / 防冒名（设备绑定 + 自助请假码）
-- 幂等，可重复执行。适用已有数据的环境。
-- 执行：tcb db execute --env <envId> -f db/migration_001_device_pin.sql
-- ============================================================

-- ---------- 1. 请假记录增加设备标识 ----------
-- 空串表示：老数据，或浏览器禁用 localStorage 时的降级情况（服务端放行限额检查）
ALTER TABLE leaves ADD COLUMN IF NOT EXISTS device_id TEXT NOT NULL DEFAULT '';

-- 限额查询索引（一台设备一天几条）
CREATE INDEX IF NOT EXISTS idx_leaves_date_device ON leaves (leave_date, device_id);

-- ---------- 2. 请假码表（服务端专属，匿名不可读） ----------
-- 不能放进 roster：roster 对匿名可读，4 位数字的哈希会被离线爆破。
CREATE TABLE IF NOT EXISTS student_pins (
  name       TEXT PRIMARY KEY,
  pin_salt   TEXT NOT NULL,
  pin_hash   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 开启行级安全，但不为 anon 建任何 policy → 匿名默认拒绝
ALTER TABLE student_pins ENABLE ROW LEVEL SECURITY;
-- 双保险：显式收回 anon 的一切表权限（云函数走服务端 API Key 管理员权限，绕 RLS）
REVOKE ALL ON student_pins FROM anon;
