import { Vector3 } from 'three';
import { DEFAULT_KEYBINDS, normalizeControls } from './Controls.js';
import { SprintStamina } from './SprintStamina.js';

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const DEFAULT_ALIASES = {
    forward: 'ArrowUp', backward: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    run: 'ShiftRight', freeCursor: 'AltRight'
};
function vector(value) {
    return Array.isArray(value) ? new Vector3(...value) : new Vector3(value?.x ?? 0, value?.y ?? 0, value?.z ?? 0);
}
function editable(target) {
    return Boolean(target && (target.isContentEditable || ['input', 'textarea', 'select', 'button'].includes(target.tagName?.toLowerCase()) || target.closest?.('[role="textbox"], [role="button"], [role="slider"]')));
}
function shortcut(event) {
    return event.ctrlKey || event.metaKey || ['Control', 'Meta', 'AltGraph'].includes(event.key);
}
function physicalCode(event) {
    if (event.code && event.code !== 'Unidentified') return event.code;
    const key = event.key || '';
    if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
    if (/^[0-9]$/.test(key)) return `Digit${key}`;
    return ({ ' ': 'Space', Shift: 'ShiftLeft', Alt: 'AltLeft', Esc: 'Escape' })[key] || key;
}
function finitePoint(point) {
    return point && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

/** Y-up, feet-position controller using the SDK's world-space collision APIs. */
export class PlayerController {
    constructor({ camera, domElement, world = null, spawnPosition = [0, 0, 0],
        onInteract = () => {}, onPause = () => {} }) {
        this.camera = camera;
        this.domElement = domElement;
        this.world = world;
        this.onInteract = onInteract;
        this.onPause = onPause;
        this.spawnPosition = vector(spawnPosition);
        this.position = this.spawnPosition.clone();
        this.yaw = 0;
        this.cameraYaw = 0;
        this.cameraPitch = 0.24;
        this.cameraDistance = 3.8;
        this.enabled = false;
        this.radius = 0.21;
        this.height = 1.72;
        this.walkSpeed = 2.1;
        this.runSpeed = 3.8;
        this.stamina = new SprintStamina();
        this.stepHeight = 0.24;
        this.groundSnapDown = 0.58;
        this.skin = 0.015;
        this.gravity = 18;
        this.maxJumpHeight = 0.37;
        this.controls = normalizeControls();
        this._codeActions = new Map();
        this._buildBindings();
        this.status = { grounded: false, airborne: false, collisionReady: false, supportReady: false,
            blocked: false, moving: false, recovered: false, cameraObstructed: false,
            collisionError: null, freeCursor: true, mouseLocked: false, altHeld: false,
            freeCursorHeld: false, pointerLockError: null,
            stamina:100, staminaExhausted:false, sprinting:false };
        this._pressed = new Map();
        this._altSources = new Set();
        this._listeners = [];
        this._velocityY = 0;
        this._lastSafePosition = this.position.clone();
        this._supportKnown = false;
        this._cameraInitialized = false;
        this._manualFreeCursor = false;
        this._ignorePointerMoves = 1;
        this._lockGeneration = 0;
        this._expectedUnlock = false;
        this._coyoteTime = 0;
        this._listen(window, 'keydown', event => {
            if (['ContextMenu', 'F10'].includes(physicalCode(event))) this._nativeInterruption();
        }, { capture: true });
        this._listen(window, 'keydown', event => this._keyDown(event));
        // Observe releases before a focused menu can stop their bubbling.
        this._listen(window, 'keyup', event => this._keyUp(event), { capture: true });
        this._listen(window, 'blur', () => this._loseFocus());
        this._listen(window, 'focus', () => this._loseFocus());
        this._listen(window, 'pagehide', () => this._loseFocus());
        this._listen(document, 'visibilitychange', () => { if (document.hidden) this._loseFocus(); });
        this._listen(document, 'focusin', event => { if (editable(event.target)) this._loseFocus(); });
        // Native menus and IME can consume keyup without a blur/visibility event.
        // Observe the interruption itself, while leaving its default action intact.
        this._listen(document, 'contextmenu', () => this._nativeInterruption(), { capture: true });
        this._listen(document, 'compositionstart', () => this._nativeInterruption(), { capture: true });
        this._listen(document, 'pointerlockchange', () => this._pointerLockChanged());
        this._listen(document, 'pointerlockerror', () => {
            this.status.pointerLockError = 'Pointer lock unavailable; automatic hover look remains enabled.';
            this._refreshMouseStatus();
        });
        this._listen(domElement, 'pointerdown', event => {
            if (this.enabled && !this._altHeld && event.button === 0) this.captureMouse();
        });
        // Pointer events supply the unlocked fallback. Locked browsers provide
        // mousemove deltas even when the pointer reaches the edge of the screen.
        this._listen(domElement, 'pointermove', event => {
            if (document.pointerLockElement !== domElement) this._pointerMove(event);
        });
        this._listen(document, 'mousemove', event => {
            if (document.pointerLockElement === domElement) this._pointerMove(event);
        });
        this._listen(domElement, 'pointerleave', () => { if (!this.status.mouseLocked) this._ignorePointerMoves = 1; });
        this._updateCamera(1, true);
    }

    get _altHeld() { return this._altSources.size > 0; }
    get verticalVelocity() { return this._velocityY; }
    /** Direction intent stays available when collision blocks actual travel. */
    get hasDirectionalInput() {
        if (!this.enabled || this.status.freeCursor || this._altHeld || this._manualFreeCursor ||
            document.hidden || editable(document.activeElement) ||
            (typeof document.hasFocus === 'function' && !document.hasFocus())) return false;
        const held = new Set(this._pressed.values());
        return held.has('forward') !== held.has('backward') || held.has('right') !== held.has('left');
    }
    _listen(target, name, listener, options) {
        target.addEventListener(name, listener, options);
        this._listeners.push([target, name, listener, options]);
    }
    _action(event) {
        return this._codeActions.get(physicalCode(event));
    }
    _buildBindings() {
        this._codeActions.clear();
        for (const [action, code] of Object.entries(this.controls.keybinds)) this._codeActions.set(code, action);
        for (const [action, code] of Object.entries(DEFAULT_ALIASES)) {
            if (this.controls.keybinds[action] === DEFAULT_KEYBINDS[action] && !this._codeActions.has(code)) {
                this._codeActions.set(code, action);
            }
        }
    }
    setControls(value = {}) {
        const next = normalizeControls({ ...this.controls, ...value,
            keybinds: { ...this.controls.keybinds, ...value?.keybinds } });
        const rebound = Object.keys(DEFAULT_KEYBINDS).some(action => next.keybinds[action] !== this.controls.keybinds[action]);
        this.controls = next;
        this._buildBindings();
        if (rebound) {
            this.stop();
            const wasCursorHeld = this._altHeld;
            this._altSources.clear();
            if (wasCursorHeld) this._manualFreeCursor = !this.enabled;
            this._ignorePointerMoves = 1;
        }
        this._refreshMouseStatus();
        return this.controls;
    }
    _refreshMouseStatus() {
        this.status.mouseLocked = document.pointerLockElement === this.domElement;
        this.status.altHeld = this._altHeld;
        this.status.freeCursorHeld = this._altHeld;
        this.status.freeCursor = !this.enabled || this._altHeld || this._manualFreeCursor;
    }
    _pointerLockChanged() {
        const wasLocked = this.status.mouseLocked;
        const expectedUnlock = this._expectedUnlock;
        this._refreshMouseStatus();
        this._ignorePointerMoves = 1;
        if (!this.status.mouseLocked) this._expectedUnlock = false;
        if (this.status.mouseLocked && (this._manualFreeCursor || this._altHeld)) this.releaseMouse();
        else if (wasLocked && !this.status.mouseLocked && !this._altHeld && !expectedUnlock) {
            this.stop();
            this._manualFreeCursor = true;
            this._refreshMouseStatus();
            this.onPause();
        }
    }

    /** Call inside Start/Continue click. Unsupported/denied locks use hover look. */
    captureMouse() {
        if (!this.enabled || this._altHeld) return Promise.resolve(false);
        this._manualFreeCursor = false;
        this._ignorePointerMoves = 1;
        this.domElement.focus?.({ preventScroll: true });
        this._refreshMouseStatus();
        if (this.status.mouseLocked || !this.domElement.requestPointerLock) return Promise.resolve(this.status.mouseLocked);
        const generation = ++this._lockGeneration;
        try {
            const result = this.domElement.requestPointerLock();
            return Promise.resolve(result).then(() => {
                if (generation !== this._lockGeneration) return false;
                if (this._altHeld || this._manualFreeCursor) {
                    if (document.pointerLockElement === this.domElement) document.exitPointerLock?.();
                    return false;
                }
                this.status.pointerLockError = null;
                this._refreshMouseStatus();
                return this.status.mouseLocked;
            }).catch(error => {
                this.status.pointerLockError = error?.message || 'Pointer lock unavailable';
                this._refreshMouseStatus();
                return false;
            });
        } catch (error) {
            this.status.pointerLockError = error?.message || 'Pointer lock unavailable';
            this._refreshMouseStatus();
            return Promise.resolve(false);
        }
    }
    releaseMouse() {
        ++this._lockGeneration;
        this._manualFreeCursor = true;
        this._ignorePointerMoves = 1;
        if (document.pointerLockElement === this.domElement) {
            this._expectedUnlock = true;
            document.exitPointerLock?.();
        }
        this._refreshMouseStatus();
    }
    _loseFocus() {
        this.stop();
        this._altSources.clear();
        this.releaseMouse();
    }
    _nativeInterruption() {
        const wasEnabled = this.enabled;
        this.stop();
        this._altSources.clear();
        this.releaseMouse();
        if (wasEnabled) this.onPause();
    }
    _keyDown(event) {
        if (editable(event.target) || event.isComposing || shortcut(event)) {
            this.stop();
            if (editable(event.target) || shortcut(event)) this.releaseMouse();
            return;
        }
        const code = physicalCode(event);
        const action = this._action(event);
        if (code === 'Escape') {
            event.preventDefault();
            this.stop(); this.releaseMouse();
            if (!event.repeat) this.onPause();
            return;
        }
        if (action === 'freeCursor') {
            event.preventDefault();
            if (this._altSources.has(code)) return;
            this._altSources.add(code);
            this.stop();
            this.releaseMouse();
            return;
        }
        if (action === 'pause' && this.enabled) {
            event.preventDefault();
            this.stop(); this.releaseMouse();
            if (!event.repeat) this.onPause();
            return;
        }
        const isBoundAlt = (code === 'AltLeft' || code === 'AltRight') && action;
        const boundAltHeld = this._pressed.has('AltLeft') || this._pressed.has('AltRight');
        if ((event.altKey && !isBoundAlt && !boundAltHeld) || !this.enabled) {
            this.stop();
            return;
        }
        if (this._altHeld) return;
        if (!action) return;
        event.preventDefault();
        if (event.repeat) return;
        if (this._manualFreeCursor) this.captureMouse();
        if (action === 'jump') { this.jump(); return; }
        if (action === 'interact') { this.onInteract(); return; }
        this._pressed.set(code, action);
    }
    _keyUp(event) {
        const code = physicalCode(event);
        const action = this._action(event);
        if (action === 'freeCursor' || this._altSources.has(code)) {
            event.preventDefault();
            this._altSources.delete(code);
            this.stop();
            if (!this._altHeld) {
                this._manualFreeCursor = false;
                if (this.enabled && !document.hidden) this.captureMouse();
            }
            this._refreshMouseStatus();
            return;
        }
        if (shortcut(event)) { this.stop(); return; }
        if (!action) return;
        this._pressed.delete(code);
    }
    _pointerMove(event) {
        this._refreshMouseStatus();
        if (!this.enabled || this.status.freeCursor || document.hidden || editable(event.target)) return;
        if (this._ignorePointerMoves > 0) { this._ignorePointerMoves--; return; }
        const dx = Number(event.movementX) || 0;
        const dy = Number(event.movementY) || 0;
        // Cursor release/recentering can generate a synthetic jump in position.
        if (Math.abs(dx) > 200 || Math.abs(dy) > 200) return;
        this.cameraYaw -= dx * 0.004 * this.controls.mouseSensitivity;
        this.cameraPitch = Math.max(-0.08, Math.min(1.05, this.cameraPitch + dy * 0.003 * this.controls.mouseSensitivity));
    }
    stop() { this._pressed.clear(); this.status.moving = false; this.status.sprinting = false; }
    resetStamina() {
        this.stamina.reset();
        Object.assign(this.status,{stamina:100,staminaExhausted:false,sprinting:false});
    }
    setWorld(world) {
        this.world = world; this._supportKnown = false; this._velocityY = 0;
        this.status.supportReady = false; this.status.grounded = false; this.status.airborne = false;
    }
    setYaw(yaw) { this.yaw = yaw; this.cameraYaw = yaw; this._updateCamera(1, true); }
    reset(spawnPosition = this.spawnPosition) {
        this.stop();
        this.spawnPosition.copy(vector(spawnPosition));
        this.position.copy(this.spawnPosition);
        this._lastSafePosition.copy(this.position);
        this._velocityY = 0; this._coyoteTime = 0; this._supportKnown = false;
        Object.assign(this.status, { grounded: false, airborne: false, supportReady: false, blocked: false, recovered: false });
        this._updateCamera(1, true);
    }
    teleport(position, yaw = this.yaw) { this.reset(position); this.setYaw(yaw); }
    _collisionReady() {
        try { return Boolean(this.world?.hasCollision?.() && this.world.intersectsCapsule && this.world.intersectsRayFromOriginExt); }
        catch (error) { this.status.collisionError = error.message; return false; }
    }
    _ray(origin, direction, maxDistance) {
        try {
            const result = this.world?.intersectsRayFromOriginExt?.({ origin, direction, maxDistance });
            return finitePoint(result?.point) ? result : null;
        } catch (error) { this.status.collisionError = error.message; return null; }
    }
    _floorAt(position, maxDrop = this.groundSnapDown, maxRise = this.stepHeight, edgeSupport = true) {
        const probes = [position];
        if (edgeSupport) {
            const r = this.radius + 0.015;
            for (const [x, z] of [[r, 0], [-r, 0], [0, r], [0, -r]]) probes.push(position.clone().add(new Vector3(x, 0, z)));
        }
        let highest = null;
        for (const probe of probes) {
            const origin = probe.clone().addScaledVector(UP, maxRise + 0.08);
            const hit = this._ray(origin, DOWN, maxDrop + maxRise + 0.08);
            if (!hit || hit.point.y > position.y + maxRise + this.skin || hit.point.y < position.y - maxDrop) continue;
            if (hit.normal && Math.abs(hit.normal.y) < 0.55) continue;
            if (highest === null || hit.point.y > highest) highest = hit.point.y;
        }
        return highest;
    }
    _resolveCapsule(candidate) {
        let collided = false;
        let verticalDelta = 0;
        for (let attempt = 0; attempt < 7; attempt++) {
            const start = candidate.clone().addScaledVector(UP, this.radius);
            const end = candidate.clone().addScaledVector(UP, this.height - this.radius);
            let result;
            try { result = this.world.intersectsCapsule({ start, end, radius: this.radius, noDelta: false }); }
            catch (error) { this.status.collisionError = error.message; return { valid: false, collided, verticalDelta }; }
            if (!result?.hit) return { valid: true, collided, verticalDelta };
            if (!finitePoint(result.delta)) return { valid: false, collided, verticalDelta };
            const delta = vector(result.delta);
            if (delta.lengthSq() < 1e-12) return { valid: true, collided, verticalDelta };
            if (delta.length() > 0.65) return { valid: false, collided, verticalDelta };
            collided = true;
            verticalDelta += delta.y;
            candidate.add(delta);
        }
        return { valid: false, collided, verticalDelta };
    }
    _tryHorizontal(delta, airborne) {
        const before = this.position.clone();
        const candidate = before.clone().add(delta);
        if (!airborne) {
            const floor = this._floorAt(candidate);
            if (floor === null) return false;
            candidate.y = floor + this.skin;
        } else {
            // Permit a small hop across a stair lip, but never into unknown floor.
            if (this._floorAt(candidate, 1.2, 0.01, false) === null) return false;
        }
        const resolution = this._resolveCapsule(candidate);
        if (!resolution.valid) return false;
        if (!airborne && candidate.y - before.y > this.stepHeight + this.skin + 0.025) return false;
        // Airborne lateral collision must not turn a wall into extra jump height.
        if (airborne && candidate.y - before.y > 0.025) return false;
        if (!airborne) {
            const floor = this._floorAt(candidate);
            if (floor === null) return false;
            candidate.y = Math.max(candidate.y, floor + this.skin);
        }
        const progress = Math.hypot(candidate.x - before.x, candidate.z - before.z);
        this.position.copy(candidate);
        return progress > Math.hypot(delta.x, delta.z) * 0.08;
    }
    _moveHorizontal(delta) {
        const airborne = !this.status.grounded || this._velocityY > 0;
        if (this._tryHorizontal(delta, airborne)) return;
        this.status.blocked = true;
        // Preserve useful sideways motion when a diagonal hits a desk/corner.
        if (delta.x && delta.z) {
            this._tryHorizontal(new Vector3(delta.x, 0, 0), airborne);
            this._tryHorizontal(new Vector3(0, 0, delta.z), airborne);
        }
    }
    jump() {
        if (!this.enabled || this._altHeld || this._manualFreeCursor || !this._collisionReady() ||
            (!this.status.grounded && this._coyoteTime <= 0)) return false;
        const head = this.position.clone().addScaledVector(UP, this.height + this.skin);
        const ceiling = this._ray(head, UP, this.maxJumpHeight + 0.06);
        let height = this.maxJumpHeight;
        if (ceiling) height = Math.min(height, ceiling.point.y - head.y - this.skin);
        if (height < 0.06) return false;
        this._velocityY = Math.sqrt(2 * this.gravity * height);
        this._coyoteTime = 0;
        this.status.grounded = false;
        this.status.airborne = true;
        return true;
    }
    _verticalStep(dt) {
        if (this.status.grounded && this._velocityY <= 0) {
            const floor = this._floorAt(this.position);
            if (floor !== null) {
                this.position.y = floor + this.skin;
                this._lastSafePosition.copy(this.position);
            }
            // Data can momentarily stream out; keep the last supported height.
            this._velocityY = 0;
            this._coyoteTime = 0.12;
            this.status.airborne = false;
            return;
        }
        this._velocityY = Math.max(-15, this._velocityY - this.gravity * dt);
        const candidate = this.position.clone();
        const previousY = candidate.y;
        candidate.y += this._velocityY * dt;
        const resolution = this._resolveCapsule(candidate);
        if (!resolution.valid) {
            this._velocityY = 0;
            return;
        }
        if (resolution.verticalDelta < -1e-5 && this._velocityY > 0) this._velocityY = 0;
        if (resolution.verticalDelta > 1e-5 && this._velocityY < 0) {
            this.status.grounded = true;
            this._velocityY = 0;
        }
        this.position.copy(candidate);
        if (this._velocityY <= 0) {
            const floor = this._floorAt(candidate, 0.16, Math.max(0.02, previousY - candidate.y + 0.025), false);
            if (floor !== null && candidate.y <= floor + this.skin + 0.025 && previousY >= floor - this.skin) {
                this.position.y = floor + this.skin;
                this._velocityY = 0;
                this.status.grounded = true;
                this._lastSafePosition.copy(this.position);
                this._coyoteTime = 0.12;
            }
        }
        this.status.airborne = !this.status.grounded;
    }
    update(inputDeltaTime) {
        const dt = Math.min(Math.max(inputDeltaTime || 0, 0), 0.05);
        const oldPosition = this.position.clone();
        this.status.blocked = false;
        this.status.recovered = false;
        this.status.sprinting = false;
        this.status.collisionReady = this._collisionReady();
        this._refreshMouseStatus();
        if (!this.enabled || document.hidden || editable(document.activeElement) ||
            (typeof document.hasFocus === 'function' && !document.hasFocus())) {
            this.stop();
            // Root deliberately keeps an existing lock during floor streaming;
            // Pause/win and actual focus loss explicitly release it instead.
            this._updateCamera(dt);
            return;
        }
        if (!this.status.collisionReady) { this.status.supportReady = false; this._updateCamera(dt); return; }
        if (!this._supportKnown) {
            const floor = this._floorAt(this.position, 4, 0.5);
            if (floor === null) { this.status.supportReady = false; this._updateCamera(dt); return; }
            this.position.y = floor + this.skin;
            this._supportKnown = true;
            this.status.grounded = true;
            this._lastSafePosition.copy(this.position);
        }
        this.status.supportReady = true;
        this._coyoteTime = Math.max(0, this._coyoteTime - dt);
        const held = this.status.freeCursor ? new Set() : new Set(this._pressed.values());
        const forward = Number(held.has('forward')) - Number(held.has('backward'));
        const right = Number(held.has('right')) - Number(held.has('left'));
        const movement = new Vector3(-Math.sin(this.cameraYaw) * forward + Math.cos(this.cameraYaw) * right,
            0, -Math.cos(this.cameraYaw) * forward - Math.sin(this.cameraYaw) * right);
        const sprintFraction=held.has('run')?this.stamina.fraction(dt):0;
        if (movement.lengthSq() > 0) {
            movement.normalize();
            this.yaw = Math.atan2(-movement.x, -movement.z);
            const distance = (this.walkSpeed+(this.runSpeed-this.walkSpeed)*sprintFraction)*dt;
            const steps = Math.max(1, Math.ceil(distance / (this.radius * 0.35)));
            movement.multiplyScalar(distance / steps);
            for (let i = 0; i < steps; i++) this._moveHorizontal(movement);
        }
        this._verticalStep(dt);
        if (!finitePoint(this.position) || this.position.y < this.spawnPosition.y - 5 || this.position.distanceTo(this.spawnPosition) > 100) {
            this.position.copy(this._lastSafePosition); this._velocityY = 0;
            this.status.grounded = false; this._supportKnown = false; this.stop(); this.status.recovered = true;
        }
        this.status.moving = Math.hypot(this.position.x - oldPosition.x, this.position.z - oldPosition.z) > 1e-5;
        this.status.sprinting = this.status.moving && !this.status.recovered && sprintFraction>0;
        if(!this.status.freeCursor) {
            this.stamina.update(dt,{sprinting:this.status.sprinting});
            this.status.stamina=this.stamina.value;
            this.status.staminaExhausted=this.stamina.exhausted;
        }
        this.status.airborne = !this.status.grounded;
        this._updateCamera(dt);
    }
    _updateCamera(deltaTime, snap = false) {
        const target = this.position.clone().addScaledVector(UP, 1.15);
        const offset = new Vector3(Math.sin(this.cameraYaw) * Math.cos(this.cameraPitch),
            Math.sin(this.cameraPitch), Math.cos(this.cameraYaw) * Math.cos(this.cameraPitch)).multiplyScalar(this.cameraDistance);
        const desired = target.clone().add(offset);
        this.status.cameraObstructed = false;
        if (this.status.collisionReady) {
            const hit = this._ray(target, offset.clone().normalize(), this.cameraDistance + 0.15);
            if (hit) {
                const distance = target.distanceTo(vector(hit.point));
                if (distance < this.cameraDistance) {
                    desired.copy(target).addScaledVector(offset.clone().normalize(), Math.max(0.25, distance - 0.2));
                    this.status.cameraObstructed = true;
                }
            }
        }
        if (snap || !this._cameraInitialized || this.status.cameraObstructed) this.camera.position.copy(desired);
        else this.camera.position.lerp(desired, 1 - Math.exp(-12 * deltaTime));
        this.camera.lookAt(target);
        this._cameraInitialized = true;
    }
    dispose() {
        this.stop(); this.releaseMouse(); this.enabled = false;
        for (const [target, name, listener, options] of this._listeners) target.removeEventListener(name, listener, options);
        this._listeners.length = 0;
    }
}
