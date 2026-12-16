// 服务器上的 D1：用 Node 自带的 node:sqlite 实现接收服务用到的那一小块 D1 接口（prepare / bind / first / all / run / batch），
// 让 src/ 下同一份代码在 Worker 和服务器上都能跑（ADR 0006）。batch 与 D1 一样是一个事务
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

type Row = Record<string, unknown>;

/** D1 的绑定值：布尔按 0 / 1 存（D1 也是这样），undefined 不收（D1 也报错） */
function toSql(v: unknown): SQLInputValue {
  if (v === undefined) throw new TypeError("D1_TYPE_ERROR: undefined cannot be bound");
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as SQLInputValue;
}

class Statement {
  constructor(
    private readonly db: Database,
    readonly sql: string,
    readonly params: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]) {
    return new Statement(this.db, this.sql, values.map(toSql));
  }

  /** 同步执行：结果行（转成普通对象）与这条语句改了几行 */
  exec(): { results: Row[]; changes: number } {
    const results = this.db.raw.prepare(this.sql).all(...this.params).map((r) => ({ ...r }));
    return { results, changes: this.db.changes() };
  }

  async all<T = Row>() {
    return this.db.result<T>(this.exec());
  }

  async run<T = Row>() {
    return this.db.result<T>(this.exec());
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const row = this.exec().results[0];
    if (!row) return null;
    return (column === undefined ? row : row[column]) as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    return this.exec().results.map((r) => Object.values(r)) as T[];
  }
}

export class Database {
  readonly raw: DatabaseSync;
  private readonly changesStmt;
  private readonly sizeStmt;

  constructor(file: string) {
    this.raw = new DatabaseSync(file);
    // auto_vacuum = FULL 与 D1 一致：删掉、改写（截图挂上反馈会重写整行）腾出的页随即还给文件，库文件大小跟着实际数据走，
    // 字节预算的记账（test/capacity.test.ts）才对得上。只在建库时生效。
    // WAL：读写不互相等；忙了等 5 秒（备份、命令行查库时）。一次大删除（保留期、淘汰）会把 WAL 撑大，收尾后截回 64 MiB 以内。
    // secure_delete：删掉、改写的内容在库文件里清零，不留在空闲页里（备份是 VACUUM INTO 出来的，本来就不带）
    this.raw.exec(
      "PRAGMA auto_vacuum = FULL; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA journal_size_limit = 67108864;",
    );
    this.changesStmt = this.raw.prepare("SELECT changes() AS n");
    this.sizeStmt = this.raw.prepare("SELECT page_count * page_size AS n FROM pragma_page_count, pragma_page_size");
  }

  changes() {
    return Number((this.changesStmt.get() as { n: number }).n);
  }

  result<T>({ results, changes }: { results: Row[]; changes: number }) {
    const size = Number((this.sizeStmt.get() as { n: number }).n);
    return { success: true as const, results: results as T[], meta: { changes, size_after: size, rows_read: 0, rows_written: changes, duration: 0 } };
  }

  prepare(sql: string) {
    return new Statement(this, sql);
  }

  /** 一个事务里依次执行；任一条出错整批回滚、错误抛出（与 D1 一致） */
  async batch<T = Row>(statements: Statement[]) {
    this.raw.exec("BEGIN IMMEDIATE");
    try {
      const out = statements.map((s) => this.result<T>(s.exec()));
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }

  async exec(sql: string) {
    this.raw.exec(sql);
    return { count: 0, duration: 0 };
  }

  /** 一致的快照：VACUUM INTO 一个新文件（目标不能已存在） */
  backupTo(file: string) {
    this.raw.prepare("VACUUM INTO ?").run(file);
  }

  close() {
    this.raw.close();
  }
}

/**
 * 按文件名顺序应用迁移目录里还没应用过的 .sql，记在 d1_migrations（与 wrangler 同名同结构）。
 * 每个迁移一个事务。返回这次应用了哪些
 */
export function migrate(db: Database, dir: string): string[] {
  db.raw.exec(
    "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  );
  const done = new Set((db.raw.prepare("SELECT name FROM d1_migrations").all() as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    db.raw.exec("BEGIN IMMEDIATE");
    try {
      db.raw.exec(readFileSync(path.join(dir, name), "utf8"));
      db.raw.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
      db.raw.exec("COMMIT");
    } catch (e) {
      db.raw.exec("ROLLBACK");
      throw e;
    }
    applied.push(name);
  }
  return applied;
}

/** 给 src/ 用的 D1Database：类型上与 Worker 的绑定一致 */
export const asD1 = (db: Database) => db as unknown as D1Database;
