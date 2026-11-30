import { ACTION_LABELS, formatKeyCode } from './Controls.js';
import { DEFAULT_SETTINGS, normalizeSettings, saveSettings, trySetKeybind } from './GameSettings.js';

const GRAPHICS_NAMES = ['Performance', 'Balanced', 'High', 'Ultra'];
const GRAPHICS_HELP = [
    'Lower resolution and scene detail for the lightest rendering workload.',
    'A balanced resolution and scene detail budget. Recommended to start.',
    'Sharper rendering and more scene detail, with a higher graphics cost.',
    'The highest rendering resolution and scene detail. Uses the most graphics power.'
];

export function createSettingsPanel({ settings, onChange = () => {}, onOpen = () => {}, onClose = () => {} } = {}) {
    const panel = document.getElementById('settings-panel');
    if (!panel) throw new Error('The settings panel is missing from the game page.');
    const controls = document.getElementById('settings-keybinds');
    const status = document.getElementById('settings-status');
    const sliders = {
        mouseSensitivity: document.getElementById('setting-sensitivity'),
        fpsLimit: document.getElementById('setting-fps'),
        graphics: document.getElementById('setting-graphics')
    };
    const outputs = {
        mouseSensitivity: document.getElementById('setting-sensitivity-value'),
        fpsLimit: document.getElementById('setting-fps-value'),
        graphics: document.getElementById('setting-graphics-value')
    };
    const closeButton = document.getElementById('settings-close');
    const doneButton = document.getElementById('settings-done');
    const resetButton = document.getElementById('settings-reset');
    const openButtons = ['settings-open', 'settings-menu'].map(id => document.getElementById(id)).filter(Boolean);
    const buttons = new Map();
    const cleanups = [];
    let current = normalizeSettings(settings), opened = false, binding = null, returnFocus;
    let swallowEscapeRelease = false;

    function listen(target, name, callback, options) {
        target.addEventListener(name, callback, options);
        cleanups.push(() => target.removeEventListener(name, callback, options));
    }
    function message(text, error = false) {
        status.textContent = text;
        status.classList.toggle('error', error);
    }
    function render() {
        for (const [name, slider] of Object.entries(sliders)) slider.value = String(current[name]);
        outputs.mouseSensitivity.value = `${current.mouseSensitivity.toFixed(2)}×`;
        outputs.fpsLimit.value = `${current.fpsLimit} FPS`;
        outputs.graphics.value = GRAPHICS_NAMES[current.graphics];
        document.getElementById('setting-graphics-help').textContent =
            `${GRAPHICS_HELP[current.graphics]} Detail adapts automatically for smoother play.`;
        for (const [action, button] of buttons) {
            button.textContent = binding === action ? 'Press a key…' : formatKeyCode(current.keybinds[action]);
            button.setAttribute('aria-label', `${ACTION_LABELS[action]}: ${binding === action ? 'press a key' : formatKeyCode(current.keybinds[action])}`);
            button.classList.toggle('capturing', binding === action);
        }
    }
    function changed(next) {
        current = normalizeSettings(next);
        const saved = saveSettings(current);
        render();
        message(saved ? 'Saved automatically on this browser.' : 'Applied for this session. Browser storage is unavailable.');
        onChange(normalizeSettings(current));
    }
    function cancelBinding() {
        binding = null;
        render();
    }
    function open() {
        if (opened) return;
        returnFocus = document.activeElement;
        onOpen();
        opened = true;
        binding = null;
        render();
        message('Changes apply immediately and are saved on this browser.');
        panel.hidden = false;
        for (const button of openButtons) button.setAttribute('aria-expanded', 'true');
        closeButton.focus({ preventScroll: true });
    }
    function close() {
        if (!opened) return;
        cancelBinding();
        opened = false;
        panel.hidden = true;
        for (const button of openButtons) button.setAttribute('aria-expanded', 'false');
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        onClose();
    }

    for (const [action, label] of Object.entries(ACTION_LABELS)) {
        const row = document.createElement('div');
        row.className = 'keybind-row';
        const text = document.createElement('span');
        text.textContent = label;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'keybind-button';
        button.dataset.action = action;
        listen(button, 'click', () => {
            binding = action;
            render();
            message(`Press a key for ${label.toLowerCase()}. Esc cancels.`, false);
        });
        row.append(text, button);
        controls.append(row);
        buttons.set(action, button);
    }
    for (const [name, slider] of Object.entries(sliders)) listen(slider, 'input', () => {
        const value = Number(slider.value);
        cancelBinding();
        changed({ ...current, [name]: value });
    });
    for (const button of openButtons) {
        button.setAttribute('aria-controls', 'settings-panel');
        button.setAttribute('aria-expanded', 'false');
        listen(button, 'click', open);
    }
    listen(closeButton, 'click', close);
    listen(doneButton, 'click', close);
    listen(resetButton, 'click', () => { cancelBinding(); changed(DEFAULT_SETTINGS); });
    listen(window, 'keydown', event => {
        if (!opened) return;
        if (binding) {
            event.preventDefault(); event.stopImmediatePropagation();
            if (event.repeat || event.isComposing) return;
            if (event.key === 'Escape' || event.code === 'Escape') {
                swallowEscapeRelease = true;
                const cancelled = binding;
                cancelBinding();
                message('Key change cancelled.');
                buttons.get(cancelled).focus({ preventScroll: true });
                return;
            }
            if (event.ctrlKey || event.metaKey) {
                message('Use one key without Ctrl or the Windows key.', true);
                return;
            }
            const result = trySetKeybind(current, binding, event.code);
            if (result.error) { message(result.error, true); return; }
            const changedAction = binding;
            binding = null;
            changed(result.settings);
            buttons.get(changedAction).focus({ preventScroll: true });
            return;
        }
        if (event.key === 'Escape' || event.code === 'Escape') {
            swallowEscapeRelease = true;
            event.preventDefault(); event.stopImmediatePropagation(); close(); return;
        }
        if (event.key === 'Tab') {
            const focusable = [...panel.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex="0"]')];
            const first = focusable[0], last = focusable.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault(); last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault(); first?.focus();
            }
        }
    }, true);
    // Closing a menu must not let the same Esc release pause the resumed game.
    listen(window, 'keyup', event => {
        if (swallowEscapeRelease && (event.key === 'Escape' || event.code === 'Escape')) {
            swallowEscapeRelease = false;
            event.preventDefault(); event.stopImmediatePropagation();
        }
    }, true);
    render();
    return {
        open, close,
        setSettings(value) { current = normalizeSettings(value); cancelBinding(); },
        get isOpen() { return opened; },
        get settings() { return normalizeSettings(current); },
        dispose() {
            if (opened) close();
            for (const cleanup of cleanups) cleanup();
            controls.replaceChildren();
        }
    };
}
