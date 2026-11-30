import { Vector3 } from 'three';
import { PlayerController } from './PlayerController.js';

const STEP = 0.035;
const WAYPOINT_TOLERANCE = 0.025;
const ENDPOINT_TOLERANCE = 0.15;

function point(value) { return new Vector3(...value); }
function horizontal(a, b) { return Math.hypot(a.x - b.x, a.z - b.z); }
function roundPoint(value) { return value.toArray().map(component => +component.toFixed(4)); }
function validPoint(value) { return Array.isArray(value) && value.length >= 3 && value.slice(0, 3).every(Number.isFinite); }

function nextFrame() {
    return new Promise(resolve => {
        let finished = false;
        const finish = () => { if (!finished) { finished = true; resolve(); } };
        requestAnimationFrame(finish);
        // Hidden developer tabs can throttle RAF; retain a bounded opportunity
        // to notice a cancellation or a changed floor instead of hanging.
        setTimeout(finish, 80);
    });
}

function nearestNavigationPoint(points, target, preferredId) {
    if (points[preferredId]?.route?.length) return [preferredId, points[preferredId]];
    const candidates = Object.entries(points).filter(([, value]) => validPoint(value.position) && value.route?.length);
    candidates.sort(([, a], [, b]) => horizontal(point(a.position), point(target)) - horizontal(point(b.position), point(target)));
    if (!candidates.length || horizontal(point(candidates[0][1].position), point(target)) > 0.65) return null;
    return candidates[0];
}

function configuredRoutes(floor, navigation) {
    const targets = [
        ...(floor.transitions || []).map(link => ({ id: link.id, label: link.label, kind: 'transition', target: link.center })),
        ...(floor.hiding_spots || []).map(hide => ({ id: hide.id, label: hide.label, kind: 'hiding_place', target: hide.position }))
    ];
    return targets.map(target => {
        const matched = nearestNavigationPoint(navigation.points || {}, target.target, target.id);
        if (!matched) return { ...target, error: 'No matching navigation route is recorded.' };
        const [navigationPoint, evidence] = matched;
        const raw = [floor.spawn, ...evidence.route, target.target];
        if (!raw.every(validPoint)) return { ...target, navigationPoint, error: 'The navigation route contains invalid coordinates.' };
        const route = [];
        for (const value of raw) {
            const next = point(value);
            if (!route.length || next.distanceTo(route.at(-1)) > 0.005) route.push(next);
        }
        return { ...target, navigationPoint, sampledReachable: evidence.reachable, route };
    });
}

/**
 * Debug-only walking regression against the CURRENT floor's real SDK queries.
 * The caller pauses its controller/update and keeps the normal render/SDK loop
 * running. No input is synthesized and no transition is triggered. The main
 * controller position, yaw, keys, and world are never changed.
 *
 * Collision tiles follow the SDK's original camera, so its pose temporarily
 * follows a detached probe camera and is restored in finally. Results are
 * strict route-endpoint checks, not claims about untested floors or links.
 */
