//! 读写 skill / MCP 文件夹的同步命令放在一条专用线程上按到达顺序执行，不占主线程（#574）。
//!
//! Tauri 把不带 `async` 的命令放在主线程上执行。扫描一轮（发现、读每个 skill、比内容）要几百毫秒到一两秒，
//! 窗口获得焦点、盯着的目录有变化都会重扫：主线程被占着时窗口收不到点击，别的命令也排不进来。
//! 挪到这里的命令彼此仍是一个接一个跑，和原来在主线程上一样，扫描与增删链接不会交错；
//! 托盘面板、菜单、外观这类要碰 AppKit 的命令照旧留在主线程上。
//!
//! 退出：以前主线程忙着时退不出去，命令天然不会被拦腰截断；挪出主线程之后由 `quit.rs` 显式收口——
//! [`close`] 之后还没轮到的不再执行，[`wait_idle`] 等正在执行的那条做完。
//! **等只能在主线程以外等**：命令的回答要经主线程交给网页（WebKit 的 URL scheme 回应在主线程上完成），
//! 主线程堵着等它，它就永远交不出回答（实测卡满等待上限）
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::ipc::Invoke;
use tauri::Runtime;

/// `tauri::generate_handler!` 生成的分发函数：认得这条命令就执行并返回 true
pub type Handler<R> = Box<dyn Fn(Invoke<R>) -> bool + Send + Sync>;

/// 合成应用的命令分发：`names` 里的命令交给专用线程上的 `files`，其余原地交给 `main`（即主线程）
pub fn split<R: Runtime>(
    names: &'static [&'static str],
    files: Handler<R>,
    main: Handler<R>,
) -> impl Fn(Invoke<R>) -> bool + Send + Sync + 'static {
    let files = Arc::new(files);
    let (tx, rx) = mpsc::channel::<Invoke<R>>();
    let worker = {
        let files = files.clone();
        std::thread::Builder::new()
            .name("sophia-files".into())
            .spawn(move || {
                for invoke in rx {
                    // 已经在退出：还没轮到的不再执行（窗口正在关，不该再开始一次写入或扫描）
                    if !GATE.begin() {
                        continue;
                    }
                    // 命令 panic 时整个退出，和在主线程上一样（发布档本就 panic = "abort"）：
                    // 不留一条死掉的线程，让之后的命令永远等不到回答
                    let run = std::panic::AssertUnwindSafe(|| files(invoke));
                    if std::panic::catch_unwind(run).is_err() {
                        std::process::abort();
                    }
                    GATE.end();
                }
            })
    };
    // 线程起不来（不该发生）：照旧在主线程上执行，慢但不丢命令
    let tx = match worker {
        Ok(_) => Some(tx),
        Err(e) => {
            log::error!("文件命令线程没起来，改在主线程上执行：{e}");
            None
        }
    };
    move |invoke| {
        if !names.contains(&invoke.message.command()) {
            return main(invoke);
        }
        match &tx {
            Some(tx) => match tx.send(invoke) {
                Ok(()) => true,
                Err(mpsc::SendError(invoke)) => files(invoke),
            },
            None => files(invoke),
        }
    }
}

/// 专用线程只有一条（`split` 每个进程调一次），它的进出记在这里
static GATE: Gate = Gate::new();

/// 退出时调：之后还没轮到的命令不再执行。返回此刻是否空闲（没有命令正在执行）。不等待，主线程上可以调
pub fn close() -> bool {
    GATE.close()
}

/// 等正在执行的那条命令做完，最多等 `patience`；做完了（或本来就空闲）返回 true。
/// **不能在主线程上调**：见模块说明
pub fn wait_idle(patience: Duration) -> bool {
    GATE.wait_idle(patience)
}

/// 命令的进出与关门：`begin` / `end` 夹住每条命令
struct Gate {
    state: Mutex<GateState>,
    idle: Condvar,
}

struct GateState {
    closed: bool,
    running: bool,
}

impl Gate {
    const fn new() -> Self {
        Gate {
            state: Mutex::new(GateState {
                closed: false,
                running: false,
            }),
            idle: Condvar::new(),
        }
    }

    /// 要开始一条命令：已关门返回 false（这条不执行）
    fn begin(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if state.closed {
            return false;
        }
        state.running = true;
        true
    }

    fn end(&self) {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state.running = false;
        self.idle.notify_all();
    }

    fn close(&self) -> bool {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state.closed = true;
        !state.running
    }

    fn wait_idle(&self, patience: Duration) -> bool {
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let (state, _) = self
            .idle
            .wait_timeout_while(state, patience, |s| s.running)
            .unwrap_or_else(|p| p.into_inner());
        !state.running
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;

    #[test]
    fn closing_mid_command_waits_for_it() {
        let gate = Arc::new(Gate::new());
        assert!(gate.begin());
        assert!(!gate.close(), "有命令在执行时关门返回「不空闲」");
        let done = Arc::new(AtomicBool::new(false));
        let worker = {
            let (gate, done) = (gate.clone(), done.clone());
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                done.store(true, Ordering::SeqCst);
                gate.end();
            })
        };
        assert!(gate.wait_idle(Duration::from_secs(5)));
        assert!(done.load(Ordering::SeqCst), "等到返回时那条命令必须已做完");
        worker.join().unwrap();
    }

    #[test]
    fn nothing_starts_after_close() {
        let gate = Gate::new();
        assert!(gate.close(), "空闲时关门返回「空闲」");
        assert!(gate.wait_idle(Duration::from_secs(1)));
        assert!(!gate.begin(), "关门后还没轮到的命令不再执行");
    }

    #[test]
    fn waiting_gives_up_after_patience() {
        let gate = Gate::new();
        assert!(gate.begin());
        gate.close();
        let started = Instant::now();
        assert!(!gate.wait_idle(Duration::from_millis(100)));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
