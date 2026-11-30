import * as THREE from 'three';
import { CORNER_ZONES } from './CornerAtmosphere.js';
import { createScanCleanup, scanCleanupVertexShader } from './ScanCleanup.js';
import { PRACTICAL_LIGHTS, practicalLightPulse } from './IndustrialAtmosphere.js';

// Grade the scans' baked colour without changing their alpha/depth or geometry.
// Preserve the captured material colours; lower exposure supplies the darkness.
// Split the printing room into subtle pools of industrial colour. The shadows
// stay cool, while captured highlights and local warm/green light retain depth.
export const NIGHT_ATMOSPHERE = Object.freeze({
    plant_2f: { brightness:.34, saturation:.86, contrast:1.08, lift:0,
        tint:[.74,.85,1.14], fogStart:9, fogEnd:32, fogAmount:.66,
        fogColour:[.018,.025,.035], layered:true },
    plant_3f: { brightness:.35, saturation:.74, contrast:1.08, lift:-.010,
        tint:[.64,.82,1.28], fogStart:6, fogEnd:26, fogAmount:.82 },
    plant_rooftop: { brightness:.37, saturation:.80, contrast:1.10, lift:-.010,
        tint:[.66,.83,1.30], fogStart:12, fogEnd:50, fogAmount:.82 }
});

// Captured-surface light pools share their anchors with visible fixtures,
// shafts and mesh lights. Darker unlit space gives those pools a focal point.
export const ROOM_LIGHT_ZONES = Object.freeze({
    plant_2f:PRACTICAL_LIGHTS.map(light=>({...light,center:[light.position[0],light.floorY+.8,light.position[2]],
        tint:light.colour.map(value=>.45+value*.75),gain:light.wallMounted?1.22:1.75}))
});

const MARKER = '// TONICHI_NIGHT_ATMOSPHERE';
const ANCHOR = 'vec3 color = vColor.rgb;';
const DECLARATION = `
${MARKER}
varying highp vec3 tonichiNightRGB;
vec3 tonichiNightColour(vec3 inputColour) {
    return tonichiNightRGB;
}
`;

// All SDK quad vertices share the final captured RGB, world centre and depth.
// Grade those constants once per vertex, rather than on every overlapping
// Gaussian fragment. Alpha, ellipse coverage, clipping and depth stay in the
// SDK's original stages.
const GRADE_VERTEX = `
uniform vec4 tonichiNightGrade;
uniform vec3 tonichiNightTint;
uniform vec4 tonichiNightDepth; // camera near/far, haze start/end
uniform vec3 tonichiNightFog;
uniform float tonichiNightFogAmount;
uniform vec4 tonichiShadowCenters[3];
uniform vec3 tonichiShadowRadii[3];
uniform vec3 tonichiShadowTints[3];
uniform float tonichiLayeredPalette;
vec3 tonichiPracticalGain;
vec3 tonichiPracticalFill;
vec3 tonichiNightColour(vec3 inputColour,float distanceToView) {
    // LCC can deliver HDR capture values up to 4; retain their hue without
    // allowing bright scan patches to bypass the room's night exposure.
    vec3 scanColour=max(inputColour,vec3(0.0));
    scanColour/=max(1.0,max(scanColour.r,max(scanColour.g,scanColour.b)));
    float luminance = dot(scanColour, vec3(0.2126, 0.7152, 0.0722));
    vec3 colour = mix(vec3(luminance), scanColour, tonichiNightGrade.y);
    // Let brighter captured surfaces retain more of their original colour.
    float coolWeight = mix(1.0, 0.65, smoothstep(0.28, 0.90, luminance));
    coolWeight=mix(coolWeight,mix(.82,.08,smoothstep(.12,.72,luminance)),tonichiLayeredPalette);
    vec3 ambientTint = mix(vec3(1.02, 1.0, 0.98), tonichiNightTint, coolWeight);
    colour *= tonichiNightGrade.x * ambientTint;
    colour = clamp((colour - 0.5) * tonichiNightGrade.z + 0.5 + tonichiNightGrade.w, 0.0, 1.0);
    colour=colour*tonichiPracticalGain+tonichiPracticalFill*(.35+.65*sqrt(luminance));
    float shadow=0.0;
    vec3 shadowTint=vec3(1.0);
    for(int corner=0;corner<3;corner++) {
        vec3 offset=(tonichiNightWorld-tonichiShadowCenters[corner].xyz)/tonichiShadowRadii[corner];
        float pocket=1.0-smoothstep(.12,1.0,dot(offset,offset));
        float localShadow=min(.88,pocket*tonichiShadowCenters[corner].w*1.10);
        if(localShadow>shadow){shadow=localShadow;shadowTint=tonichiShadowTints[corner];}
    }
    // Deep recesses tend toward charcoal rather than ever more saturated blue.
    float shadowLuminance=dot(colour,vec3(.2126,.7152,.0722));
    colour=mix(colour,vec3(shadowLuminance)*shadowTint,shadow*.65*tonichiLayeredPalette);
    colour*=1.0-shadow;
    float haze = smoothstep(tonichiNightDepth.z, tonichiNightDepth.w, distanceToView) * tonichiNightFogAmount;
    haze*=1.0-shadow*.40*tonichiLayeredPalette;
    float lowHaze=exp2(-max(0.0,tonichiNightWorld.y+.55)*.65);
    haze*=mix(1.0,.48+.52*lowHaze,tonichiLayeredPalette);
    return mix(colour, tonichiNightFog, haze);
}
`;

