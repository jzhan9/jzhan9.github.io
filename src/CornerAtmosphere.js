import * as THREE from 'three';

// World-space pockets beside the aisles. The independent scans use different origins.
export const CORNER_ZONES = Object.freeze({
    plant_2f: [
        // Keep the main walking aisle outside the deepest part of each pocket.
        // Near-neutral tint multiplies the room grade; it does not add blue fog.
        {center:[.15,.45,-5.8],radius:[2.5,2.8,2.7],shadow:.72,tint:[1.04,1.01,.95]},
        {center:[5.3,.45,-7.0],radius:[2.1,2.8,2.7],shadow:.66,tint:[.97,1.01,.98]},
        {center:[20.5,.40,-2.6],radius:[2.7,2.8,3.0],shadow:.74,tint:[1.02,1.0,.96]}
    ],
    plant_3f: [
        {center:[-1.5,.55,-7.5],radius:[2.2,2.8,3.4],shadow:.55},
        {center:[-4.9,.55,-25.8],radius:[2.2,2.8,3.6],shadow:.60},
        {center:[-5.8,.40,-40.0],radius:[2.0,2.6,2.8],shadow:.52}
    ],
    plant_rooftop: [
        {center:[-3.8,.40,-5.5],radius:[2.2,2.3,3.0],shadow:.46},
        {center:[-4.5,.40,-11.1],radius:[2.5,2.3,3.0],shadow:.55},
        {center:[1.8,.40,-7.8],radius:[2.0,2.3,3.6],shadow:.47}
    ]
});

// Separate low banks rather than one uniform sheet. The corner banks are
// followed by three smaller pockets catching the local practical lighting.
export const MIST_POCKETS = Object.freeze({
    plant_2f:[
        {center:[.15,-.12,-5.8],radius:[1.45,.75,2.3],size:[2.8,.72],colour:[.25,.40,.58],density:.19,pace:.58},
        {center:[5.3,-.14,-7.0],radius:[1.35,.78,2.1],size:[2.5,.82],colour:[.14,.19,.18],density:.16,pace:.72},
        {center:[20.5,-.15,-2.6],radius:[1.55,.82,2.4],size:[3.0,.92],colour:[.15,.19,.23],density:.18,pace:.48},
        {center:[3.35,-.10,-2.9],radius:[1.55,.90,2.4],size:[3.1,1.08],colour:[.60,.42,.20],density:.20,pace:1.05},
        {center:[11.8,-.04,-2.35],radius:[2.1,1.0,2.3],size:[3.9,1.18],colour:[.25,.38,.52],density:.17,pace:.84},
        {center:[6.55,-.16,5.6],radius:[1.15,.85,1.7],size:[2.3,.84],colour:[.24,.16,.15],density:.12,pace:1.18}
    ]
});

