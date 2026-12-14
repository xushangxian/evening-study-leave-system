-- 新增长期请假表 long_leaves（匿名不可读写，仅云函数访问）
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
