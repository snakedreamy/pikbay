export const keyRows = [
  'Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12 PrintScreen ScrollLock Pause',
  'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Insert Home PageUp',
  'Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash Delete End PageDown',
  'CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter',
  'ShiftLeft KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight ArrowUp',
  'ControlLeft MetaLeft AltLeft Space AltRight MetaRight ContextMenu ControlRight ArrowLeft ArrowDown ArrowRight',
].map((row) => row.split(' '));
export const numpad = [
  'NumLock',
  'NumpadDivide',
  'NumpadMultiply',
  'NumpadSubtract',
  'Numpad7',
  'Numpad8',
  'Numpad9',
  'NumpadAdd',
  'Numpad4',
  'Numpad5',
  'Numpad6',
  'Numpad1',
  'Numpad2',
  'Numpad3',
  'NumpadEnter',
  'Numpad0',
  'NumpadDecimal',
];
const labels: Record<string, string> = {
  Escape: 'Esc',
  PrintScreen: 'Prt',
  ScrollLock: 'Scr',
  Pause: 'Pause',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  Backspace: '⌫',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Insert: 'Ins',
  Delete: 'Del',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  CapsLock: 'Caps',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ContextMenu: '☰',
  NumLock: 'Num',
  NumpadDivide: '/',
  NumpadMultiply: '×',
  NumpadSubtract: '−',
  NumpadAdd: '+',
  NumpadEnter: '↵',
  NumpadDecimal: '.',
};
/** 保留 code 作身份，键帽只作位置参考，不记录输入文字。 */
export function cap(code: string) {
  return (
    labels[code] ??
    code
      .replace(/^(Key|Digit|Numpad)/, '')
      .replace(/Left$|Right$/, '')
      .replace('Control', 'Ctrl')
  );
}

export const patterns = [
  'white',
  'black',
  'red',
  'green',
  'blue',
  'gray',
  'uniform',
  'ramp',
  'mesh',
  'clarity',
  'motion',
];
/** 以实际画布像素绘制测试图案，不根据截图猜测面板缺陷。 */
export function paintPattern(canvas: HTMLCanvasElement, pattern: string, level: number, offset: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width,
    h = canvas.height;
  ctx.fillStyle =
    pattern === 'uniform'
      ? `rgb(${level} ${level} ${level})`
      : pattern === 'green'
        ? '#00ff00'
        : patterns.indexOf(pattern) < 5
          ? pattern
          : '#17191c';
  ctx.fillRect(0, 0, w, h);
  if (pattern === 'gray')
    for (let i = 0; i < 32; i++) {
      const g = Math.round((i * 255) / 31);
      ctx.fillStyle = `rgb(${g} ${g} ${g})`;
      ctx.fillRect(Math.floor((i * w) / 32), 0, Math.ceil(w / 32), h);
    }
  if (pattern === 'ramp')
    ['#fff', '#f00', '#0f0', '#00f'].forEach((col, i) => {
      const ramp = ctx.createLinearGradient(0, 0, w, 0);
      ramp.addColorStop(0, '#000');
      ramp.addColorStop(1, col);
      ctx.fillStyle = ramp;
      ctx.fillRect(0, (i * h) / 4, w, Math.ceil(h / 4));
    });
  if (pattern === 'mesh') {
    ctx.strokeStyle = '#eee';
    ctx.beginPath();
    const spacing = Math.max(8, Math.round(Math.min(w, h) / 12));
    for (let x = (Math.round(w / 2) % spacing) + 0.5; x < w; x += spacing) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = (Math.round(h / 2) % spacing) + 0.5; y < h; y += spacing) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, Math.min(w, h) * 0.44, 0, Math.PI * 2);
    ctx.stroke();
  }
  if (pattern === 'clarity') {
    ctx.fillStyle = '#fff';
    for (let x = 0; x < w; x += 2) ctx.fillRect(x, 0, 1, Math.floor(h * 0.2));
    for (let i = 0; i < 6; i++) {
      const px = 10 + i * 4;
      ctx.font = `${px}px sans-serif`;
      ctx.fillText(
        `${px}px   Aa Bb Mm 01lI O0   文字清晰度   abcdefghijklmnopqrstuvwxyz   0123456789`,
        20,
        h * (0.3 + 0.12 * i)
      );
    }
  }
  if (pattern === 'motion') {
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = ['#fff', '#72e8ce', '#ffad26'][i];
      const x = Math.round((offset / (i + 1)) % (w + 90)) - 90;
      for (let j = 0; j < 8; j++) ctx.fillRect(x + j * 11, h * (0.12 + i * 0.3), 6, h * 0.14);
    }
  }
}
