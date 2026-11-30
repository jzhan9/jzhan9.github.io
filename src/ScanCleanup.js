import * as THREE from 'three';

// World-space envelopes around the recorded capture trajectories. Keep the
// known walking surfaces; the single-floor game's stricter shape filter removes
// unreliable splats inside the envelope instead of cropping useful room edges.
export const SCAN_CLEANUP = Object.freeze({
    // Actual fine SOG chunks have upper-surface median sigma .008-.012 m;
    // .08 m targets oversized poor-detail splats rather than normal fine detail.
    // Measurements and repeatable decoder: reports/scan-cleanup-sampling.json.
    plant_2f:{min:[-24,-1.8,-24],max:[33,8,18],floorProtectY:.12,diffuseSigma:.08,extremeSigma:.65,
        strict:true,cloudSigma:.16,cloudThickness:.020,streakSigma:.18,
        thinNeedleSigma:.08,needleSigma:.12,ribbonSigma:.28},
    plant_3f:{min:[-20,-1.8,-52],max:[29,6,10],floorProtectY:.18,diffuseSigma:.50,extremeSigma:2.2},
    plant_rooftop:{min:[-42,-5,-45],max:[42,11,35],floorProtectY:.10,diffuseSigma:.70,extremeSigma:3.0}
});

const MARKER='// TONICHI_SCAN_CLEANUP';
const ANCHOR='vec4 color = getColor(dataUV);';
export const MAX_SCAN_EXCLUSIONS=8;

/** Explicitly removed reconstruction volumes, in the same world metres as
 * collisions. Their vertical bounds decide whether the floor is retained. */
export function normalizeScanExclusions(exclusions=[]) {
    if(!Array.isArray(exclusions))return [];
    return exclusions.flatMap((box,index)=>{
        if(!box || !['min','max'].every(key=>Array.isArray(box[key])&&box[key].length===3&&box[key].every(Number.isFinite)) ||
            box.min.some((value,axis)=>value>=box.max[axis]))return [];
        return [{id:box.id??`region_${index}`,min:[...box.min],max:[...box.max]}];
    }).slice(0,MAX_SCAN_EXCLUSIONS);
}
const DECLARATION=`
${MARKER}
uniform vec3 tonichiScanMin;
uniform vec3 tonichiScanMax;
uniform vec4 tonichiScanLimits; // protect floor Y, diffuse sigma, extreme sigma, enabled
uniform vec4 tonichiScanShape; // cloud radius, cloud thickness, streak length, strict mode
uniform vec3 tonichiScanSpikes; // very thin needle, needle and ribbon minimum sigma
uniform int tonichiScanExclusionCount;
uniform vec3 tonichiScanExclusionMin[${MAX_SCAN_EXCLUSIONS}];
uniform vec3 tonichiScanExclusionMax[${MAX_SCAN_EXCLUSIONS}];
`;
const FILTER=`
    if(tonichiScanLimits.w>0.5) {
        if(any(lessThan(tonichiNightWorld,tonichiScanMin)) || any(greaterThan(tonichiNightWorld,tonichiScanMax))) {
            gl_Position=discardVec; return;
        }
        // These measured volumes remove unreliable reconstruction completely,
        // including opaque fine fragments that shape classification cannot tell
        // apart from useful infrastructure. Keep the floor below each box.
        for(int region=0;region<${MAX_SCAN_EXCLUSIONS};region++) {
            if(region>=tonichiScanExclusionCount)break;
            if(all(greaterThanEqual(tonichiNightWorld,tonichiScanExclusionMin[region])) &&
                all(lessThanEqual(tonichiNightWorld,tonichiScanExclusionMax[region]))) {
                gl_Position=discardVec; return;
            }
        }
        // The old broad ground exemption let low floating smears survive.
        // In strict mode decode every splat, then protect only reliable thin
        // ground planes. Retain the earlier profiles for archived floor previews.
        if(tonichiScanShape.w>0.5 || tonichiNightWorld.y>tonichiScanLimits.x) {
            #ifdef LCC_COMPACT
                uint cleanupPacked=basic1.x;
                vec3 cleanupScale=vec3(decompactScaleComp(cleanupPacked&0xFFu),
                    decompactScaleComp((cleanupPacked>>8u)&0xFFu),decompactScaleComp((cleanupPacked>>16u)&0xFFu));
            #else
                vec2 cleanupXY=unpackHalf2x16(basic1.x);
                vec2 cleanupZA=unpackHalf2x16(basic1.y);
                vec3 cleanupScale=vec3(cleanupXY,cleanupZA.x);
            #endif
            float largest=max(cleanupScale.x,max(cleanupScale.y,cleanupScale.z));
            float smallest=min(cleanupScale.x,min(cleanupScale.y,cleanupScale.z));
            float middle=cleanupScale.x+cleanupScale.y+cleanupScale.z-largest-smallest;
            // Coarse distant LODs legitimately use larger Gaussians.
            float lodAllowance=1.0+2.0*smoothstep(12.0,48.0,max(0.0,-viewCenter.z));
            bool strict=tonichiScanShape.w>0.5;
            bool groundPlane=strict && tonichiNightWorld.y<=tonichiScanLimits.x &&
                smallest<0.018*lodAllowance && middle>smallest*4.0 && color.a>0.16;
            bool diffuse=largest>tonichiScanLimits.y*lodAllowance && color.a<(strict?0.88:0.52) && !groundPlane;
            bool streak=largest>tonichiScanShape.z*lodAllowance && middle<largest*(strict?0.075:0.07) && color.a<(strict?0.92:0.72) && !groundPlane;
            // Thick, metre-wide volumes are poor reconstructions, even when
            // opaque. Thin captured surfaces do not satisfy this condition.
            bool cloud=strict && largest>tonichiScanShape.x*lodAllowance && smallest>tonichiScanShape.y*lodAllowance;
            bool haze=strict && largest>0.045*lodAllowance && color.a<0.08 && !groundPlane;
            bool extreme=largest>tonichiScanLimits.z*lodAllowance;
            // Opaque needles and low-height slivers used to bypass both the
            // translucent-streak rule and the broad floor-plane protection.
            // Reject extreme one-axis shapes at every opacity/height. A real
            // floor patch has two broad axes and cannot satisfy these ratios.
            float spikeLodAllowance=1.0+0.5*smoothstep(12.0,48.0,max(0.0,-viewCenter.z));
            bool needleSpike=strict && ((largest>tonichiScanSpikes.x*spikeLodAllowance && middle<largest*0.04) ||
                (largest>tonichiScanSpikes.y*spikeLodAllowance && middle<largest*0.08));
            bool ribbonSpike=strict && largest>tonichiScanSpikes.z*spikeLodAllowance &&
                middle<largest*0.14 && smallest<largest*0.012;
            if(diffuse || streak || cloud || haze || extreme || needleSpike || ribbonSpike) {gl_Position=discardVec; return;}
        }
    }
`;