// Each Gaussian's world centre is identical at all four quad vertices. Evaluate
// spatial light pools here, rather than for every overlapping fragment. Gain
// and additive fill preserve the exact sequential colour operations below.
const PRACTICAL_VERTEX=`
uniform vec4 tonichiLightCenters[4];
uniform vec3 tonichiLightRadii[4];
uniform vec4 tonichiLightColours[4]; // RGB multiplier, exposure gain
uniform vec4 tonichiLightSources[4]; // fixture XYZ, ground Y
uniform vec4 tonichiLightShape[4]; // floor beam radius, low grate shading, additive fill, reserved
void tonichiPracticalLighting(vec3 world) {
    tonichiPracticalGain=vec3(1.0);tonichiPracticalFill=vec3(0.0);
    for(int lightPool=0;lightPool<4;lightPool++) {
        vec3 localOffset=(world-tonichiLightCenters[lightPool].xyz)/tonichiLightRadii[lightPool];
        vec3 fromFixture=world-tonichiLightSources[lightPool].xyz;
        float drop=max(0.0,-fromFixture.y);
        float fixtureHeight=max(.5,tonichiLightSources[lightPool].y-tonichiLightSources[lightPool].w);
        float spread=mix(.28,tonichiLightShape[lightPool].x*1.45,clamp(drop/fixtureHeight,0.0,1.35));
        float downward=(1.0-smoothstep(.16,1.0,dot(fromFixture.xz,fromFixture.xz)/(spread*spread)))
            *smoothstep(.03,.30,drop);
        float broad=(1.0-smoothstep(0.0,1.0,dot(localOffset,localOffset)))*.16;
        float pool=max(downward,broad)*tonichiLightCenters[lightPool].w;
        vec3 gain=mix(vec3(1.0),tonichiLightColours[lightPool].rgb,pool)*mix(1.0,tonichiLightColours[lightPool].a,pool);
        vec3 emitted=max(vec3(0.0),(tonichiLightColours[lightPool].rgb-vec3(.45))/.75);
        // Soft industrial bands stay local to low surfaces under the fixtures.
        // They do not stripe every wall or pretend to move the scanned geometry.
        float grate=abs(fract(fromFixture.x*1.35+fromFixture.z*.21)-.5);
        float bar=1.0-smoothstep(.11,.23,grate);
        float lowSurface=1.0-smoothstep(-.05,.65,world.y);
        float shade=1.0-bar*lowSurface*pool*tonichiLightShape[lightPool].y;
        tonichiPracticalGain*=gain*shade;
        tonichiPracticalFill=(tonichiPracticalFill*gain+emitted*pool*tonichiLightShape[lightPool].z)*shade;
    }
}
`;

