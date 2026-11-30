/** Shared physical-key bindings used by the controller and settings UI. */
export const DEFAULT_KEYBINDS = Object.freeze({
    forward: 'KeyW', backward: 'KeyS', left: 'KeyA', right: 'KeyD',
    run: 'ShiftLeft', jump: 'Space', interact: 'KeyE', freeCursor: 'AltLeft', pause: 'Escape'
});

export const ACTION_LABELS = Object.freeze({
    forward: 'Move forward', backward: 'Move backward', left: 'Move left', right: 'Move right',
    run: 'Run', jump: 'Small jump', interact: 'Interact', freeCursor: 'Free cursor (hold)', pause: 'Pause'
});

const KEY_CODE = /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|Arrow(?:Up|Down|Left|Right)|(?:Shift|Alt)(?:Left|Right)|Space|Enter|NumpadEnter|Backspace|Escape|Insert|Delete|Home|End|PageUp|PageDown|CapsLock|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Numpad(?:Add|Subtract|Multiply|Divide|Decimal))$/;

/** Browser/system shortcut modifiers and function keys cannot be rebound. */
export function isKeyBindingCode(code) {
    return typeof code === 'string' && KEY_CODE.test(code);
}

export function formatKeyCode(code) {
    if (typeof code !== 'string') return '';
    if (/^Key[A-Z]$/.test(code)) return code.slice(3);
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    const names = {
        ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
        ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', AltLeft: 'Left Alt', AltRight: 'Right Alt',
        Space: 'Space', Escape: 'Esc', Backquote: '`', Minus: '-', Equal: '=',
        BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
        Comma: ',', Period: '.', Slash: '/', PageUp: 'Page Up', PageDown: 'Page Down', CapsLock: 'Caps Lock'
    };
    if (names[code]) return names[code];
    if (code.startsWith('Numpad')) return `Numpad ${code.slice(6)}`;
    return code;
}

/** Validate persisted values. Duplicate/reserved-action checks belong to the UI. */
export function normalizeControls(value = {}) {
    const sensitivity = value?.mouseSensitivity;
    const mouseSensitivity = typeof sensitivity === 'number' && Number.isFinite(sensitivity)
        ? Math.max(0.2, Math.min(3, sensitivity)) : 1;
    const keybinds = {};
    for (const [action, fallback] of Object.entries(DEFAULT_KEYBINDS)) {
        const code = value?.keybinds?.[action];
        keybinds[action] = isKeyBindingCode(code) ? code : fallback;
    }
    return { mouseSensitivity, keybinds };
}
