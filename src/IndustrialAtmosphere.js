import * as THREE from 'three';

// Shared light anchors for the captured-surface grade, haze and mesh lighting.
// RGB describes emitted light, not a multiplier for the scan's original colour.
export const PRACTICAL_LIGHTS = Object.freeze([
    {id:'aisle-amber',position:[3.1,1.98,-2.6],colour:[1,.72,.39],strength:.90,
        radius:[3.4,3,3.6],phase:.3,floorY:-.563,beamRadius:1.12,anchorY:2.08,
        pointIntensity:1.65,pointDistance:7.5,shaftOpacity:.11},
    {id:'press-cool',position:[12,4.35,-2.2],colour:[.56,.78,1],strength:.70,
        radius:[3.8,4.8,3.4],phase:2.4,floorY:-.610,beamRadius:1.04,anchorY:4.50,
        pointIntensity:1.45,pointDistance:8,shaftOpacity:.10},
    {id:'service-red',position:[7.1,1.8,5.4],colour:[1,.22,.12],strength:.28,
        radius:[2,2.3,2.2],phase:4.6,floorY:-.570,beamRadius:.55,anchorY:2.20,
        pointIntensity:.50,pointDistance:4.5,shaftOpacity:.025,wallMounted:true},
    {id:'entry-cool',position:[.4,2.0,-4.2],colour:[.34,.64,1],strength:.95,
        radius:[2.8,3,2.7],phase:6.8,floorY:-.53518,beamRadius:1.15,anchorY:2.12,
        pointIntensity:1.8,pointDistance:6.5,shaftOpacity:.10}
]);

const SHAFTS_PER_LIGHT=3;
const DUST_PER_LIGHT=32;
const clampDelta=value=>Number.isFinite(value)?Math.max(0,Math.min(.1,value)):0;

/** Shared, slow modulation so scan pools, point lights and visible lamps agree. */
export function practicalLightPulse(light,time=0) {
    const t=Number.isFinite(time)?time:0,phase=light?.phase||0;
    return light?.wallMounted ? .90+.10*Math.sin(.8*t+phase) :
        .95+.035*Math.sin(.65*t+phase)+.015*Math.sin(1.1*t+phase*1.3);
}

function instancedPlanes() {
    const plane=new THREE.PlaneGeometry(1,1);
    const geometry=new THREE.InstancedBufferGeometry().copy(plane);plane.dispose();
    const centres=[],colours=[],shapes=[],angles=[],phases=[],indices=[];
    PRACTICAL_LIGHTS.forEach((light,index)=>{for(let ribbon=0;ribbon<SHAFTS_PER_LIGHT;ribbon++) {
        centres.push(...light.position);colours.push(...light.colour);
        shapes.push(light.position[1]-light.floorY-.06,light.beamRadius,light.shaftOpacity);
        angles.push(ribbon*Math.PI/SHAFTS_PER_LIGHT+.15);phases.push(light.phase+ribbon*.7);
        indices.push(index);
    }});
    geometry.setAttribute('beamCentre',new THREE.InstancedBufferAttribute(new Float32Array(centres),3));
    geometry.setAttribute('beamColour',new THREE.InstancedBufferAttribute(new Float32Array(colours),3));
    geometry.setAttribute('beamShape',new THREE.InstancedBufferAttribute(new Float32Array(shapes),3));
    geometry.setAttribute('beamAngle',new THREE.InstancedBufferAttribute(new Float32Array(angles),1));
    geometry.setAttribute('beamPhase',new THREE.InstancedBufferAttribute(new Float32Array(phases),1));
    geometry.setAttribute('beamLight',new THREE.InstancedBufferAttribute(new Float32Array(indices),1));
    geometry.instanceCount=angles.length;
    return geometry;
}

