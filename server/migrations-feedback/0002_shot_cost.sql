-- 截图每行的固定开销 3072 → 5120（ADR 0006）：服务器上的 SQLite（node:sqlite）每张最大的截图实测多占 4674 字节
-- （溢出页的页指针、末页碎片、auto_vacuum 的指针映射页），D1 实测是 2184。两边用同一份迁移，取上界。
-- 改完立刻按新开销重算截图的账，删除触发器减的与插入时加的才对得上
UPDATE budget SET v = 5120 WHERE k = 'cost_shot_row';
UPDATE budget SET v = (SELECT COALESCE(SUM(bytes + 5120), 0) FROM shot) WHERE k = 'shot_bytes';
