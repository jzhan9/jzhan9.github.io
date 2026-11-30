import * as THREE from 'three';

const CLIP_ALIASES={
    idle:['idle','standing','stand'],
    walk:['walk','walking'],
    run:['run','running','sprint'],
    scared:['scared','frightened','startle'],
    shocked:['shocked','surprised','surprise'],
    jump:['jump_loop','jumping','jump','jump_fwd'],
    jump_start:['jump_start','jumpstart'],
    jump_falling:['jump_falling','falling'],
    jump_end:['jump_end','landing'],
    talk:['cycle_talking','talking','talk']
};
const normalName=name=>String(name).toLowerCase().split('|').at(-1).replace(/[^a-z0-9]+/g,'');
const wrapAngle=angle=>Math.atan2(Math.sin(angle),Math.cos(angle));

function findClip(clips,role,config) {
    const requested=config.animations?.[role];
    const names=[...(Array.isArray(requested)?requested:requested?[requested]:[]),...(CLIP_ALIASES[role]||[])];
    for(const name of names) {
        const clip=clips.find(clip=>normalName(clip.name)===normalName(name));
        if(clip)return clip;
    }
    return null;
}

function createContactShadow() {
    const material=new THREE.ShaderMaterial({
        transparent:true,depthWrite:false,depthTest:true,side:THREE.DoubleSide,toneMapped:false,
        uniforms:{opacity:{value:.26}},
        vertexShader:`varying vec2 shadowUV;
            void main(){shadowUV=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
        fragmentShader:`varying vec2 shadowUV;uniform float opacity;
            void main(){vec2 p=(shadowUV-.5)*2.0;float a=exp(-dot(p,p)*3.7)*opacity;
                if(a<.003)discard;gl_FragColor=vec4(.012,.018,.025,a);}`
    });
    const mesh=new THREE.Mesh(new THREE.PlaneGeometry(.88,.64),material);
    mesh.name='animated-character-contact-shadow';mesh.rotation.x=-Math.PI/2;
    mesh.position.y=.023;mesh.renderOrder=-65;
    return mesh;
}

function copyToStandard(source) {
    if(source.isMeshStandardMaterial)return source.clone();
    // Unlit/toon source materials still need to respond to the plant's light.
    return new THREE.MeshStandardMaterial({
        name:source.name,color:source.color?.clone()||new THREE.Color(0xffffff),
        map:source.map||null,alphaMap:source.alphaMap||null,
        normalMap:source.normalMap||null,normalScale:source.normalScale?.clone()||new THREE.Vector2(1,1),
        roughnessMap:source.roughnessMap||null,roughness:source.roughness??.78,
        metalnessMap:source.metalnessMap||null,metalness:source.metalness??0,
        emissive:source.emissive?.clone()||new THREE.Color(0),emissiveMap:source.emissiveMap||null,
        emissiveIntensity:source.emissiveIntensity??1,
        transparent:source.transparent,opacity:source.opacity,alphaTest:source.alphaTest,
        side:source.side,vertexColors:source.vertexColors
    });
}

/**
 * Standard mesh materials must draw after the splat colour (-100) and the
 * transparent, depth-only scene proxy (-90). Putting opaque materials in
 * Three's opaque queue would let later splats paint over the character.
 */
function configureCharacterMaterials(root) {
    const clones=new Map();
    root.traverse(child=>{
        if(!child.isMesh)return;
        const prepare=source=>{
            if(!source)return source;
            if(clones.has(source))return clones.get(source);
            const material=copyToStandard(source);
            const alphaBlend=Boolean(source.transparent && source.alphaTest<.5);
            material.transparent=true;material.depthTest=true;
            material.depthWrite=!alphaBlend;
            material.blending=alphaBlend?THREE.NormalBlending:THREE.NoBlending;
            if(!alphaBlend)material.forceSinglePass=true;
            material.alphaTest=alphaBlend?Math.max(source.alphaTest,.025):source.alphaTest;
            material.toneMapped=true;
            material.envMapIntensity=Math.min(material.envMapIntensity??1,.6);
            material.emissiveIntensity=Math.min(material.emissiveIntensity??1,.20);
            material.needsUpdate=true;
            clones.set(source,material);return material;
        };
        child.material=Array.isArray(child.material)?child.material.map(prepare):prepare(child.material);
        child.renderOrder=(Array.isArray(child.material)?child.material:[child.material]).some(material=>material?.blending===THREE.NormalBlending)?-79:-80;
        child.castShadow=false;child.receiveShadow=false;
        if(child.isSkinnedMesh)child.frustumCulled=false;
    });
    return clones;
}

/** Create a runtime actor from a loaded, feet-at-origin, Y-up/-Z-forward GLTF. */
export function createAnimatedCharacter({gltf,config={},scene}) {
    if(!gltf?.scene?.isObject3D)throw new Error('The animated character has no scene root.');
    const clips=gltf.animations||[],resolved={};
    for(const role of Object.keys(CLIP_ALIASES))resolved[role]=findClip(clips,role,config);
    if(!resolved.idle)throw new Error(`${config.id||'Character'} needs a prepared idle animation.`);
    if(config.id==='new_man' && !resolved.walk)throw new Error('New Man needs a working walk animation.');
    const frame=new THREE.Group();frame.name=`${config.id||'character'}-placement`;
    const mesh=new THREE.Group();mesh.name='animated-character-visual';frame.add(mesh);
    mesh.rotation.y=config.visual_yaw||0;
    if(Array.isArray(config.visual_offset))mesh.position.fromArray(config.visual_offset);
    mesh.scale.setScalar(config.visual_scale||1);
    mesh.add(gltf.scene);frame.visible=false;scene?.add(frame);
    const sourceMaterials=new Set(),geometries=new Set(),textures=new Set(),skeletons=new Set(),morphMeshes=[];
    gltf.scene.traverse(child=>{
        if(child.isMesh) {
            if(child.geometry)geometries.add(child.geometry);
            if(child.skeleton)skeletons.add(child.skeleton);
            if(child.morphTargetInfluences?.length)morphMeshes.push(child);
            for(const material of Array.isArray(child.material)?child.material:[child.material])if(material)sourceMaterials.add(material);
        }
    });
    for(const material of sourceMaterials)for(const value of Object.values(material))if(value?.isTexture)textures.add(value);
    const materials=configureCharacterMaterials(gltf.scene);
    const contactShadow=createContactShadow();frame.add(contactShadow);
    const mixer=new THREE.AnimationMixer(gltf.scene),actions=new Map();
    const bones=[];
    gltf.scene.traverse(child=>{if(child.isBone)bones.push(child);});
    const sampleBones=[];
    for(const pattern of [/hip|pelvis/i,/spine|chest/i,/thigh|upleg|leg/i,/arm/i,/head/i,/jaw|lip|mouth/i,/eye|brow/i]) {
        for(const bone of bones.filter(bone=>pattern.test(bone.name)).slice(0,2))if(!sampleBones.includes(bone))sampleBones.push(bone);
    }
    if(!sampleBones.length)sampleBones.push(...bones.slice(0,12));
    const previousBones=new Map();
    let currentAction=null,currentState='idle',floorId=config.floor_id||'plant_2f',talking=false;
    let scared=false,restartScared=false;
    let shocked=false,restartShocked=false;
    let activeVisible=false,contactGrounded=true,lastGroundY=frame.position.y,boneMotion=0,morphMotion=0,disposed=false;
    let facingInitialized=false,facingTarget=0,facingAngularSpeed=0;
    let facingInputYaw=0,facingYaw=0,facingDesired=0,facingInputAge=Infinity;
    let facingInputDirection=0,facingRapidRemaining=0;
    const previousMorphs=new Map();
    const walkSpeed=config.walk_speed||2.1,runSpeed=config.run_speed||3.8;
    const fadeDuration=config.crossfade_seconds??.18;
    function actionFor(clip) {
        if(!actions.has(clip))actions.set(clip,mixer.clipAction(clip));
        return actions.get(clip);
    }
    function transition(state,clip,{hold=false,once=false,restart=false}={}) {
        const action=actionFor(clip);
        if(action!==currentAction || restart) {
            action.reset();action.enabled=true;action.clampWhenFinished=once;
            action.setLoop(once?THREE.LoopOnce:THREE.LoopRepeat,once?1:Infinity);
            action.setEffectiveWeight(1);action.setEffectiveTimeScale(1);action.play();
            if(currentAction && currentAction!==action)currentAction.crossFadeTo(action,fadeDuration,false);
            currentAction=action;
        }
        currentState=state;
        // LoopOnce pauses itself on its final pose. Repeated scared updates
        // must leave that cower held instead of restarting/unpausing the clip.
        currentAction.paused=hold || (once && currentAction.paused && currentAction.time>=clip.duration);
        if(hold)currentAction.time=Math.min(config.airborne_pose_time??.1,Math.max(0,clip.duration-.001));
    }
    transition('idle',resolved.idle);mixer.update(0);
    function setVisible(flag) {activeVisible=Boolean(flag);frame.visible=activeVisible;contactShadow.visible=activeVisible&&contactGrounded;}
    function setFloor(id) {
        floorId=id;contactShadow.material.uniforms.opacity.value=id==='plant_rooftop'?.21:.27;
        lastGroundY=frame.position.y;
        facingInitialized=false;facingAngularSpeed=0;
    }
    /** Keep rapid input turns in their requested winding, rather than repeatedly
     * choosing the shortest route from a lagging visual body. Physics/camera yaw
     * remain untouched. A short catch-up burst keeps quick quarter-turns responsive;
     * release and deliberate reversals discard obsolete turns.
     */
    function updateFacing({yaw,deltaTime=0,speed=0,moving=speed>.035,sprinting=false,paused=false,snap=false}={}) {
        if(disposed || !Number.isFinite(yaw))return;
        facingTarget=wrapAngle(yaw);
        if(snap || !facingInitialized) {
            frame.rotation.y=facingTarget;facingInitialized=true;facingAngularSpeed=0;
            facingInputYaw=facingYaw=facingDesired=facingTarget;
            facingInputAge=Infinity;facingInputDirection=0;facingRapidRemaining=0;
            frame.updateMatrixWorld(true);return;
        }
        const dt=Number.isFinite(deltaTime)?THREE.MathUtils.clamp(deltaTime,0,.1):0;
        facingAngularSpeed=0;
        if(paused || !activeVisible){
            facingInputYaw=facingTarget;facingDesired=facingYaw+wrapAngle(facingTarget-facingYaw);
            facingInputAge=Infinity;facingInputDirection=0;facingRapidRemaining=0;return;
        }
        let inputTurn=wrapAngle(facingTarget-facingInputYaw);
        // An exact half-turn has two equally short routes; retain established
        // input winding instead of letting floating-point +/-PI pick a reversal.
        if(Math.abs(Math.abs(inputTurn)-Math.PI)<1e-5&&facingInputDirection)inputTurn=Math.PI*facingInputDirection;
        if(Math.abs(inputTurn)>1e-5){
            const direction=Math.sign(inputTurn);
            if(facingInputAge<.18)facingRapidRemaining=.18;
            if(facingInputDirection&&direction!==facingInputDirection)
                facingDesired=facingYaw+wrapAngle(facingTarget-facingYaw);
            else facingDesired+=inputTurn;
            facingInputDirection=direction;facingInputAge=0;facingInputYaw=facingTarget;
            // Dropping complete obsolete revolutions preserves the exact latest
            // orientation and avoids an arbitrarily long spin backlog.
            while(facingDesired-facingYaw>Math.PI*2)facingDesired-=Math.PI*2;
            while(facingDesired-facingYaw< -Math.PI*2)facingDesired+=Math.PI*2;
        } else {
            facingInputAge+=dt;
            if(!moving){facingDesired=facingYaw+wrapAngle(facingTarget-facingYaw);facingInputDirection=0;}
        }
        if(!dt)return;
        const running=sprinting && speed>walkSpeed*1.05;
        const configuredRate=config[running?'run_turn_rate':'turn_rate'];
        const configuredResponse=config[running?'run_turn_response':'turn_response'];
        const baseRate=Number.isFinite(configuredRate)&&configuredRate>0?configuredRate:32;
        const maxRate=baseRate*(facingRapidRemaining>0?2:1);
        const response=Number.isFinite(configuredResponse)&&configuredResponse>0?configuredResponse:48;
        const error=facingDesired-facingYaw,distance=Math.abs(error);
        const boundary=maxRate/response;
        let remaining;
        if(distance>boundary) {
            const linearTime=(distance-boundary)/maxRate;
            remaining=dt<=linearTime?distance-maxRate*dt:boundary*Math.exp(-response*(dt-linearTime));
        } else remaining=distance*Math.exp(-response*dt);
        const turn=remaining<.0005?error:Math.sign(error)*(distance-remaining);
        facingYaw+=turn;frame.rotation.y=wrapAngle(facingYaw);
        facingRapidRemaining=Math.max(0,facingRapidRemaining-dt);
        facingAngularSpeed=turn/dt;frame.updateMatrixWorld(true);
    }
    function measureBoneMotion() {
        boneMotion=0;morphMotion=0;
        for(const bone of sampleBones) {
            const previous=previousBones.get(bone);
            if(previous) {
                const q=bone.quaternion,p=previous.quaternion;
                const delta=(q.x-p.x)**2+(q.y-p.y)**2+(q.z-p.z)**2+(q.w-p.w)**2;
                const flipped=(q.x+p.x)**2+(q.y+p.y)**2+(q.z+p.z)**2+(q.w+p.w)**2;
                boneMotion+=bone.position.distanceTo(previous.position)+Math.min(delta,flipped);
            }
            previousBones.set(bone,{position:bone.position.clone(),quaternion:bone.quaternion.clone()});
        }
        for(const mesh of morphMeshes) {
            const previous=previousMorphs.get(mesh);
            if(previous)mesh.morphTargetInfluences.forEach((weight,index)=>{morphMotion+=Math.abs(weight-previous[index]);});
            previousMorphs.set(mesh,mesh.morphTargetInfluences.slice());
        }
    }
    function updateAnimation({deltaTime=0,speed,moving,sprinting=false,grounded=true,airborne=false,
        verticalVelocity=0,paused=false,talking:nextTalking,scared:nextScared,shocked:nextShocked,visible}={}) {
        if(disposed)return;
        if(visible!==undefined)setVisible(visible);
        if(nextTalking!==undefined)talking=Boolean(nextTalking);
        if(nextScared!==undefined) {
            const next=Boolean(nextScared);
            if(next && !scared)restartScared=true;
            if(!next)restartScared=false;
            scared=next;
        }
        if(nextShocked!==undefined){
            const next=Boolean(nextShocked);
            if(next&&!shocked)restartShocked=true;
            if(!next)restartShocked=false;
            shocked=next;
        }
        if(grounded)lastGroundY=frame.position.y;
        contactShadow.position.y=lastGroundY-frame.position.y+.023;
        contactGrounded=grounded && !airborne;
        contactShadow.visible=activeVisible && contactGrounded;
        if(paused || !activeVisible){boneMotion=0;morphMotion=0;return;}
        const dt=Number.isFinite(deltaTime)?Math.min(.5,Math.max(0,deltaTime)):0;
        const actualSpeed=Number.isFinite(speed)?Math.max(0,speed):moving?walkSpeed:0;
        const isMoving=moving!==false && actualSpeed>.035;
        if(shocked&&resolved.shocked){
            scared=false;restartScared=false;
            transition('shocked',resolved.shocked,{once:true,restart:restartShocked});
            restartShocked=false;
        } else if(talking && resolved.talk) {
            scared=false;restartScared=false;
            transition('talk',resolved.talk);
        }
        else if(airborne || !grounded) {
            const jumpClip=verticalVelocity<-.1?(resolved.jump_falling||resolved.jump):resolved.jump;
            transition('jump',jumpClip||resolved.idle,{hold:!jumpClip});
        } else if(scared && resolved.scared) {
            transition('scared',resolved.scared,{once:true,restart:restartScared});
            restartScared=false;
        } else if(isMoving && resolved.walk) {
            const running=sprinting && actualSpeed>walkSpeed*1.05;
            const clip=running && resolved.run?resolved.run:resolved.walk;
            transition(running?'run':'walk',clip);
            const cycle=config[running?'run_cycle_seconds':'walk_cycle_seconds'];
            const baseline=cycle>0?(running?runSpeed:walkSpeed):clip===resolved.run?runSpeed:walkSpeed;
            const cadence=cycle>0?clip.duration/cycle:config.locomotion_time_scale??1;
            const targetSpeed=THREE.MathUtils.clamp(actualSpeed/baseline*cadence,.15,6);
            const smooth=1-Math.exp(-14*dt);
            currentAction.timeScale=THREE.MathUtils.lerp(currentAction.timeScale,targetSpeed,smooth);
        } else transition('idle',resolved.idle);
        mixer.update(dt);frame.updateMatrixWorld(true);measureBoneMotion();
    }
    function resetAnimation() {
        talking=false;scared=false;restartScared=false;shocked=false;restartShocked=false;mixer.stopAllAction();currentAction=null;
        transition('idle',resolved.idle);mixer.update(0);boneMotion=0;morphMotion=0;previousBones.clear();previousMorphs.clear();
    }
    function startTalking() {talking=true;scared=false;restartScared=false;shocked=false;restartShocked=false;if(resolved.talk)transition('talk',resolved.talk);}
    function diagnostics() {
        return {kind:'mesh',visible:activeVisible,floor:floorId,state:currentState,
            facing:{yaw:+frame.rotation.y.toFixed(5),targetYaw:+facingTarget.toFixed(5),
                error:+wrapAngle(facingTarget-frame.rotation.y).toFixed(5),angularSpeed:+facingAngularSpeed.toFixed(4),
                pendingTurn:+(facingDesired-facingYaw).toFixed(5),inputDirection:facingInputDirection,
                rapid:facingRapidRemaining>0},
            contactShadowVisible:contactShadow.visible,
            clip:currentAction?.getClip().name??null,clipTime:+(currentAction?.time||0).toFixed(4),
            mixerTime:+mixer.time.toFixed(4),timeScale:+(currentAction?.timeScale||0).toFixed(3),
            talking,scared,scaredFinished:currentState==='scared' && currentAction?.paused===true && currentAction.time>=currentAction.getClip().duration,
            shocked,shockedFinished:currentState==='shocked'&&currentAction?.paused===true&&currentAction.time>=currentAction.getClip().duration,
            boneCount:bones.length,boneMotion:+boneMotion.toFixed(6),morphMotion:+morphMotion.toFixed(6),
            boneSample:(currentState==='talk'?[...sampleBones].sort((a,b)=>Number(/jaw|lip|mouth/i.test(b.name))-Number(/jaw|lip|mouth/i.test(a.name))):sampleBones).slice(0,8).map(bone=>({name:bone.name,
                position:bone.position.toArray().map(n=>+n.toFixed(5)),
                quaternion:bone.quaternion.toArray().map(n=>+n.toFixed(5))})),
            morphSample:morphMeshes.slice(0,2).map(mesh=>({name:mesh.name,weights:mesh.morphTargetInfluences.slice(0,8).map(n=>+n.toFixed(4))})),
            clips:clips.map(clip=>({name:clip.name,duration:+clip.duration.toFixed(3)})),
            weights:[...actions.values()].map(action=>({clip:action.getClip().name,
                weight:+action.getEffectiveWeight().toFixed(3),time:+action.time.toFixed(4)})),
            texturedMaterials:[...materials.values()].filter(material=>material.map).length,
            materialCount:materials.size,
            runFallback:!resolved.run?'faster walk':null,
            jumpFallback:!resolved.jump?'held idle pose during the controller hop':null};
    }
    function dispose() {
        if(disposed)return;disposed=true;
        mixer.stopAllAction();mixer.uncacheRoot(gltf.scene);frame.removeFromParent();
        for(const material of materials.values())material.dispose();
        for(const material of sourceMaterials)material.dispose();
        for(const texture of textures)texture.dispose();
        for(const geometry of geometries)geometry.dispose();
        for(const skeleton of skeletons)skeleton.dispose();
        contactShadow.geometry.dispose();contactShadow.material.dispose();
    }
    setFloor(floorId);
    return {kind:'mesh',frame,mesh,calibration:config,mixer,clips,contactShadow,
        setVisible,setFloor,updateFacing,updateAnimation,startTalking,resetAnimation,diagnostics,dispose,
        syncPlacement:()=>frame.updateMatrixWorld(true),object:{setVisible}};
}

export function animatedCharacterURL(config,origin) {
    const path=config.entry_path;
    if(!path)throw new Error('The animated character asset path is missing.');
    const url=new URL(path.replace(/^\//,''),`${origin}/`);
    if(config.asset_version!==undefined && config.asset_version!==null && config.asset_version!=='') {
        url.searchParams.set('v',String(config.asset_version));
    }
    return url.href;
}

export async function loadAnimatedCharacter({config,scene,onProgress=()=>{}}) {
    const url=animatedCharacterURL(config,location.origin);
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const loader=new GLTFLoader();
    const gltf=await loader.loadAsync(url,event=>{if(event.total)onProgress(event.loaded/event.total);});
    return createAnimatedCharacter({gltf,config,scene});
}
