const MAX_QUERIES = 3;
const clock = () => globalThis.performance?.now?.() ?? Date.now();

// Results are consumed only after the GPU has marked a query available. Keeping
// this pool bounded also prevents a slow/hidden tab from accumulating queries.
export class GpuFrameTimer {
    constructor(gl) {
        this.gl = gl;
        this.ext = null;
        this.queries = new Set();
        this.free = [];
        this.pending = [];
        this.active = null;
        this.disposed = false;
        this.contextLost = false;
        this.gpuMs = null;
        this.completedAtMs = null;
        this.samples = 0;
        this.skipped = 0;
        this.disjointEvents = 0;
        this._connect();
    }

    _connect() {
        try {
            if (!this.gl || this.gl.isContextLost?.()) {
                this.contextLost = Boolean(this.gl);
                return;
            }
            if (['getExtension', 'createQuery', 'deleteQuery', 'getQuery',
                'getQueryParameter', 'beginQuery', 'endQuery', 'getParameter']
                .every(key => typeof this.gl[key] === 'function')) {
                this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
            }
        } catch (_) { this.ext = null; }
    }

    _ready() {
        if (this.disposed) return false;
        try {
            if (this.gl?.isContextLost?.()) {
                this._release(true);
                this.contextLost = true;
                return false;
            }
            if (this.contextLost) {
                this.contextLost = false;
                this.ext = null;
                this._connect();
            }
            return Boolean(this.ext);
        } catch (_) { return false; }
    }

    _release(lost = false) {
        if (!lost) {
            try {
                if (this.active && this.gl.getQuery(this.ext.TIME_ELAPSED_EXT, this.gl.CURRENT_QUERY) === this.active)
                    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
            } catch (_) { /* An unavailable context cannot retain usable queries. */ }
            for (const query of this.queries) {
                try { this.gl.deleteQuery(query); } catch (_) { /* Context may have been lost. */ }
            }
        }
        this.queries.clear();
        this.free.length = 0;
        this.pending.length = 0;
        this.active = null;
        this.gpuMs = null;
        this.completedAtMs = null;
    }

    _disjoint() {
        if (!this.gl.getParameter(this.ext.GPU_DISJOINT_EXT)) return false;
        this.disjointEvents++;
        this._release();
        return true;
    }

    begin() {
        if (!this._ready() || this.active) return false;
        try {
            if (this._disjoint()) return false;
            // TIME_ELAPSED queries cannot be nested, including queries belonging
            // to another renderer or extension user sharing this context.
            if (this.gl.getQuery(this.ext.TIME_ELAPSED_EXT, this.gl.CURRENT_QUERY)) {
                this.skipped++;
                return false;
            }
            let query = this.free.pop();
            if (!query && this.queries.size < MAX_QUERIES) {
                query = this.gl.createQuery();
                if (query) this.queries.add(query);
            }
            if (!query) {
                this.skipped++;
                return false;
            }
            this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, query);
            this.active = query;
            return true;
        } catch (_) {
            this._release();
            return false;
        }
    }

    end() {
        if (!this._ready() || !this.active) return false;
        try {
            if (this.gl.getQuery(this.ext.TIME_ELAPSED_EXT, this.gl.CURRENT_QUERY) !== this.active) {
                this.gl.deleteQuery(this.active);
                this.queries.delete(this.active);
                this.active = null;
                this.skipped++;
                return false;
            }
            this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
            this.pending.push(this.active);
            this.active = null;
            return true;
        } catch (_) {
            this._release();
            return false;
        }
    }

    poll(now = clock()) {
        if (!this._ready()) return null;
        try {
            if (this._disjoint()) return null;
            while (this.pending.length) {
                const query = this.pending[0];
                if (!this.gl.getQueryParameter(query, this.gl.QUERY_RESULT_AVAILABLE)) break;
                const nanoseconds = this.gl.getQueryParameter(query, this.gl.QUERY_RESULT);
                this.pending.shift();
                this.free.push(query);
                if (Number.isFinite(nanoseconds) && nanoseconds >= 0) {
                    this.gpuMs = nanoseconds / 1e6;
                    this.completedAtMs = Number.isFinite(now) ? now : clock();
                    this.samples++;
                }
            }
            return this.gpuMs;
        } catch (_) {
            this._release();
            return null;
        }
    }

    get snapshot() {
        return { supported: Boolean(this.ext) && !this.disposed && !this.contextLost,
            gpuMs: this.gpuMs, samples: this.samples, completedAtMs: this.completedAtMs,
            pending: this.pending.length, active: Boolean(this.active), poolSize: this.queries.size,
            skipped: this.skipped, disjointEvents: this.disjointEvents,
            contextLost: this.contextLost, disposed: this.disposed };
    }

    reset() {
        if (this.disposed) return;
        this._release(Boolean(this.gl?.isContextLost?.()));
        this.samples = 0;
        this.skipped = 0;
        this.disjointEvents = 0;
    }

    dispose() {
        if (this.disposed) return;
        this._release(Boolean(this.gl?.isContextLost?.()));
        this.disposed = true;
        this.ext = null;
    }
}