function shaftMaterial() {
    return new THREE.ShaderMaterial({transparent:true,blending:THREE.AdditiveBlending,
        depthTest:true,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,toneMapped:false,
        uniforms:{atmosphereTime:{value:0},qualityGain:{value:1},lightPulses:{value:new THREE.Vector4(1,1,1,1)}},
        vertexShader:`
            attribute vec3 beamCentre;
            attribute vec3 beamColour;
            attribute vec3 beamShape;
            attribute float beamAngle;
            attribute float beamPhase;
            attribute float beamLight;
            uniform vec4 lightPulses;
            varying vec2 beamUV;
            varying vec3 beamRGB;
            varying vec3 beamWorld;
            varying vec3 beamNormal;
            varying float beamOpacity;
            varying float beamSeed;
            void main(){
                beamUV=uv;beamRGB=beamColour;beamSeed=beamPhase;
                beamOpacity=beamShape.z*(beamLight<.5?lightPulses.x:beamLight<1.5?lightPulses.y:beamLight<2.5?lightPulses.z:lightPulses.w);
                float down=1.0-uv.y;
                vec3 across=vec3(cos(beamAngle),0.0,sin(beamAngle));
                float width=mix(.62,beamShape.y*2.0,down);
                beamWorld=beamCentre+across*position.x*width-vec3(0.0,down*beamShape.x,0.0);
                beamNormal=vec3(-across.z,0.0,across.x);
                gl_Position=projectionMatrix*viewMatrix*vec4(beamWorld,1.0);
            }`,
        fragmentShader:`
            uniform float atmosphereTime;
            uniform float qualityGain;
            varying vec2 beamUV;
            varying vec3 beamRGB;
            varying vec3 beamWorld;
            varying vec3 beamNormal;
            varying float beamOpacity;
            varying float beamSeed;
            float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
            float noise(vec2 p){
                vec2 i=floor(p),f=fract(p);f=f*f*(3.0-2.0*f);
                return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
            }
            void main(){
                float side=abs(beamUV.x*2.0-1.0);
                float edge=exp(-side*side*3.4)*(1.0-smoothstep(.55,1.0,side));
                float height=smoothstep(0.0,.15,beamUV.y)*(1.0-smoothstep(.90,1.0,beamUV.y));
                vec2 drift=vec2(atmosphereTime*.025+beamSeed,-atmosphereTime*.045);
                float billow=.45+.55*noise(beamUV*vec2(3.0,5.0)+drift);
                float distanceToCamera=length(cameraPosition-beamWorld);
                float nearFade=smoothstep(.25,1.1,distanceToCamera);
                float facing=abs(dot(normalize(cameraPosition-beamWorld),beamNormal));
                float opacity=edge*height*billow*nearFade*(.25+.75*facing)*beamOpacity*qualityGain;
                if(opacity<.001)discard;
                gl_FragColor=vec4(beamRGB,opacity);
            }`
    });
}

function dustGeometry() {
    const positions=[],colours=[],seeds=[],shapes=[],indices=[];
    PRACTICAL_LIGHTS.forEach((light,lightIndex)=>{for(let index=0;index<DUST_PER_LIGHT;index++) {
        positions.push(...light.position);colours.push(...light.colour);
        // Deterministic low-discrepancy offsets keep a repeatable sparse volume.
        seeds.push(((index*17+3)%DUST_PER_LIGHT)/DUST_PER_LIGHT,
            ((index*13+11)%DUST_PER_LIGHT)/DUST_PER_LIGHT,
            ((index*7+5)%DUST_PER_LIGHT)/DUST_PER_LIGHT);
        shapes.push(light.position[1]-light.floorY-.10,light.beamRadius,.005+(index%5)*.0015);
        indices.push(lightIndex);
    }});
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    geometry.setAttribute('dustColour',new THREE.Float32BufferAttribute(colours,3));
    geometry.setAttribute('dustSeed',new THREE.Float32BufferAttribute(seeds,3));
    geometry.setAttribute('dustShape',new THREE.Float32BufferAttribute(shapes,3));
    geometry.setAttribute('dustLight',new THREE.Float32BufferAttribute(indices,1));
    return geometry;
}