/** Only the actual LCC Gaussian shader is supported, after its world varying is added. */
export function scanCleanupVertexShader(source) {
    if(source.includes(MARKER))return source;
    if(!source.includes(ANCHOR) || !source.includes('tonichiNightWorld=') ||
        !source.includes('vec4 viewCenter =') || !/void\s+main\s*\(\s*\)\s*\{/.test(source))return null;
    return source.replace(/void\s+main\s*\(\s*\)\s*\{/,match=>DECLARATION+'\n'+match)
        .replace(ANCHOR,ANCHOR+'\n'+FILTER);
}

export function createScanCleanup(floorId,enabled=true,exclusions=[]) {
    const profile=SCAN_CLEANUP[floorId] || SCAN_CLEANUP.plant_2f;
    const boxes=normalizeScanExclusions(exclusions);
    const boxVectors=key=>Array.from({length:MAX_SCAN_EXCLUSIONS},(_,index)=>new THREE.Vector3(...(boxes[index]?.[key]||[0,0,0])));
    return {enabled:Boolean(enabled),profile,exclusions:boxes,uniforms:{
        tonichiScanMin:{value:new THREE.Vector3(...profile.min)},
        tonichiScanMax:{value:new THREE.Vector3(...profile.max)},
        tonichiScanLimits:{value:new THREE.Vector4(profile.floorProtectY,profile.diffuseSigma,profile.extremeSigma,enabled?1:0)},
        tonichiScanShape:{value:new THREE.Vector4(profile.cloudSigma??0,profile.cloudThickness??0,profile.streakSigma??.80,profile.strict?1:0)},
        tonichiScanSpikes:{value:new THREE.Vector3(profile.thinNeedleSigma??0,profile.needleSigma??0,profile.ribbonSigma??0)},
        tonichiScanExclusionCount:{value:boxes.length},
        tonichiScanExclusionMin:{value:boxVectors('min')},
        tonichiScanExclusionMax:{value:boxVectors('max')}
    }};
}

/** Offline/reference classifier for tuning against scan samples. Distances and
 * Gaussian standard deviations are in world metres, as in the live shader. */
export function scanCleanupReason({position,scale,alpha=1,viewDepth=0},floorId='plant_2f',enabled=true,exclusions=[]) {
    if(!enabled)return null;
    const profile=SCAN_CLEANUP[floorId]||SCAN_CLEANUP.plant_2f;
    if(position.some((n,i)=>n<profile.min[i]||n>profile.max[i]))return 'outside capture';
    if(normalizeScanExclusions(exclusions).some(box=>position.every((value,axis)=>value>=box.min[axis]&&value<=box.max[axis])))
        return 'removed scan region';
    if(!profile.strict && position[1]<=profile.floorProtectY)return null;
    const [smallest,middle,largest]=[...scale].sort((a,b)=>a-b);
    const t=Math.max(0,Math.min(1,(Math.max(0,viewDepth)-12)/36));
    const lodAllowance=1+2*t*t*(3-2*t);
    const spikeLodAllowance=1+.5*t*t*(3-2*t);
    const groundPlane=profile.strict && position[1]<=profile.floorProtectY &&
        smallest<.018*lodAllowance && middle>smallest*4 && alpha>.16;
    if(largest>profile.extremeSigma*lodAllowance)return 'extreme size';
    if(profile.strict && largest>profile.cloudSigma*lodAllowance && smallest>profile.cloudThickness*lodAllowance)return 'thick cloud';
    if(profile.strict && ((largest>profile.thinNeedleSigma*spikeLodAllowance && middle<largest*.04) ||
        (largest>profile.needleSigma*spikeLodAllowance && middle<largest*.08)))return 'needle spike';
    if(profile.strict && largest>profile.ribbonSigma*spikeLodAllowance && middle<largest*.14 && smallest<largest*.012)return 'ribbon spike';
    if(largest>profile.diffuseSigma*lodAllowance && alpha<(profile.strict?.88:.52) && !groundPlane)return 'diffuse smear';
    if(largest>(profile.streakSigma??.80)*lodAllowance && middle<largest*(profile.strict?.075:.07) && alpha<(profile.strict?.92:.72) && !groundPlane)return 'thin streak';
    if(profile.strict && largest>.045*lodAllowance && alpha<.08 && !groundPlane)return 'faint haze';
    return null;
}
