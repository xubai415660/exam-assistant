globalThis.examShortcuts ??= (() => {
  const mac = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || "");
  const names = { alt: mac ? "Option" : "Alt", ctrl: mac ? "Control" : "Ctrl", shift: "Shift", meta: mac ? "Command" : "Win" };
  const doubleKey = mac ? "Option" : "左 Alt";
  const actions = {
    solve_full: { page: "solve", label: "识题", message: "TRIGGER_SOLVE" },
    solve_crop: { page: "crop", label: "框选", message: "START_CROP" },
    boss_hide: { page: "toggle", label: "清屏／恢复", message: "BOSS_TOGGLE" },
    switch_mode: { page: "mode", label: "切模式", message: "SWITCH_MODE" },
    toggle_auto: { page: "auto", label: "自动识别", message: "TOGGLE_AUTO_RECOGNIZE" },
    toggle_badge: { page: "badge", label: "通道 B 角标", message: "TOGGLE_BADGE_CHANNEL" },
    toggle_icon: { page: "icon", label: "工具栏图标", message: "TOGGLE_TOOLBAR_ICON" }
  };
  const defaults = Object.fromEntries(Object.values(actions).map(({ page }, i) => [page, {
    alt: true, ctrl: false, shift: false, meta: false, code: `Digit${i + 1}`
  }]));
  const fromEvent = e => ({ alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey, code: e.code });
  const signature = sc => `${+!!sc.ctrl}:${+!!sc.alt}:${+!!sc.shift}:${+!!sc.meta}:${sc.code}`;
  // macOS 中文输入法在按 Option/Ctrl/Command 组合键时可能附带 keyCode=229 或 key="Process"，此时并非输入法组字。
  const isComposing = e => Boolean(
    e.isComposing ||
    (!e.altKey && !e.ctrlKey && !e.metaKey && (e.keyCode === 229 || e.key === "Process"))
  );
  const isDoubleKey = e => e.code === "AltLeft" || (mac && e.code === "AltRight");

  function format(sc) {
    const code = sc.code || "";
    const punctuation = { Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/" };
    const key = punctuation[code] || code.replace(/^(Digit|Key)/, "").replace(/^Numpad/, "Num ");
    return ["ctrl", "alt", "shift", "meta"].filter(mod => sc[mod]).map(mod => names[mod]).concat(key).join("+");
  }

  function formatChrome(value) {
    return value.replace(/⌥\+?/g, "Option+").replace(/⇧\+?/g, "Shift+")
      .replace(/⌃\+?/g, "Control+").replace(/⌘\+?/g, "Command+")
      .replace(/\bAlt\b/g, names.alt);
  }

  function match(e, sc) {
    if (!sc?.code) return false;
    const actual = fromEvent(e);
    if (/^Digit[0-9]$/.test(sc.code) && actual.code === `Numpad${sc.code.slice(5)}`) actual.code = sc.code;
    return signature(actual) === signature(sc);
  }

  function doubleTap(onTap, onFirst = () => {}) {
    let down = null;
    let last = null;
    function reset() {
      down = null;
      last = null;
    }
    return {
      reset,
      keydown(e) {
        if (e.repeat) return;
        if (!isDoubleKey(e) || isComposing(e) || e.ctrlKey || e.shiftKey || e.metaKey) {
          reset();
          return;
        }
        down = e.code;
      },
      keyup(e) {
        if (down !== e.code) return;
        down = null;
        if (isComposing(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
          reset();
          return;
        }
        if (last && last.code === e.code && e.timeStamp - last.at >= 40 && e.timeStamp - last.at < 380) {
          reset();
          onTap();
        } else {
          last = { at: e.timeStamp, code: e.code };
          onFirst();
        }
      }
    };
  }

  return { names, doubleKey, defaults, actions, fromEvent, signature, isComposing, isDoubleKey, format, formatChrome, match, doubleTap };
})();