function dustMaterial() {
    return new THREE.ShaderMaterial({transparent:true,blending:THREE.AdditiveBlending,
        depthTest:true,depthWrite:false,toneMapped:false,
        uniforms:{atmosphereTime:{value:0},qualityGain:{value:1},lightPulses:{value:new THREE.Vector4(1,1,1,1)}},
        vertexShader:`
            attribute vec3 dustColour;
            attribute vec3 dustSeed;
            attribute vec3 dustShape;
            attribute float dustLight;
            uniform float atmosphereTime;
            uniform vec4 lightPulses;
            varying vec3 dustRGB;
            varying float dustAlpha;
            void main(){
                float down=fract(dustSeed.x+atmosphereTime*.023);
                float angle=dustSeed.z*6.283185+sin(atmosphereTime*.10+dustSeed.x*8.0)*.16;
                float radius=sqrt(dustSeed.y)*dustShape.y*(.35+.65*down);
                vec3 world=position+vec3(cos(angle)*radius,-down*dustShape.x,sin(angle)*radius);
                world.x+=sin(atmosphereTime*.19+dustSeed.z*11.0)*.035;
                vec4 view=modelViewMatrix*vec4(world,1.0);
                gl_Position=projectionMatrix*view;
                gl_PointSize=clamp(420.0*dustShape.z/max(.1,-view.z),.45,1.7);
                dustRGB=dustColour;
                dustAlpha=sin(down*3.141593)*(.065+.055*sin(dustSeed.z*12.0+atmosphereTime*.8));
                dustAlpha*=smoothstep(.5,1.3,-view.z)*(1.0-smoothstep(10.0,19.0,-view.z));
                dustAlpha*=dustLight<.5?lightPulses.x:dustLight<1.5?lightPulses.y:dustLight<2.5?lightPulses.z:lightPulses.w;
            }`,
        fragmentShader:`
            uniform float qualityGain;
            varying vec3 dustRGB;
            varying float dustAlpha;
            void main(){
                vec2 delta=gl_PointCoord*2.0-1.0;
                float alpha=exp(-dot(delta,delta)*3.5)*dustAlpha*qualityGain;
                if(alpha<.003)discard;
                gl_FragColor=vec4(dustRGB,alpha);
            }`
    });
}

