import { FirstPersonControls as VendorControls } from '/vendor/lcc-web-sdk/0.6.4/examples/engine/three/FirstPersonControls.js';

const movementCodes = new Map([
    ['KeyW', 'w'], ['KeyA', 'a'], ['KeyS', 's'], ['KeyD', 'd'],
    ['KeyQ', 'q'], ['KeyE', 'e'],
    ['ArrowUp', 'arrowup'], ['ArrowDown', 'arrowdown'],
    ['ArrowLeft', 'arrowleft'], ['ArrowRight', 'arrowright'],
    ['ShiftLeft', 'shift'], ['ShiftRight', 'shift']
]);
const movementKeys = new Set(movementCodes.values());

function movementKey(event) {
    if (event.code && event.code !== 'Unidentified') {
        return movementCodes.get(event.code);
    }
    const key = event.key?.toLowerCase();
    return movementKeys.has(key) ? key : undefined;
}

function isShortcut(event) {
    return event.ctrlKey || event.metaKey || event.altKey ||
        ['Control', 'Meta', 'Alt', 'AltGraph'].includes(event.key) ||
        /^(Control|Meta|Alt)(Left|Right)$/.test(event.code || '');
}

function isEditable(target) {
    if (!target) return false;
    return target.isContentEditable ||
        ['input', 'textarea', 'select'].includes(target.tagName?.toLowerCase()) ||
        Boolean(target.closest?.('[role="textbox"]'));
}

function opensNativeMenu(event) {
    return ['ContextMenu', 'F10'].includes(event.code) || ['ContextMenu', 'F10'].includes(event.key);
}

/** Add reliable input cancellation without modifying the supplied SDK. */
export class FirstPersonControls extends VendorControls {
    constructor(camera, container) {
        super(camera, container);
        this._pressedInputs = new Map();
        this._onVisibilityChange = () => {
            if (document.hidden) this.stop();
        };
        this._onPageHide = () => this.stop();
        this._onWindowFocus = () => this.stop();
        this._onEditableFocus = (event) => {
            if (isEditable(event.target)) this.stop();
        };
        // Browser menus and IME can consume keyup without blurring the page.
        // Cancel at entry, rather than waiting for a release that may never arrive.
        this._onInputInterruption = () => this.stop();
        this._onKeyboardInterruption = (event) => {
            if (opensNativeMenu(event) || isShortcut(event) || event.isComposing ||
                isEditable(event.target) || event.key === 'Escape' || event.code === 'Escape') this.stop();
        };
        // Release physical keys before a widget can swallow the bubbling event.
        window.removeEventListener('keyup', this._onKeyUpFunc);
        window.addEventListener('keyup', this._onKeyUpFunc, true);
        window.addEventListener('keydown', this._onKeyboardInterruption, true);
        document.addEventListener('contextmenu', this._onInputInterruption, true);
        document.addEventListener('compositionstart', this._onInputInterruption, true);
        document.addEventListener('visibilitychange', this._onVisibilityChange);
        document.addEventListener('focusin', this._onEditableFocus);
        window.addEventListener('pagehide', this._onPageHide);
        window.addEventListener('focus', this._onWindowFocus);
    }

    stop() {
        this._clearInput();
    }

    _clearInput() {
        super._clearInput();
        this._pressedInputs?.clear();
        this._moving = false;
        this._lastClientX = undefined;
        this._lastClientY = undefined;
        this._deltaTimeArr.length = 0;
    }

    _onKeyDown(event) {
        if (event.key === 'Escape' || event.code === 'Escape') {
            event.preventDefault();
            this.stop();
            return;
        }
        // A browser shortcut can swallow the release of an already held key.
        // Leave the shortcut itself available, but cancel its old movement.
        if (isShortcut(event) || event.isComposing || isEditable(event.target)) {
            this.stop();
            return;
        }
        if (!this.enabled) {
            this.stop();
            return;
        }
        const key = movementKey(event);
        if (!key) return;
        event.preventDefault();
        // After any reset, OS repeat events must not resurrect a held key.
        // The user must release it and make a fresh, non-repeat press.
        if (event.repeat) return;
        const source = movementCodes.has(event.code) ? event.code : `key:${key}`;
        this._pressedInputs.set(source, key);
        this._keys[key] = true;
    }

    _onKeyUp(event) {
        if (isShortcut(event)) {
            this.stop();
            return;
        }
        const key = movementKey(event);
        if (!key) return;
        if (movementCodes.has(event.code)) {
            this._pressedInputs.delete(event.code);
            this._pressedInputs.delete(`key:${key}`);
        } else {
            // A browser without event.code cannot distinguish two physical
            // keys for one action; conservatively release that action.
            for (const [source, action] of this._pressedInputs) {
                if (action === key) this._pressedInputs.delete(source);
            }
        }
        this._keys[key] = [...this._pressedInputs.values()].includes(key);
    }

    _onKeyPress(event) {
        if (isShortcut(event) || event.isComposing) return;
        if (!isEditable(event.target) && movementKey(event)) event.preventDefault();
    }

    update(deltaTime) {
        // Also catch focus changes for which an embedded browser omitted blur.
        if (!this.enabled || document.hidden || isEditable(document.activeElement) ||
            (typeof document.hasFocus === 'function' && !document.hasFocus())) {
            this.stop();
            return;
        }
        super.update(deltaTime);
    }

    dispose() {
        this.enabled = false;
        this.stop();
        for (const [name, listener] of [
            ['pointerdown', this._onMouseDownFunc], ['pointerup', this._onMouseUpFunc],
            ['pointercancel', this._onMouseUpFunc], ['pointerout', this._onMouseUpFunc],
            ['pointermove', this._onMouseMoveFunc], ['wheel', this._onMouseWheelFunc]
        ]) this._container.removeEventListener(name, listener);
        window.removeEventListener('keydown', this._onKeyDownFunc);
        window.removeEventListener('keyup', this._onKeyUpFunc, true);
        window.removeEventListener('keypress', this._onKeyPressFunc);
        window.removeEventListener('blur', this._onBlurFunc);
        window.removeEventListener('keydown', this._onKeyboardInterruption, true);
        document.removeEventListener('contextmenu', this._onInputInterruption, true);
        document.removeEventListener('compositionstart', this._onInputInterruption, true);
        document.removeEventListener('visibilitychange', this._onVisibilityChange);
        document.removeEventListener('focusin', this._onEditableFocus);
        window.removeEventListener('pagehide', this._onPageHide);
        window.removeEventListener('focus', this._onWindowFocus);
    }
}