/** Eighteen varied 2F wisps (nine on archived floors), still one instanced draw. */
export function createCornerMist(scene,floorId) {
    const zones=CORNER_ZONES[floorId] || CORNER_ZONES.plant_2f;
    const layered=floorId==='plant_2f';
    const pockets=layered?MIST_POCKETS.plant_2f:zones;
    const plane=new THREE.PlaneGeometry(1,1);
    const geometry=new THREE.InstancedBufferGeometry().copy(plane);
    plane.dispose();
    const centers=[],sizes=[],phases=[],tones=[],drifts=[];
    pockets.forEach((zone,index)=>{
        for(let wisp=0;wisp<3;wisp++) {
            if(layered) {
                centers.push(zone.center[0]+[-.38,.10,.42][wisp],zone.center[1]+[-.13,.03,.17][wisp],
                    zone.center[2]+[-.45,.18,.52][wisp]);
                sizes.push(zone.size[0]*[.85,1.17,.93][wisp],zone.size[1]*[.72,1.04,.88][wisp]);
                tones.push(...zone.colour,zone.density*[.72,1,.84][wisp]);
                drifts.push(.18+wisp*.08,.15+(index%3)*.055,zone.pace*(.78+wisp*.23));
            } else {
                centers.push(zone.center[0]+(wisp-1)*.40,zone.center[1]-.30+wisp*.13,zone.center[2]+(wisp-1)*.45);
                sizes.push(zone.radius[0]*1.55,1.25+wisp*.14);
                tones.push(.15,.24,.34,.20);drifts.push(.32,.26,1);
            }
            phases.push(index*2.1+wisp*1.7);
        }
    });
    geometry.setAttribute('mistCenter',new THREE.InstancedBufferAttribute(new Float32Array(centers),3));
    geometry.setAttribute('mistSize',new THREE.InstancedBufferAttribute(new Float32Array(sizes),2));
    geometry.setAttribute('mistPhase',new THREE.InstancedBufferAttribute(new Float32Array(phases),1));
    geometry.setAttribute('mistTone',new THREE.InstancedBufferAttribute(new Float32Array(tones),4));
    geometry.setAttribute('mistDrift',new THREE.InstancedBufferAttribute(new Float32Array(drifts),3));
    geometry.instanceCount=phases.length;
    const material=new THREE.ShaderMaterial({
        transparent:true,depthTest:true,depthWrite:false,toneMapped:false,
        uniforms:{mistTime:{value:0},mistColour:{value:layered
            ?new THREE.Vector3(.18,.20,.22):new THREE.Vector3(.15,.24,.34)},mistLayered:{value:layered?1:0}},
        vertexShader:`
            attribute vec3 mistCenter;
            attribute vec2 mistSize;
            attribute float mistPhase;
            attribute vec4 mistTone;
            attribute vec3 mistDrift;
            uniform float mistTime;
            uniform float mistLayered;
            varying vec2 mistUV;
            varying float mistSeed;
            varying vec4 mistTint;
            varying float mistDistance;
            varying float mistWorldY;
            void main() {
                mistUV=uv; mistSeed=mistPhase;mistTint=mistTone;
                float time=mistTime*mistDrift.z;
                vec3 centre=mistCenter+vec3(sin(time*.16+mistPhase)*mistDrift.x,
                    sin(time*.13+mistPhase)*mix(.05,.035,mistLayered),cos(time*.12+mistPhase)*mistDrift.y);
                // Cylindrical billboard stays low and upright as the camera pitches.
                vec3 right=vec3(viewMatrix[0][0],0.0,viewMatrix[2][0]);
                right=length(right)>.001?normalize(right):vec3(1.0,0.0,0.0);
                vec3 world=centre+right*position.x*mistSize.x+vec3(0.0,position.y*mistSize.y,0.0);
                vec4 view=viewMatrix*vec4(world,1.0);
                mistDistance=length(view.xyz);mistWorldY=world.y;
                gl_Position=projectionMatrix*view;
            }`,
        fragmentShader:`
            uniform float mistTime;
            uniform vec3 mistColour;
            uniform float mistLayered;
            varying vec2 mistUV;
            varying float mistSeed;
            varying vec4 mistTint;
            varying float mistDistance;
            varying float mistWorldY;
            float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
            float noise(vec2 p){
                vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f);
                return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
                    mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
            }
            void main(){
                vec2 p=mistUV*2.0-1.0;
                vec2 drift=vec2(mistTime*.035+mistSeed,-mistTime*.014);
                if(mistLayered<.5) {
                    float edge=1.0-smoothstep(.10,1.0,dot(p,p));
                    float cloud=noise(mistUV*4.0+drift)*.65+noise(mistUV*8.0-drift)*.35;
                    float alpha=edge*smoothstep(.16,.78,cloud)*.20;
                    gl_FragColor=vec4(mistColour,alpha);return;
                }
                // Domain-warped, broken billows avoid the straight edges of a
                // translucent billboard. Large banks and fine curls drift at
                // different rates instead of sliding as a single painted band.
                vec2 warp=vec2(noise(mistUV*3.0+drift*.47),noise(mistUV*3.1-drift*.38));
                vec2 outline=p+(warp-.5)*.28;
                float edge=pow(1.0-smoothstep(.08,1.0,dot(outline,outline)),1.35);
                edge*=smoothstep(0.0,.13,mistUV.x)*smoothstep(0.0,.13,1.0-mistUV.x)*
                    smoothstep(0.0,.13,mistUV.y)*smoothstep(0.0,.13,1.0-mistUV.y);
                vec2 billowUV=mistUV*vec2(3.6,2.8)+drift*.68+(warp-.5)*.85;
                float billow=noise(billowUV)*.58+noise(billowUV*2.13-drift*.32)*.29+
                    noise(billowUV*4.07+drift*.19)*.13;
                float breaks=smoothstep(.22,.70,noise(mistUV*vec2(2.5,4.0)-drift*.24));
                float density=smoothstep(.27,.73,billow)*mix(.30,1.0,breaks);
                // Fade a bank before the camera enters its sheet. Height falloff
                // keeps clear sightlines above the player's shoulders.
                float nearFade=smoothstep(.65,2.0,mistDistance);
                float heightFade=smoothstep(-.78,-.35,mistWorldY)*(1.0-smoothstep(.40,1.10,mistWorldY));
                float alpha=edge*density*mistTint.a*nearFade*heightFade;
                gl_FragColor=vec4(mistTint.rgb*mix(.88,1.10,billow),alpha);
            }`
    });
    const mesh=new THREE.Mesh(geometry,material);
    mesh.name='low-corner-mist';mesh.frustumCulled=false;mesh.renderOrder=-65;
    scene.add(mesh);
    let elapsed=0,disposed=false;
    return {mesh,zones,pockets,update(deltaTime=0){
        if(disposed)return;
        elapsed+=Number.isFinite(deltaTime)?Math.max(0,Math.min(deltaTime,.1)):0;
        material.uniforms.mistTime.value=elapsed;
    },dispose(){if(disposed)return;disposed=true;mesh.removeFromParent();geometry.dispose();material.dispose();}};
}
