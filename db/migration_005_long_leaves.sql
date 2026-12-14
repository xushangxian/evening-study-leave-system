-- ============================================================
-- 迁移 005：新增长期请假表 long_leaves
-- 班长后台可为某位同学设置一段连续日期的长期请假（无需每日提交）：
--   - 一人同一时刻一段记录（name 唯一），提前结束 = 改 end_date（保留历史）
--   - 匿名完全不可读写（REVOKE ALL FROM anon），仅服务端云函数访问
--   - 请假名单显示长期请假者并标注；未请假名单排除之；长期期间禁止本人提交
-- ============================================================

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

ALTER TABLE long_leaves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON long_leaves FROM anon;
