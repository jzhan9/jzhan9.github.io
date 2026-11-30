// Runtime controls are public LccObject APIs in the bundled SDK's .d.ts.
// Budgets affect Gaussian detail only; collision and the occlusion mesh remain
// independent. A data set's mandatory coarse nodes can exceed its budget.
export const DEFAULT_GRAPHICS_LEVEL = 1;

// Balanced keeps nearby fine surface nodes without the previous four-million
// splat workload on a full desktop canvas. High/Ultra remain optional ceilings.
export const GRAPHICS_PRESETS = Object.freeze([
    { id: 'performance', label: 'Performance', pixelRatioCap: 0.75,
        maxSplats: 1000000, maxNodeSplats: 250000 },
    { id: 'balanced', label: 'Balanced', pixelRatioCap: 1,
        maxSplats: 2400000, maxNodeSplats: 600000 },
    { id: 'high', label: 'High', pixelRatioCap: 1.35,
        maxSplats: 6000000, maxNodeSplats: 1500000 },
    { id: 'ultra', label: 'Ultra', pixelRatioCap: 1.75,
        maxSplats: 8000000, maxNodeSplats: 2000000 }
].map((preset, level) => Object.freeze({ level, ...preset })));

const rendererStates = new WeakMap();
const worldStates = new WeakMap();

export function normalizeGraphicsLevel(level = DEFAULT_GRAPHICS_LEVEL) {
    if (typeof level === 'string') {
        const id = GRAPHICS_PRESETS.findIndex(preset => preset.id === level.toLowerCase());
        if (id >= 0) return id;
    }
    if (level === null || level === '' || !Number.isFinite(Number(level))) return DEFAULT_GRAPHICS_LEVEL;
    return Math.min(GRAPHICS_PRESETS.length - 1, Math.max(0, Math.round(Number(level))));
}

/** Runtime adaptation stays beneath the user's selected quality ceiling. */
export function normalizeAdaptiveQuality(value = {}) {
    const source=value && typeof value==='object'?value:{};
    const scale=(number,min)=>typeof number==='number'&&Number.isFinite(number)
        ?Math.max(min,Math.min(1,number)):1;
    return {renderScale:scale(source.renderScale,.6),detailScale:scale(source.detailScale,.5)};
}

/** Pass this when loading a new world, then applyGraphicsQuality once loaded. */
export function optionsForGraphics(level = DEFAULT_GRAPHICS_LEVEL, adaptive = {}) {
    const preset = GRAPHICS_PRESETS[normalizeGraphicsLevel(level)];
    const {detailScale}=normalizeAdaptiveQuality(adaptive);
    return { maxSplats: Math.floor(preset.maxSplats*detailScale),
        maxNodeSplats: Math.floor(preset.maxNodeSplats*detailScale) };
}

function positive(value, fallback) {
    return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Apply a slider/resize change without unloading the scene or moving actors.
 * Call again with the active world after every floor load. Repeated identical
 * calls avoid SDK config rebuilds and canvas reallocations. Pixel ratio is a
 * device-resolution cap, so lower-density displays are never upscaled.
 *
 * The returned budget is requested detail, not a measured FPS or draw count.
 */
export function applyGraphicsQuality({ renderer, world = null, level = DEFAULT_GRAPHICS_LEVEL,
    width = globalThis.innerWidth || 1, height = globalThis.innerHeight || 1,
    pixelRatio = globalThis.devicePixelRatio || 1, adaptive = {} } = {}) {
    if (!renderer?.setPixelRatio || !renderer?.setSize) throw new Error('A resizable Three.js renderer is required.');
    const preset = GRAPHICS_PRESETS[normalizeGraphicsLevel(level)];
    const scales=normalizeAdaptiveQuality(adaptive);
    const budget=optionsForGraphics(preset.level,scales);
    const size = { width: Math.max(1, Math.round(positive(width, 1))),
        height: Math.max(1, Math.round(positive(height, 1))) };
    const effectivePixelRatio = Math.min(positive(pixelRatio, 1), preset.pixelRatioCap)*scales.renderScale;
    const previousRenderer = rendererStates.get(renderer);
    const currentPixelRatio = renderer.getPixelRatio?.() ?? previousRenderer?.pixelRatio;
    const pixelRatioChanged = currentPixelRatio !== effectivePixelRatio;
    if (pixelRatioChanged) renderer.setPixelRatio(effectivePixelRatio);
    const sizeChanged = !previousRenderer || previousRenderer.width !== size.width || previousRenderer.height !== size.height;
    if (sizeChanged) renderer.setSize(size.width, size.height, false);
    rendererStates.set(renderer, { ...size, pixelRatio: effectivePixelRatio });

    const unsupportedWorldMethods = [];
    let worldBudgetChanged = false;
    if (world) {
        const previousWorld = worldStates.get(world) || {};
        const nextWorld = { ...previousWorld };
        for (const [method, value] of [
            ['setMaxSplats', budget.maxSplats], ['setMaxNodeSplats', budget.maxNodeSplats]
        ]) {
            if (typeof world[method] !== 'function') { unsupportedWorldMethods.push(method); continue; }
            if (previousWorld[method] !== value) {
                world[method](value);
                nextWorld[method] = value;
                worldBudgetChanged = true;
            }
        }
        worldStates.set(world, nextWorld);
    }

    return {
        level: preset.level, id: preset.id, label: preset.label,
        ...budget, adaptive:scales,
        pixelRatio: effectivePixelRatio, pixelRatioCap: preset.pixelRatioCap,
        width: size.width, height: size.height,
        drawingBufferWidth: Math.floor(size.width * effectivePixelRatio),
        drawingBufferHeight: Math.floor(size.height * effectivePixelRatio),
        appliedToWorld: Boolean(world) && unsupportedWorldMethods.length === 0,
        unsupportedWorldMethods, changed: sizeChanged || pixelRatioChanged || worldBudgetChanged
    };
}
