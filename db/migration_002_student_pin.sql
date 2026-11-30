-- 迁移 002：学号绑定 + 请假码明文查看（班长后台）
-- 1) roster 增加学号列
-- 2) student_pins 增加 pin_plain（仅云函数可读，供班长后台查看）
-- 3) roster 收回匿名权限：姓名走 roster_public 视图（不含学号），
--    防止"学号匿名可读 → 请假码（学号后四位）泄露"
ALTER TABLE roster ADD COLUMN IF NOT EXISTS student_id TEXT NOT NULL DEFAULT '';
ALTER TABLE student_pins ADD COLUMN IF NOT EXISTS pin_plain TEXT NOT NULL DEFAULT '';

REVOKE ALL ON roster FROM anon;
DROP POLICY IF EXISTS anon_read_roster ON roster;

CREATE OR REPLACE VIEW roster_public AS
  SELECT id, name, sort_order FROM roster;
GRANT SELECT ON roster_public TO anon;

-- 回滚（谨慎执行）：
--   DROP VIEW IF EXISTS roster_public;
--   ALTER TABLE roster DROP COLUMN IF EXISTS student_id;
--   ALTER TABLE student_pins DROP COLUMN IF EXISTS pin_plain;
--   CREATE POLICY anon_read_roster ON roster FOR SELECT TO anon USING (true);
--   GRANT SELECT ON roster TO anon;
