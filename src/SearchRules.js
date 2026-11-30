export function insideTransition(position, zone) {
    const [x, y, z] = Array.isArray(position) ? position : [position.x, position.y, position.z];
    const [cx, cy, cz] = zone.center;
    if (Math.abs(y - cy) > (zone.height_tolerance ?? .9)) return false;
    if (zone.half_size) {
        return Math.abs(x - cx) <= zone.half_size[0] && Math.abs(z - cz) <= zone.half_size[2];
    }
    return Math.hypot(x - cx, z - cz) <= (zone.radius ?? .8);
}

export function chooseHidingPlace(floors, previous = null, random = Math.random) {
    const choices = floors.flatMap(floor => floor.hiding_spots.map(spot => ({
        floorId: floor.id, floorLabel: floor.label, ...spot
    })));
    const candidates = choices.filter(spot => !previous || spot.floorId !== previous.floorId || spot.id !== previous.id);
    const pool = candidates.length ? candidates : choices;
    if (!pool.length) throw new Error('No validated hiding places are configured.');
    return pool[Math.min(pool.length - 1, Math.floor(Math.max(0, random()) * pool.length))];
}

export function transitionToward(floors, from, to) {
    if (from === to) return null;
    const byId = new Map(floors.map(floor => [floor.id, floor]));
    const queue = [{ id: from, first: null }];
    const visited = new Set([from]);
    for (let index = 0; index < queue.length; index++) {
        const item = queue[index];
        for (const transition of byId.get(item.id)?.transitions || []) {
            const first = item.first || transition;
            if (transition.to === to) return first;
            if (!visited.has(transition.to)) {
                visited.add(transition.to);
                queue.push({ id: transition.to, first });
            }
        }
    }
    return null;
}

export class TransitionGate {
    constructor(cooldown = 2) { this.cooldown = cooldown; this.elapsed = 0; this.armed = false; }
    reset() { this.elapsed = 0; this.armed = false; }
    update(position, transitions, dt) {
        this.elapsed += dt;
        const inside = transitions.find(zone => insideTransition(position, zone));
        if (!inside) this.armed = true;
        if (!inside || !this.armed || this.elapsed < this.cooldown) return null;
        this.reset();
        return inside;
    }
}
