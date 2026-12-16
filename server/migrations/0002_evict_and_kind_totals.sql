-- #554：存满了按时间淘汰最旧的（src/ingest.ts），删除时要减账；统计页的两层 / 各类异常合计改成写入时累加，
-- 打开统计页不再把近 30 天的 counts_json 逐行拆开（42 万行时要好几秒，服务器版会卡住整个进程）。

-- 删一行每日上报：减掉插入时记的（各列 + 每行固定开销）。installs 里的那行与它的开销由定时任务清理后重算
CREATE TRIGGER daily_delete AFTER DELETE ON daily
BEGIN
  UPDATE budget SET v = v - (length(CAST(OLD.install_id AS BLOB)) + length(CAST(OLD.day AS BLOB)) + length(CAST(OLD.version AS BLOB)) + length(CAST(OLD.os AS BLOB)) + length(CAST(OLD.arch AS BLOB)) + length(CAST(OLD.counts_json AS BLOB)) + length(CAST(OLD.updated_at AS BLOB)))
      - (SELECT v FROM budget WHERE k = 'cost_daily_row')
    WHERE k = 'daily_bytes';
END;

-- 删一条事件：减掉插入时记的（各列 + 签名在两个索引里的两份 + 每条固定开销）。名额计数不动
CREATE TRIGGER event_delete AFTER DELETE ON event
BEGIN
  UPDATE budget SET v = v - (length(CAST(OLD.day AS BLOB)) + length(CAST(OLD.install_id AS BLOB)) + length(CAST(OLD.version AS BLOB)) + length(CAST(OLD.os AS BLOB)) + length(CAST(OLD.signature AS BLOB)) + length(CAST(OLD.body AS BLOB)) + length(CAST(OLD.at AS BLOB)) + 2 * length(CAST(OLD.signature AS BLOB)))
      - (SELECT v FROM budget WHERE k = 'cost_event_row')
    WHERE k = 'event_bytes';
END;

-- 每天各类异常次数之和（layer 是 self / external，kind 是类别）。随每日上报的插入、覆盖累加；
-- 每日上报只会整天地删（保留期、淘汰），删的时候这里同一天的行一起删（src/retention.ts、src/ingest.ts）
CREATE TABLE daily_kind (
  day   TEXT NOT NULL,
  layer TEXT NOT NULL,
  kind  TEXT NOT NULL,
  n     INTEGER NOT NULL,
  PRIMARY KEY (day, layer, kind)
);

-- 只记非零的类别，同一行再报内容没变时不动（D1 免费档按写入行数计，触发器里的写也算）。
-- 「WHERE」也让解析器分清 SELECT 的结尾与 ON CONFLICT
CREATE TRIGGER daily_kind_insert AFTER INSERT ON daily
BEGIN
  INSERT INTO daily_kind (day, layer, kind, n)
    SELECT NEW.day, l.key, j.key, j.value FROM json_each(NEW.counts_json) l, json_each(l.value) j WHERE j.value <> 0
    ON CONFLICT (day, layer, kind) DO UPDATE SET n = n + excluded.n;
END;

CREATE TRIGGER daily_kind_update AFTER UPDATE ON daily WHEN OLD.counts_json IS NOT NEW.counts_json
BEGIN
  INSERT INTO daily_kind (day, layer, kind, n)
    SELECT OLD.day, l.key, j.key, -j.value FROM json_each(OLD.counts_json) l, json_each(l.value) j WHERE j.value <> 0
    ON CONFLICT (day, layer, kind) DO UPDATE SET n = n + excluded.n;
  INSERT INTO daily_kind (day, layer, kind, n)
    SELECT NEW.day, l.key, j.key, j.value FROM json_each(NEW.counts_json) l, json_each(l.value) j WHERE j.value <> 0
    ON CONFLICT (day, layer, kind) DO UPDATE SET n = n + excluded.n;
END;

-- 已有的每日上报补算一遍
INSERT INTO daily_kind (day, layer, kind, n)
  SELECT d.day, l.key, j.key, SUM(j.value) FROM daily d, json_each(d.counts_json) l, json_each(l.value) j WHERE j.value <> 0 GROUP BY d.day, l.key, j.key;
