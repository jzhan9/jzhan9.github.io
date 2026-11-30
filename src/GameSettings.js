import { DEFAULT_KEYBINDS, ACTION_LABELS, formatKeyCode, isKeyBindingCode, normalizeControls } from './Controls.js';

export const SETTINGS_STORAGE_KEY = 'tonichi.find-sakura.settings.v1';
export const DEFAULT_SETTINGS = Object.freeze({
    mouseSensitivity: 1,
    fpsLimit: 60,
    graphics: 1,
    keybinds: Object.freeze({ ...DEFAULT_KEYBINDS })
});

function clampNumber(value, fallback, min, max) {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** Treat saved data as untrusted; always return a complete independent object. */
export function normalizeSettings(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const controls = normalizeControls(source);
    const codes = Object.values(controls.keybinds);
    const unique = new Set(codes).size === codes.length;
    const reserved = Object.entries(controls.keybinds).some(([action, code]) => code === 'Escape' && action !== 'pause');
    return {
        mouseSensitivity: controls.mouseSensitivity,
        fpsLimit: Math.round(clampNumber(source.fpsLimit, DEFAULT_SETTINGS.fpsLimit, 30, 144)),
        graphics: Math.round(clampNumber(source.graphics, DEFAULT_SETTINGS.graphics, 0, 3)),
        keybinds: unique && !reserved ? { ...controls.keybinds } : { ...DEFAULT_KEYBINDS }
    };
}

export function loadSettings(storage) {
    try {
        const store = storage === undefined ? globalThis.localStorage : storage;
        const raw = store?.getItem?.(SETTINGS_STORAGE_KEY);
        return normalizeSettings(raw ? JSON.parse(raw) : null);
    } catch (_) {
        return normalizeSettings(null);
    }
}

export function saveSettings(settings, storage) {
    try {
        const store = storage === undefined ? globalThis.localStorage : storage;
        if (typeof store?.setItem !== 'function') return false;
        store.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalizeSettings(settings)));
        return true;
    } catch (_) {
        return false;
    }
}

/** A rejected rebind leaves the current valid settings intact. */
export function trySetKeybind(settings, action, code) {
    const current = normalizeSettings(settings);
    if (!Object.hasOwn(DEFAULT_KEYBINDS, action)) return { settings: current, error: 'Choose a control to change.' };
    if (!isKeyBindingCode(code)) return { settings: current, error: 'Choose a letter, number, arrow, modifier, or other game key.' };
    if (code === 'Escape' && action !== 'pause') return { settings: current, error: 'Esc is reserved for pausing and closing menus.' };
    const conflict = Object.keys(DEFAULT_KEYBINDS).find(other => other !== action && current.keybinds[other] === code);
    if (conflict) return { settings: current, error: `${formatKeyCode(code)} is already used for ${ACTION_LABELS[conflict].toLowerCase()}. Choose another key.` };
    return { settings: { ...current, keybinds: { ...current.keybinds, [action]: code } }, error: null };
}