export async function runFloorRouteChecks({ controller, manager, floors, onProgress = () => {}, signal } = {}) {
    const active = manager?.active;
    const world = active?.collisionWorld||active?.object;
    const floorId = active?.config?.id;
    const list = Array.isArray(floors) ? floors : floors?.floors;
    const floor = list?.find(item => item.id === floorId);
    if (!controller?.camera || !world || !floor) throw new Error('Load a floor before checking its routes.');
    const response = await fetch('/manifests/floor_links.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Could not read recorded navigation routes (${response.status}).`);
    const manifest = await response.json();
    const navigation = manifest.navigation?.[floorId];
    if (!navigation) throw new Error(`No route evidence is recorded for ${floorId}.`);
    const routes = [...configuredRoutes(floor, navigation),...(active.repairRoutes||[]).map(route=>({
        id:route.id,label:route.label,kind:route.kind,target:route.points.at(-1),route:route.points.map(point)
    }))];
    const sharedCamera = manager.camera || controller.camera;
    const cameraPose = { position: sharedCamera.position.clone(), quaternion: sharedCamera.quaternion.clone(), up: sharedCamera.up.clone() };
    const dummyCanvas = new EventTarget();
    dummyCanvas.focus = () => {};
    const probe = new PlayerController({ camera: sharedCamera.clone(), domElement: dummyCanvas,
        world, spawnPosition: floor.spawn });
    // Constructor helpers are convenient, but this probe must not subscribe to
    // real keyboard/focus events or acquire the user's pointer lock.
    probe.dispose();
    probe.enabled = true;
    for (const key of ['radius', 'height', 'walkSpeed', 'runSpeed', 'stepHeight', 'groundSnapDown', 'skin', 'gravity', 'maxJumpHeight']) {
        if (Number.isFinite(controller[key])) probe[key] = controller[key];
    }
    const report = { floorId, status: 'running', passed: 0, failed: 0, allPassed: false,
        aborted: false, stepSize: STEP, routeCount: routes.length, results: [] };
    let frameSteps = 0;
    let routeIndex = 0;

    function stillCurrent() {
        if (signal?.aborted) return 'Route check cancelled.';
        if (manager.active !== active) return 'The active floor changed during the route check.';
        return null;
    }
    function emit(route, message, fraction = 0) {
        onProgress({ floorId, routeId: route.id, routeIndex, totalRoutes: routes.length,
            progress: routes.length ? (routeIndex + fraction) / routes.length : 1,
            message, position: roundPoint(probe.position) });
    }
    async function yieldSDK(route, message, fraction = 0, focusPosition = null) {
        if (focusPosition) {
            probe.camera.position.copy(focusPosition).add(new Vector3(0, 1.8, 2.5));
            probe.camera.lookAt(focusPosition.clone().add(new Vector3(0, 1.05, 0)));
        } else probe._updateCamera(1 / 60, true);
        sharedCamera.position.copy(probe.camera.position);
        sharedCamera.quaternion.copy(probe.camera.quaternion);
        sharedCamera.up.copy(probe.camera.up);
        sharedCamera.updateMatrixWorld(true);
        emit(route, message, fraction);
        await nextFrame();
        const abortReason = stillCurrent();
        if (abortReason) throw new Error(abortReason);
    }
    async function warmSupport(route, position, maxFrames, fraction = 0) {
        for (let frame = 0; frame < maxFrames; frame++) {
            probe.status.collisionReady = probe._collisionReady();
            const height = probe._floorAt(position, 0.9, 0.5);
            if (probe.status.collisionReady && height !== null) return height;
            await yieldSDK(route, `Loading collision data for ${route.label}…`, fraction, position);
        }
        return null;
    }

    try {
        for (routeIndex = 0; routeIndex < routes.length; routeIndex++) {
            const route = routes[routeIndex];
            const result = { id: route.id, label: route.label, kind: route.kind,
                navigationPoint: route.navigationPoint || null, passed: false, reason: null,
                steps: 0, pathLength: 0, endpointError: null, maxWaypointError: 0, bottleneck: null };
            report.results.push(result);
            if (route.error) { result.reason = route.error; report.failed++; continue; }
            const abortReason = stillCurrent();
            if (abortReason) throw new Error(abortReason);
            probe.teleport(route.route[0].toArray(), floor.spawn_yaw || 0);
            probe.status.collisionError = null;
            await yieldSDK(route, `Checking ${route.label}…`);
            const startFloor = await warmSupport(route, probe.position, 100);
            if (startFloor === null) {
                result.reason = 'Initial ground support did not load within 100 yielded frames.';
                result.bottleneck = { position: roundPoint(probe.position), collisionError: probe.status.collisionError };
                report.failed++;
                continue;
            }
            probe.position.y = startFloor + probe.skin;
            probe._supportKnown = true;
            probe.status.grounded = true;
            probe.status.airborne = false;
            probe.status.supportReady = true;
            probe._velocityY = 0;
            probe._lastSafePosition.copy(probe.position);

            for (let waypointIndex = 1; waypointIndex < route.route.length; waypointIndex++) {
                const destination = route.route[waypointIndex];
                const directDistance = horizontal(probe.position, destination);
                const maxSteps = Math.ceil(directDistance / STEP) * 4 + 24;
                let localSteps = 0, stalled = 0, retried = false;
                while (horizontal(probe.position, destination) > WAYPOINT_TOLERANCE) {
                    const oldPosition = probe.position.clone();
                    const distance = horizontal(oldPosition, destination);
                    const direction = new Vector3(destination.x - oldPosition.x, 0, destination.z - oldPosition.z).normalize();
                    const amount = Math.min(STEP, distance);
                    probe.yaw = probe.cameraYaw = Math.atan2(-direction.x, -direction.z);
                    probe.status.blocked = false;
                    probe._moveHorizontal(direction.multiplyScalar(amount));
                    probe._verticalStep(amount / Math.max(0.1, probe.walkSpeed));
                    result.steps++;
                    localSteps++;
                    result.pathLength += horizontal(oldPosition, probe.position);
                    const progress = distance - horizontal(probe.position, destination);
                    stalled = progress <= 0.0004 ? stalled + 1 : 0;
                    const fraction = (waypointIndex - 1 + 1 - Math.min(1, horizontal(probe.position, destination) / Math.max(directDistance, STEP))) /
                        Math.max(1, route.route.length - 1);
                    if (++frameSteps >= 4) {
                        frameSteps = 0;
                        await yieldSDK(route, `Walking route to ${route.label}…`, fraction);
                    }
                    if (stalled >= 8 && !retried) {
                        retried = true;
                        stalled = 0;
                        const ahead = probe.position.clone().add(new Vector3(destination.x - probe.position.x, 0, destination.z - probe.position.z).normalize().multiplyScalar(0.25));
                        await warmSupport(route, ahead, 60, fraction);
                    } else if (stalled >= 8 || localSteps >= maxSteps || probe.status.collisionError) {
                        result.reason = probe.status.collisionError ? 'SDK collision query failed.' : 'Walking stalled at a route waypoint.';
                        result.bottleneck = { waypointIndex, position: roundPoint(probe.position),
                            target: roundPoint(destination), waypointError: +horizontal(probe.position, destination).toFixed(4),
                            collisionError: probe.status.collisionError, blocked: probe.status.blocked };
                        break;
                    }
                }
                const error = horizontal(probe.position, destination);
                result.maxWaypointError = Math.max(result.maxWaypointError, error);
                if (result.reason) break;
            }
            const endpoint = point(route.target);
            result.endpointError = +horizontal(probe.position, endpoint).toFixed(4);
            result.heightError = +Math.abs(probe.position.y - endpoint.y - probe.skin).toFixed(4);
            result.pathLength = +result.pathLength.toFixed(3);
            result.maxWaypointError = +result.maxWaypointError.toFixed(4);
            result.passed = !result.reason && result.endpointError <= ENDPOINT_TOLERANCE && result.heightError <= 0.35;
            if (result.passed) { result.reason = 'Reached the configured endpoint using SDK walking collision queries.'; report.passed++; }
            else {
                result.reason ||= 'The configured endpoint was not reached within the position/height tolerance.';
                report.failed++;
            }
            emit(route, `${result.passed ? 'Passed' : 'Blocked'}: ${route.label}`, 1);
            await nextFrame();
        }
        report.allPassed = report.failed === 0 && report.results.length === routes.length && routes.length > 0;
        report.status = report.allPassed ? 'passed' : 'failed';
    } catch (error) {
        report.aborted = true;
        report.status = 'aborted';
        report.abortReason = error.message;
        const unfinished = report.results.at(-1);
        if (unfinished && !unfinished.reason) { unfinished.reason = error.message; report.failed++; }
    } finally {
        probe.dispose();
        if (manager.active === active) {
            sharedCamera.position.copy(cameraPose.position);
            sharedCamera.quaternion.copy(cameraPose.quaternion);
            sharedCamera.up.copy(cameraPose.up);
            sharedCamera.updateMatrixWorld(true);
        }
    }
    return report;
}