/** Four geometry batches, no shadow maps/render targets and no collision edits. */
export function createIndustrialAtmosphere(scene,floorId) {
    const group=new THREE.Group();group.name='industrial-practical-atmosphere';
    let elapsed=0,quality=1,disposed=false,lastAppliedTime=NaN;
    const active=floorId==='plant_2f';
    const materials=[],geometries=[],lights=[];
    let housings,bars,shafts,dust;
    const lensColours=[],animatedColour=new THREE.Color();
    if(active) {
        const bodyGeometry=new THREE.BoxGeometry(1,1,1),barGeometry=bodyGeometry.clone();
        geometries.push(bodyGeometry,barGeometry);
        const housingMaterial=new THREE.MeshStandardMaterial({color:0x202730,roughness:.88,metalness:.35,
            transparent:true,opacity:1,blending:THREE.NoBlending,depthTest:true,depthWrite:true});
        const barMaterial=new THREE.MeshBasicMaterial({color:0xffffff,transparent:true,opacity:1,
            blending:THREE.NoBlending,depthTest:true,depthWrite:true,toneMapped:false});
        materials.push(housingMaterial,barMaterial);
        housings=new THREE.InstancedMesh(bodyGeometry,housingMaterial,PRACTICAL_LIGHTS.length*2);
        bars=new THREE.InstancedMesh(barGeometry,barMaterial,PRACTICAL_LIGHTS.length);
        housings.name='practical-lamp-housings';bars.name='practical-lamp-lenses';
        housings.renderOrder=-87;bars.renderOrder=-86;
        housings.frustumCulled=bars.frustumCulled=false;
        const matrix=new THREE.Matrix4(),rotation=new THREE.Quaternion();
        for(let index=0;index<PRACTICAL_LIGHTS.length;index++) {
            const light=PRACTICAL_LIGHTS[index],centre=new THREE.Vector3(...light.position);
            const housingOffset=light.wallMounted?new THREE.Vector3(0,0,-.06):new THREE.Vector3(0,.055,0);
            const barOffset=light.wallMounted?new THREE.Vector3(0,0,.014):new THREE.Vector3(0,-.03,0);
            const housingSize=light.wallMounted?new THREE.Vector3(.24,.32,.11):new THREE.Vector3(1.12,.13,.24);
            const barSize=light.wallMounted?new THREE.Vector3(.10,.16,.034):new THREE.Vector3(.96,.035,.12);
            matrix.compose(centre.clone().add(housingOffset),rotation,housingSize);housings.setMatrixAt(index,matrix);
            const supportBottom=centre.y+(light.wallMounted ? .14 : .08),supportHeight=Math.max(.02,light.anchorY-supportBottom);
            matrix.compose(new THREE.Vector3(centre.x,supportBottom+supportHeight/2,centre.z+(light.wallMounted?-.06:0)),
                rotation,new THREE.Vector3(.035,supportHeight,.035));
            housings.setMatrixAt(index+PRACTICAL_LIGHTS.length,matrix);
            matrix.compose(centre.clone().add(barOffset),rotation,barSize);bars.setMatrixAt(index,matrix);
            lensColours.push(new THREE.Color(...light.colour));bars.setColorAt(index,lensColours[index]);
            const point=new THREE.PointLight(new THREE.Color(...light.colour),light.pointIntensity,light.pointDistance,2);
            point.name=`practical-${light.id}`;point.position.copy(centre).add(barOffset);point.castShadow=false;
            lights.push(point);group.add(point);
        }
        housings.instanceMatrix.needsUpdate=bars.instanceMatrix.needsUpdate=true;
        bars.instanceColor.needsUpdate=true;
        shafts=new THREE.Mesh(instancedPlanes(),shaftMaterial());
        dust=new THREE.Points(dustGeometry(),dustMaterial());
        shafts.name='practical-soft-shafts';dust.name='practical-dust-motes';
        shafts.renderOrder=-64;dust.renderOrder=-63;shafts.frustumCulled=dust.frustumCulled=false;
        geometries.push(shafts.geometry,dust.geometry);materials.push(shafts.material,dust.material);
        group.add(housings,bars,shafts,dust);scene.add(group);
    }
    function setQuality(level=1) {
        quality=Number.isFinite(level)?Math.max(0,Math.min(3,Math.round(level))):1;
        if(!active||disposed)return;
        shafts.visible=dust.visible=quality>0;
        shafts.material.uniforms.qualityGain.value=quality>1?1.08:1;
        dust.material.uniforms.qualityGain.value=quality>1?1.12:1;
    }
    function update(deltaTime=0) {
        if(disposed||!active)return;
        elapsed+=clampDelta(deltaTime);
        if(elapsed===lastAppliedTime)return;
        lastAppliedTime=elapsed;
        shafts.material.uniforms.atmosphereTime.value=elapsed;
        dust.material.uniforms.atmosphereTime.value=elapsed;
        // Slow breathing is deliberately small; there is no strobe or flash.
        for(let index=0;index<lights.length;index++) {
            const pulse=practicalLightPulse(PRACTICAL_LIGHTS[index],elapsed);
            lights[index].intensity=PRACTICAL_LIGHTS[index].pointIntensity*pulse;
            shafts.material.uniforms.lightPulses.value.setComponent(index,pulse);
            dust.material.uniforms.lightPulses.value.setComponent(index,pulse);
            bars.setColorAt(index,animatedColour.copy(lensColours[index]).multiplyScalar(pulse));
        }
        bars.instanceColor.needsUpdate=true;
    }
    function dispose() {
        if(disposed)return;disposed=true;group.removeFromParent();
        for(const material of materials)material.dispose();
        for(const geometry of geometries)geometry.dispose();
        for(const light of lights)light.dispose();
        housings?.dispose();bars?.dispose();
        group.clear();
    }
    setQuality(1);update(0);
    return {group,update,setQuality,dispose,get diagnostics(){return {active,elapsed:+elapsed.toFixed(4),quality,
        fixtures:active?PRACTICAL_LIGHTS.length:0,shaftRibbons:shafts?.geometry.instanceCount||0,
        dustMotes:dust?.geometry.getAttribute('position').count||0,visibleGeometryBatches:active&&!disposed?(quality>0?4:2):0,
        meshLights:lights.length,disposed};}};
}
