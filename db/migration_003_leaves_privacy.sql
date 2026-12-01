-- 前台隐私隔离：撤销匿名对请假明细表 leaves 的直接读取。
-- 匿名前台改为通过 submit 云函数 action=mine 仅取本设备当天记录（其他成员对前台不可见）；
-- 班长后台通过 admin 云函数（口令）读取全部。表级 SELECT 回收后 anon_read_leaves 策略即失效。
-- 幂等：重复执行无副作用。
REVOKE SELECT ON leaves FROM anon;

-- 回滚（如需恢复匿名直读，手动执行）：GRANT SELECT ON leaves TO anon;