export function nightFragmentShader(source) {
    if (source.includes(MARKER)) return source;
    if (!source.includes(ANCHOR) || source.includes('gl_FragDepth') ||
        !/void\s+main\s*\(\s*\)\s*\{/.test(source)) return null;
    return source.replace(/void\s+main\s*\(\s*\)\s*\{/, match => DECLARATION + '\n' + match)
        .replace(ANCHOR, 'vec3 color = tonichiNightColour(vColor.rgb);');
}

export function nightVertexShader(source) {
    if(source.includes(MARKER))return source;
    const anchor='vec4 clipCenter =';
    const colourAssignments=(source.match(/vColor = color;/g)||[]).length;
    const constantDepthQuads=(source.match(/vec4 outputPos = vec4\(ndcCenter\.xy \+ ndcOffset, ndcCenter\.z, 1\.0\) \* clipCenter\.w;/g)||[]).length;
    if(!source.includes(anchor)||!source.includes('vec4 viewCenter =')||!colourAssignments||
        colourAssignments!==constantDepthQuads)return null;
    const grade=`vColor = color;
                    {
                        tonichiPracticalLighting(tonichiNightWorld);
                        // Every SDK quad uses the centre's clip Z/W. This is
                        // the original fragment-depth reconstruction, including
                        // its non-LCC_DEPTH/orthographic fallback behaviour.
                        float tonichiProjectedZ=clipCenter.z/clipCenter.w;
                        float tonichiDistance=(2.0*tonichiNightDepth.x*tonichiNightDepth.y)/
                            max(.00001,tonichiNightDepth.y+tonichiNightDepth.x-
                                tonichiProjectedZ*(tonichiNightDepth.y-tonichiNightDepth.x));
                        #ifdef LCC_DEPTH
                            tonichiDistance=max(-viewCenter.z,0.0);
                        #endif
                        tonichiNightRGB=tonichiNightColour(vColor.rgb,tonichiDistance);
                    }`;
    return source.replace(/void\s+main\s*\(\s*\)\s*\{/,match=>`${MARKER}\nuniform mat4 tonichiCameraWorld;\nvec3 tonichiNightWorld;\nvarying highp vec3 tonichiNightRGB;\n${GRADE_VERTEX}\n${PRACTICAL_VERTEX}\n${match}`)
        .replace(anchor,'tonichiNightWorld=(tonichiCameraWorld*viewCenter).xyz;\nvec4 clipCenter =')
        .replaceAll('vColor = color;',grade);
}

/** SDK streaming can rebuild meshes: refresh after LCCRender.update(). */
export function applyEnvironmentAppearance({mesh,object,camera,floorId,cleanupEnabled=true,exclusions=[]}) {
    const profile = NIGHT_ATMOSPHERE[floorId] || NIGHT_ATMOSPHERE.plant_2f;
    const corners=CORNER_ZONES[floorId] || CORNER_ZONES.plant_2f;
    const pools=ROOM_LIGHT_ZONES[floorId]||[];
    const originals = new WeakMap(), owned = new WeakSet(), records = new Set();
    const cleanup=createScanCleanup(floorId,cleanupEnabled,exclusions);
    let elapsed=0;
    const uniforms = {
        ...cleanup.uniforms,
        tonichiNightGrade:{value:new THREE.Vector4(profile.brightness,profile.saturation,profile.contrast,profile.lift)},
        tonichiNightTint:{value:new THREE.Vector3(...profile.tint)},
        tonichiNightDepth:{value:new THREE.Vector4(camera.near,camera.far,profile.fogStart,profile.fogEnd)},
        tonichiNightFog:{value:new THREE.Vector3(...(profile.fogColour||[.012,.025,.048]))},
        tonichiNightFogAmount:{value:profile.fogAmount},
        tonichiCameraWorld:{value:camera.matrixWorld},
        tonichiShadowCenters:{value:corners.map(zone=>new THREE.Vector4(...zone.center,zone.shadow))},
        tonichiShadowRadii:{value:corners.map(zone=>new THREE.Vector3(...zone.radius))},
        tonichiShadowTints:{value:corners.map(zone=>new THREE.Vector3(...(zone.tint||[1,1,1])))},
        tonichiLayeredPalette:{value:profile.layered?1:0},
        tonichiLightCenters:{value:Array.from({length:4},(_,i)=>new THREE.Vector4(...(pools[i]?.center||[0,0,0]),pools[i]?.strength||0))},
        tonichiLightRadii:{value:Array.from({length:4},(_,i)=>new THREE.Vector3(...(pools[i]?.radius||[1,1,1])))},
        tonichiLightColours:{value:Array.from({length:4},(_,i)=>new THREE.Vector4(...(pools[i]?.tint||[1,1,1]),pools[i]?.gain||1))},
        tonichiLightSources:{value:Array.from({length:4},(_,i)=>new THREE.Vector4(...(pools[i]?.position||[0,0,0]),pools[i]?.floorY??-.6))},
        tonichiLightShape:{value:Array.from({length:4},(_,i)=>new THREE.Vector4(pools[i]?.beamRadius||1,
            pools[i] && !pools[i].wallMounted ? .22 : 0,pools[i]?(pools[i].wallMounted?.025:.055):0,0))}
    };
    function roots() {
        return new Set([mesh,object?.getEnvInstancedMesh?.()].filter(root=>root?.traverse));
    }
    function grade(source) {
        if (!source?.isShaderMaterial || owned.has(source)) return source;
        let record = originals.get(source);
        if (!record) {
            const fragmentShader = nightFragmentShader(source.fragmentShader || '');
            const nightVertex = nightVertexShader(source.vertexShader || '');
            if (!fragmentShader || !nightVertex) return source;
            const vertexShader=scanCleanupVertexShader(nightVertex) || nightVertex;
            // Share streamed SDK uniforms, including render-target textures.
            const copySource = Object.create(source);
            copySource.uniforms = {};
            const clone = new source.constructor().copy(copySource);
            clone.name = 'plant-night-atmosphere';
            clone.fragmentShader = fragmentShader;
            clone.vertexShader = vertexShader;
            record = {source,clone,version:source.version};
            originals.set(source,record); owned.add(clone); records.add(record);
        }
        return record.clone;
    }
    function update(deltaTime=0) {
        elapsed+=Number.isFinite(deltaTime)?Math.max(0,Math.min(.1,deltaTime)):0;
        for(let index=0;index<pools.length;index++)
            uniforms.tonichiLightCenters.value[index].w=pools[index].strength*practicalLightPulse(pools[index],elapsed);
        for (const root of roots()) root.traverse(child=>{
            if(!child.isMesh)return;
            child.material=Array.isArray(child.material)?child.material.map(grade):grade(child.material);
        });
        uniforms.tonichiNightDepth.value.set(camera.near,camera.far,profile.fogStart,profile.fogEnd);
        for(const record of records) {
            record.clone.uniforms={...record.source.uniforms,...uniforms};
            if(record.version!==record.source.version) {
                record.clone.defines={...record.source.defines};
                record.clone.needsUpdate=true;
                record.version=record.source.version;
            }
        }
    }
    function dispose() {
        const restore = material => {
            for(const record of records)if(record.clone===material)return record.source;
            return material;
        };
        for(const root of roots())root.traverse(child=>{
            if(!child.isMesh)return;
            child.material=Array.isArray(child.material)?child.material.map(restore):restore(child.material);
        });
        for(const record of records)record.clone.dispose();
        records.clear();
    }
    update();
    return {update,dispose,profile,cleanup,lightZones:pools,
        get cleanupMaterials(){return [...records].filter(record=>record.clone.vertexShader.includes('// TONICHI_SCAN_CLEANUP')).length;},
        get patchedMaterials(){return records.size;}};
}
