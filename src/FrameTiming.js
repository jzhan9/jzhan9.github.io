/** Deadline pacing skips GPU work without busy waits or slowing game time. */
export class FramePacer {
    constructor(limit = 60) { this.setLimit(limit); }
    setLimit(limit) {
        this.limit = Math.max(1, Math.min(240, Number(limit) || 60));
        this.interval = 1000 / this.limit;
        this.next = null;
        this.previous = null;
    }
    take(now) {
        if (!Number.isFinite(now)) return null;
        if (this.next !== null && now + .15 < this.next) return null;
        const dt = this.previous === null ? this.interval / 1000 : Math.max(0, (now - this.previous) / 1000);
        if (this.next === null || now - this.next > 1000) this.next = now;
        this.next += (Math.floor(Math.max(0, now - this.next) / this.interval) + 1) * this.interval;
        this.previous = now;
        return Math.min(dt, .1);
    }
}

/** Actual completed render frames, distinct from the selected FPS ceiling. */
export class FramePerformance {
    constructor() { this.reset(); }
    reset() {
        this.since = null; this.frames = 0;
        this.previous = null; this.intervals = [];
        this.sums = { simulationMs: 0, sdkMs: 0, renderMs: 0, drawCalls: 0 };
        this.snapshot = { fps: 0, frameMs: 0, p95FrameMs: 0, maxFrameMs: 0,
            simulationMs: 0, sdkMs: 0, renderMs: 0, drawCalls: 0, samples: 0 };
    }
    record(now, timings = {}) {
        if (this.since === null) { this.since = now; this.previous=now; return this.snapshot; }
        this.intervals.push(Math.max(0,now-this.previous));this.previous=now;
        this.frames++;
        for (const key of Object.keys(this.sums)) this.sums[key] += Number(timings[key]) || 0;
        const elapsed = now - this.since;
        if (elapsed < 1000) return this.snapshot;
        const frames = this.frames;
        this.snapshot = { fps: +(frames * 1000 / elapsed).toFixed(1),
            frameMs: +(elapsed / Math.max(1, frames)).toFixed(2), samples: frames };
        this.intervals.sort((a,b)=>a-b);
        this.snapshot.p95FrameMs=+this.intervals[Math.max(0,Math.ceil(frames*.95)-1)].toFixed(2);
        this.snapshot.maxFrameMs=+this.intervals.at(-1).toFixed(2);
        for (const key of Object.keys(this.sums)) this.snapshot[key] = +(this.sums[key] / frames).toFixed(2);
        this.since = now; this.frames = 0; this.intervals.length=0;
        for (const key of Object.keys(this.sums)) this.sums[key] = 0;
        return this.snapshot;
    }
}
