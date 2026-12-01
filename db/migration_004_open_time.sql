-- ============================================================
-- 迁移 004：开放提交时刻改为后台可配置（默认 06:00）
-- 之前开盘时间 06:00 硬编码在前端与 submit 云函数；本次落库为
-- app_config.open_time，班长可在后台「设置」中修改，格式 HH:MM。
-- 日期逻辑不变：target 永远是提交当天，随日期自动更新。
-- ============================================================

-- 1) 增加列（已存在则跳过），默认 06:00
ALTER TABLE app_config ADD COLUMN IF NOT EXISTS open_time TEXT NOT NULL DEFAULT '06:00';

-- 2) 公开视图补充 open_time，使前台能读到当前开放时刻
CREATE OR REPLACE VIEW config_public AS
  SELECT key, class_name, slots, deadline, open_time
  FROM app_config;

-- 视图重建后需重新授予匿名读权限（CREATE OR REPLACE 不保留 grants 时需执行；保留则无害）
GRANT SELECT ON config_public TO anon;
