export function warnBeforeLeaving(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = true;
}

// 提示只显示当前系统的按键，不让用户自己辨认。
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
export const findKeys = mac ? "⌘K" : "Ctrl K";
export const newChatKeys = mac ? "⇧⌘O" : "Ctrl Shift O";
