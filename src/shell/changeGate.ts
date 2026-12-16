/// 「值变了才做」的闸：第一次问（组件刚挂上）不算变，之后同一个值不算变。
/// 用在「换了范围就清掉就地的状态」的 effect 上——挂载那一拍不该清，因为菜单命令（添加来源…）
/// 正是在页面挂上的那一拍交进来的（menuBus 留着等页面），挂载时清一遍就把它刚做的事抹掉了（#525）。
/// 记在闭包里，StrictMode 下 effect 多跑一遍也不会误判成变了。
export function changeGate<T>(initial: T): (value: T) => boolean {
  let last = initial;
  return (value) => {
    const changed = value !== last;
    last = value;
    return changed;
  };
}
