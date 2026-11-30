import * as THREE from 'three';
import { readJSON, LCCRender } from './AssetLoader.js';
import { loadAnimatedCharacter } from './AnimatedCharacter.js';
import { createCharacterSceneLighting } from './CharacterSceneLighting.js';
import { resolveCharacterPlaytest } from './CharacterPlaytestSetup.js';
import { resolveCatchPlaytest } from './CatchPlaytestSetup.js';
import { resolveRepairPlaytest } from './PrintingRoomRepairs.js';
import { PlayerController } from './PlayerController.js';
import { FloorManager } from './FloorManager.js';
import { selectGameFloors } from './GameFloors.js';
import { TransitionGate, chooseHidingPlace, transitionToward } from './SearchRules.js';
import { createStairMarkers } from './StairMarkers.js';
import { createSakuraGlow } from './SakuraGlow.js';
import { SakuraFlee } from './SakuraFlee.js';
import { SakuraReaction } from './SakuraReaction.js';
import { createSakuraEmotionBubble } from './SakuraEmotionBubble.js';
import { SakuraCatchCinematic } from './SakuraCatchCinematic.js';
import { FramePerformance, FramePacer } from './FrameTiming.js';
import { AdaptiveRenderBudget } from './AdaptiveRenderBudget.js';
import { GpuFrameTimer } from './GpuFrameTimer.js';
import { loadSettings, normalizeSettings } from './GameSettings.js';
import { createSettingsPanel } from './SettingsPanel.js';
import { formatKeyCode } from './Controls.js';
import { applyGraphicsQuality } from './RenderQuality.js';

const ids = ['game','overlay','panel-title','panel-copy','loading','primary','load-message',
    'progress-fill','timer','hint','pause','hint-message','interaction','objective',
    'diagnostics','debug-state','floor-label','hints-panel','hint-copy','hint-close',
    'stairs-message','mouse-status','fps-meter','stamina-panel','stamina-bar','stamina-fill','stamina-state'];
const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
const query = new URLSearchParams(location.search);
const debug = query.has('debug');
ui.diagnostics.hidden = !debug;
if (debug && query.has('checks')) ui.diagnostics.open = true;

let settings = loadSettings();
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
let qualityInfo = applyGraphicsQuality({renderer,level:settings.graphics});
renderer.setClearColor(0x02050a);
renderer.info.autoReset = false;
renderer.domElement.setAttribute('aria-label', 'Printing plant and characters');
renderer.domElement.tabIndex = 0;
ui.game.prepend(renderer.domElement);
const scene = new THREE.Scene();
const characterLights=createCharacterSceneLighting(scene);
const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, .04, 650);
const catchCinematic=new SakuraCatchCinematic({camera});
const framePerformance = new FramePerformance();
const framePacer = new FramePacer(settings.fpsLimit);
const renderBudget = new AdaptiveRenderBudget({targetFps:settings.fpsLimit});
const gpuTimer = new GpuFrameTimer(renderer.getContext());
let previousRenderAt=null;

let state = 'loading', elapsed = 0, lastHUD = 0, floorId, target, previousTarget;
let controller, manager, floors, initialFloor, newMan, sakura, glow, markers;
let actorsReady = false, floorLoaded = false, autoStart = false, pendingArrival;
let canTalk = false, goalDistance = Infinity, scanHidden = false;
let transitionError = null;
let checkingRoutes = false;
let settingsPanel, resumeAfterSettings = false;
let lastInteractionCheck = 0;
let characterMotion={speed:0,distance:0};
const turnTrace=[];
let characterPlaytest=null;
let sakuraFlee;
let sakuraMotion={speed:0,moving:false,fleeing:false};
const sakuraReaction=new SakuraReaction({duration:.3});
let sakuraScared=false,emotionBubble;
let emotionTopInset=170;
let catchFacingYaw=0;
const goalPosition = new THREE.Vector3();
const gate = new TransitionGate(2);

function timeLabel(seconds) {
    return `${Math.floor(seconds/60).toString().padStart(2,'0')}:${Math.floor(seconds%60).toString().padStart(2,'0')}`;
}
function currentFloor() { return manager?.floor(floorId); }
function inCatchView(){return ['cutscene','cutscene_paused','won'].includes(state);}
function setActorVisible(actor, visible) {
    if (!actor) return;
    actor.setVisible(visible);
}
function panel(title, copy, action, loading = false) {
    ui.overlay.hidden = false;
    ui['panel-title'].textContent = title;
    ui['panel-copy'].textContent = copy;
    ui.loading.hidden = !loading;
    ui.primary.hidden = loading;
    ui.primary.disabled = loading;
    ui.primary.textContent = action || 'Loading…';
}
function fail(error) {
    console.error(error);
    state = 'error'; transitionError = error.message;
    if (controller) { controller.enabled = false; controller.stop(); controller.releaseMouse(); }
    ui.overlay.classList.remove('travel');
    ui.game.classList.remove('cinematic');
    panel('We couldn’t load this area.', error.message, 'Try again');
}
function pauseGame() {
    if (!['playing','cutscene'].includes(state)) return;
    state = state==='cutscene'?'cutscene_paused':'paused';
    controller.enabled = false;
    controller.stop(); controller.releaseMouse();
    ui.interaction.hidden = true;
    ui['hints-panel'].hidden = true;
    panel('Take a moment.', 'Your search is paused. Continue when you’re ready.', 'Continue exploring');
    ui.primary.focus({preventScroll:true});
}
function resumeGame(capture = true) {
    if(state==='cutscene_paused'){
        state='cutscene';ui.overlay.hidden=true;controller.enabled=false;controller.stop();return;
    }
    state = 'playing';
    controller.enabled = true; controller.stop();
    ui.overlay.hidden = true;
    ui.overlay.classList.remove('travel');
    ui.overlay.classList.remove('victory');
    renderer.domElement.focus({preventScroll:true});
    if (capture) controller.captureMouse();
}
function updateControlLabels() {
    const keys = settings.keybinds;
    const labels = [
        `${[keys.forward,keys.left,keys.backward,keys.right].map(formatKeyCode).join(' ')}  move`,
        'Mouse: look', `${formatKeyCode(keys.freeCursor)}  free cursor`,
        `${formatKeyCode(keys.jump)}  small jump`, `${formatKeyCode(keys.run)}  run`,
        `${formatKeyCode(keys.interact)}  interact`
    ];
    const help = document.querySelector('.help');
    help.replaceChildren(...labels.map(label=>{
        const span=document.createElement('span'); span.textContent=label; return span;
    }));
    ui.interaction.querySelector('kbd').textContent = formatKeyCode(keys.interact);
    ui.pause.textContent = `Pause · ${formatKeyCode(keys.pause)}`;
}
function readyCopy() {
    return `Sakura is hiding on the printing floor. Follow her golden glow through the aisles. She’ll slip away when you approach, so catch up and press ${formatKeyCode(settings.keybinds.interact)}.`;
}
function applySettings(next) {
    const previous=settings;
    settings=normalizeSettings(next);
    controller?.setControls(settings);
    if(settings.fpsLimit!==previous.fpsLimit || settings.graphics!==previous.graphics) {
        renderBudget.reset({targetFps:settings.fpsLimit});
        gpuTimer.reset();previousRenderAt=null;
    }
    qualityInfo=manager ? manager.setGraphicsLevel(settings.graphics,renderBudget.snapshot)
        : applyGraphicsQuality({renderer,level:settings.graphics,adaptive:renderBudget.snapshot});
    if(settings.fpsLimit!==previous.fpsLimit || settings.graphics!==previous.graphics) {
        framePacer.setLimit(settings.fpsLimit); framePerformance.reset();
    }
    updateControlLabels();
    if(state==='ready')ui['panel-copy'].textContent=readyCopy();
    updateHUD();
}
settingsPanel=createSettingsPanel({settings,onChange:applySettings,
    onOpen:()=>{
        resumeAfterSettings=['playing','cutscene'].includes(state);
        pauseGame();
        if(controller){controller.enabled=false;controller.stop();controller.releaseMouse();}
        updateHUD();
    },
    onClose:()=>{
        if(resumeAfterSettings && ['paused','cutscene_paused'].includes(state))resumeGame();
        resumeAfterSettings=false;
        updateHUD();
    }
});
updateControlLabels();
function clearView() {
    const world = manager?.active?.collisionWorld||manager?.active?.object;
    if (!world?.intersectsRayFromOriginExt) return false;
    const origin = controller.position.clone().add(new THREE.Vector3(0,1.1,0));
    const direction = goalPosition.clone().add(new THREE.Vector3(0,1,0)).sub(origin);
    const distance = direction.length();
    if (distance < .1) return true;
    try {
        const hit = world.intersectsRayFromOriginExt({origin,direction:direction.normalize(),maxDistance:distance});
        return !hit?.point || origin.distanceTo(new THREE.Vector3(hit.point.x,hit.point.y,hit.point.z)) >= distance-.25;
    } catch (_) { return false; }
}
function interact() {
    if (state !== 'playing' || !canTalk || !clearView()) return;
    state='cutscene';canTalk=false;
    catchFacingYaw=Math.atan2(goalPosition.x-controller.position.x,goalPosition.z-controller.position.z);
    catchCinematic.start({position:goalPosition,yaw:catchFacingYaw,world:manager.active.collisionWorld,playerPosition:controller.position});
    emotionBubble?.hide();ui.overlay.hidden=true;ui.game.classList.add('cinematic');
    controller.enabled = false; controller.stop(); controller.releaseMouse();
    ui.interaction.hidden = true;
    ui['hints-panel'].hidden = true;
    ui.objective.textContent = 'You found Sakura.';
}
function finishCatch(){
    state='won';ui.game.classList.remove('cinematic');
    emotionTopInset=Math.ceil(document.querySelector('.hud').getBoundingClientRect().bottom+14);
    emotionBubble?.show();
    ui.overlay.classList.add('victory');
    panel('You found Sakura!', `“You caught me.” You found her on the ${target.floorLabel.toLowerCase()} in ${timeLabel(elapsed)}.`, 'Search again');
    ui.primary.focus({preventScroll:true});
}
function chooseTarget() {
    previousTarget = target || previousTarget;
    target = chooseHidingPlace(floors, previousTarget);
    if (debug && query.has('targetFloor')) {
        const requested = floors.find(floor => floor.id === query.get('targetFloor'));
        if (requested?.hiding_spots.length) target = { floorId: requested.id, floorLabel: requested.label, ...requested.hiding_spots[0] };
    }
    if(characterPlaytest?.targetSpot){
        const floor=floors.find(floor=>floor.id===characterPlaytest.floorId);
        target={floorId:floor.id,floorLabel:floor.label,...floor.hiding_spots.find(spot=>spot.id===characterPlaytest.targetSpot)};
    }
    goalPosition.fromArray(target.position);
    sakuraReaction.reset();sakuraScared=false;emotionBubble?.reset();
    sakuraFlee?.reset({floor:target.floorId,position:goalPosition,yaw:target.yaw||0});
    if (sakura) {
        sakura.resetAnimation();
        sakura.frame.position.copy(goalPosition);
        sakura.frame.rotation.y = target.yaw || 0;
        sakura.syncPlacement();
    }
}
function showHint() {
    if (state !== 'playing') return;
    ui['hints-panel'].hidden = !ui['hints-panel'].hidden;
    updateHint();
}
function updateHint() {
    if (!target || !manager) return;
    if (target.floorId === floorId) {
        ui['hint-copy'].textContent = `Sakura is on this floor, around ${Math.max(1,Math.round(goalDistance))} metres away. Look around ${target.label.toLowerCase()} and follow her glow — she may be moving.`;
    } else {
        const route = transitionToward(floors, floorId, target.floorId);
        ui['hint-copy'].textContent = `Sakura is on the ${target.floorLabel.toLowerCase()}. ${route ? `Follow the cyan “${route.label}” marker and walk into the marked area.` : 'Follow the stair markers to reach her floor.'}`;
    }
}

async function enterFloor(id, arrival, yaw, {automatic = false} = {}) {
    catchCinematic.reset({restore:true});ui.game.classList.remove('cinematic');
    state = automatic ? 'travelling' : 'loading';
    floorLoaded = false; canTalk = false; scanHidden = false;
    autoStart = automatic;
    pendingArrival = arrival;
    renderBudget.reset({targetFps:settings.fpsLimit});
    gpuTimer.reset();previousRenderAt=null;
    controller.enabled = false; controller.stop(); controller.setWorld(null);
    // Keep the same canvas while the active scan prepares for another search.
    controller.teleport(arrival,yaw);
    newMan?.updateFacing({yaw,deltaTime:0,snap:true});
    turnTrace.length=0;
    gate.reset();
    setActorVisible(newMan,false); setActorVisible(sakura,false);
    glow?.setVisible(false);
    emotionBubble?.hide();
    markers?.dispose(); markers = null;
    ui['hints-panel'].hidden = true;
    ui.interaction.hidden = true;
    ui.overlay.classList.toggle('travel',automatic);
    ui.overlay.classList.remove('victory');
    const destination = manager.floor(id);
    panel(automatic ? destination.label : 'Someone is waiting.', automatic
        ? (floors.length===1?'Preparing a new search through the printing floor…':'Following the stairs to the next area…')
        : `Search the plant for Sakura’s golden glow. Hold ${formatKeyCode(settings.keybinds.freeCursor)} for the cursor, and use ${formatKeyCode(settings.keybinds.jump)} for a small jump.`, '', true);
    ui['progress-fill'].style.width = '0%';
    ui['load-message'].textContent = `Loading ${destination.label.toLowerCase()}…`;
    await manager.load(id, percent => {
        ui['progress-fill'].style.width = `${Math.round(percent*100)}%`;
        ui['load-message'].textContent = `${destination.label} · ${Math.round(percent*100)}%`;
    },renderBudget.snapshot);
    floorId = id;
    qualityInfo=manager.setGraphicsLevel(settings.graphics);
    controller.setWorld(manager.active.collisionWorld);
    controller.teleport(arrival,yaw);
    markers = createStairMarkers(scene,destination);
    newMan?.setFloor(id); sakura?.setFloor(id);
    floorLoaded = true;
    ui['floor-label'].textContent = `TONICHI · ${destination.label.toUpperCase()}`;
    const previewURL = new URL('/preview/index.html',location.origin);
    previewURL.searchParams.set('data',new URL('/'+manager.active.asset.entry_path,location.origin).href);
    document.getElementById('scene-preview-link').href = previewURL.href;
    ui['load-message'].textContent = 'Preparing the nearby floor…';
}
function prepareReady() {
    if (settingsPanel.isOpen || !['loading','travelling'].includes(state) || !actorsReady || !floorLoaded || !manager.supportReady(pendingArrival)) return;
    setActorVisible(newMan,true);
    setActorVisible(sakura,target.floorId===floorId);
    if (autoStart) resumeGame(false);
    else {
        state = 'ready';
        panel('Someone is waiting.', readyCopy(), 'Start exploring');
    }
}

ui.primary.addEventListener('click', () => {
    if (checkingRoutes || settingsPanel.isOpen) return;
    if (state === 'error') { location.reload(); return; }
    if (state === 'paused' || state === 'ready' || state==='cutscene_paused') { resumeGame(); return; }
    if (state === 'won') {
        elapsed = 0; canTalk = false; chooseTarget();
        controller.resetStamina();
        newMan.resetAnimation();
        ui.objective.textContent = 'Search the plant for Sakura’s golden glow.';
        controller.enabled = true; controller.captureMouse();
        const first = manager.floor(initialFloor);
        enterFloor(initialFloor,first.spawn,first.spawn_yaw||0,{automatic:true}).catch(fail);
    }
});
ui.pause.addEventListener('click',pauseGame);
ui.hint.addEventListener('click',showHint);
ui['hint-close'].addEventListener('click',()=>{ui['hints-panel'].hidden=true;});
window.addEventListener('keydown',event=>{
    if (!settingsPanel.isOpen && (event.key==='Escape'||event.code==='Escape')&&!event.repeat) pauseGame();
});
window.addEventListener('keyup',event=>{
    if (!settingsPanel.isOpen && (event.key==='Escape'||event.code==='Escape')) pauseGame();
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseGame();});
window.addEventListener('blur',pauseGame);
window.addEventListener('resize',()=>{
    camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
    qualityInfo=manager ? manager.setAdaptiveQuality(renderBudget.snapshot)
        :applyGraphicsQuality({renderer,level:settings.graphics,adaptive:renderBudget.snapshot});
    emotionTopInset=Math.ceil(document.querySelector('.hud').getBoundingClientRect().bottom+14);
});
document.getElementById('toggle-world').addEventListener('click',event=>{
    scanHidden=!scanHidden;
    manager.active?.object.setVisible(!scanHidden);
    if(manager.active)manager.active.occlusion.group.visible=!scanHidden;
    event.target.textContent=scanHidden?'Show scan':'Hide scan for check';
});
document.getElementById('run-route-check').addEventListener('click',async event=>{
    if (!debug || checkingRoutes || !floorLoaded || !manager.supportReady(currentFloor().spawn)) return;
    checkingRoutes = true;
    pauseGame();
    controller.enabled = false; controller.stop(); controller.releaseMouse();
    const output = document.getElementById('route-results');
    output.hidden = false;
    event.target.disabled = true;
    try {
        const { runFloorRouteChecks } = await import('./RoutePlaytest.js');
        const results = await runFloorRouteChecks({controller,manager,floors,onProgress:progress=>{output.textContent=progress.message;}});
        output.textContent = JSON.stringify(results,null,2);
    } catch(error) {
        output.textContent = JSON.stringify({error:error.message});
    } finally {
        checkingRoutes = false;
        event.target.disabled = false;
    }
});

function orderSplats(root,order) {
    root?.traverse(child=>{
        if(child.isGroup)child.renderOrder=0;
        if(!child.isMesh)return;
        child.renderOrder=order;
        for(const material of Array.isArray(child.material)?child.material:[child.material])if(material)material.depthTest=true;
    });
}
function updateHUD() {
    ui.timer.textContent=timeLabel(elapsed);
    const stamina=controller?.status.stamina??100;
    const exhausted=Boolean(controller?.status.staminaExhausted);
    ui['stamina-panel'].hidden=!['playing','paused'].includes(state);
    ui['stamina-panel'].classList.toggle('exhausted',exhausted);
    ui['stamina-panel'].classList.toggle('low',stamina<25);
    ui['stamina-fill'].style.transform=`scaleX(${stamina/100})`;
    ui['stamina-bar'].setAttribute('aria-valuenow',String(Math.round(stamina)));
    ui['stamina-bar'].setAttribute('aria-valuetext',`${Math.round(stamina)} percent${exhausted?', recovering':''}`);
    ui['stamina-state'].textContent=exhausted?'Recovering':controller?.status.sprinting?'Sprinting':stamina>=99.5?'Ready':`${Math.round(stamina)}%`;
    ui['stamina-panel'].title=`Hold ${formatKeyCode(settings.keybinds.run)} to sprint. Stamina refills after a short rest.`;
    const actualFPS=framePerformance.snapshot.fps;
    const fpsPaused=settingsPanel?.isOpen||['ready','paused','cutscene_paused'].includes(state);
    ui['fps-meter'].textContent=fpsPaused?'Paused':actualFPS?`${Math.round(actualFPS)} FPS`:'— FPS';
    ui['fps-meter'].title=state==='playing'?`Actual FPS · limit ${settings.fpsLimit} · ${qualityInfo.label}`
        :state==='won'?'Conversation view'
        :'Rendering slows while paused to save graphics work.';
    ui.interaction.hidden=!canTalk||state!=='playing';
    ui.hint.disabled=state!=='playing';ui.pause.disabled=!['playing','cutscene'].includes(state);
    const free=state!=='playing'||controller?.status.freeCursor;
    ui.game.classList.toggle('mouse-look',!free);
    ui.game.classList.toggle('cursor-free',Boolean(free));
    ui['mouse-status'].hidden=state!=='playing';
    const cursorKey=formatKeyCode(settings.keybinds.freeCursor);
    ui['mouse-status'].textContent=controller?.status.freeCursorHeld?`Cursor free · release ${cursorKey} to look`:`Mouse look · hold ${cursorKey} for cursor`;
    if(!ui['hints-panel'].hidden)updateHint();
    const nearby=state==='playing'?(currentFloor()?.transitions||[]).find(zone=>
        Math.hypot(controller.position.x-zone.center[0],controller.position.z-zone.center[2])<3.0&&Math.abs(controller.position.y-zone.center[1])<1.2):null;
    ui['stairs-message'].hidden=!nearby;
    if(nearby)ui['stairs-message'].textContent=`${nearby.label} · walk into the cyan ring`;
    if(debug&&controller)ui['debug-state'].textContent=JSON.stringify({
        state,floor:floorId,targetFloor:target?.floorId,targetSpot:target?.id,
        player:controller.position.toArray().map(n=>+n.toFixed(3)),yaw:+controller.yaw.toFixed(3),
        cameraYaw:+controller.cameraYaw.toFixed(3),goalDistance:Number.isFinite(goalDistance)?+goalDistance.toFixed(3):null,
        canTalk,floorLoaded,actorsReady,gateArmed:gate.armed,
        characters:{new_man:newMan?.diagnostics(),sakura:sakura?.diagnostics()},
        characterMotion,
        turnTrace,
        playableFloors:floors?.map(floor=>floor.id),
        cinematic:catchCinematic.diagnostics(),
        sakuraMotion,sakuraPosition:goalPosition.toArray().map(n=>+n.toFixed(3)),sakuraFlee:sakuraFlee?.diagnostics(),
        sakuraReaction:sakuraReaction.diagnostics(),sakuraScared,sakuraEmotion:emotionBubble?.diagnostics(),
        characterPlaytest,
        characterLighting:characterLights.diagnostics,
        atmosphere:{floor:floorId,materials:manager?.active?.atmosphere?.patchedMaterials,
            shadowPockets:manager?.active?.mist?.zones.length,mistWisps:manager?.active?.mist?.mesh.geometry.instanceCount,
            mistPockets:manager?.active?.mist?.pockets?.length,practicals:manager?.active?.industrial?.diagnostics},
        scanCleanup:{enabled:manager?.active?.atmosphere?.cleanup.enabled,
            materials:manager?.active?.atmosphere?.cleanupMaterials,
            exclusions:manager?.active?.atmosphere?.cleanup.exclusions.length},
        sceneRepair:manager?.active?.repairCollision?.diagnostics(),
        performance:framePerformance.snapshot,
        runtimePerformance:{adaptive:renderBudget.snapshot,gpu:gpuTimer.snapshot,
            hidden:document.hidden,focused:document.hasFocus()},
        settings:{...settings,keybinds:{...settings.keybinds}},graphics:qualityInfo,
        renderLimit:framePacer.limit,settingsOpen:settingsPanel.isOpen,
        transitionError,...controller.status
    },null,2);
}

renderer.setAnimationLoop(()=>{
    const now=performance.now();
    const active=state==='playing'||state==='cutscene'||state==='loading'||state==='travelling'||checkingRoutes;
    const limit=document.hidden?2:state==='won'?Math.min(30,settings.fpsLimit):active?settings.fpsLimit:Math.min(15,settings.fpsLimit);
    if(framePacer.limit!==limit){framePacer.setLimit(limit);framePerformance.reset();}
    const dt=framePacer.take(now);
    if(dt===null)return;
    const renderInterval=previousRenderAt===null?null:now-previousRenderAt;
    previousRenderAt=now;
    renderer.info.reset();
    const positionBeforeUpdate=controller?.position.clone();
    if (!checkingRoutes && controller&&!inCatchView()) {
        const steps=Math.max(1,Math.ceil(dt/.05));
        for(let step=0;step<steps;step++)controller.update(dt/steps);
    }
    if(['cutscene','cutscene_paused'].includes(state)){
        const shot=catchCinematic.update({deltaTime:dt,paused:document.hidden||settingsPanel.isOpen||state==='cutscene_paused'});
        if(shot.finished&&state==='cutscene')finishCatch();
    }
    if(newMan&&controller){
        newMan.frame.position.copy(controller.position);
    }
    const visibleFloor=floorLoaded&&!['loading','travelling','error'].includes(state);
    const sakuraHere=Boolean(visibleFloor&&target?.floorId===floorId);
    const actualDistance=controller&&positionBeforeUpdate?Math.hypot(controller.position.x-positionBeforeUpdate.x,controller.position.z-positionBeforeUpdate.z):0;
    const actualSpeed=dt>0?actualDistance/dt:0;
    characterMotion={speed:+actualSpeed.toFixed(4),distance:+actualDistance.toFixed(5)};
    const animationPaused=document.hidden||settingsPanel.isOpen||!['playing','ready','cutscene','won'].includes(state);
    const newManVisible=Boolean(visibleFloor&&actorsReady&&!inCatchView());
    const facingBefore=newMan?.frame.rotation.y;
    newMan?.updateFacing({yaw:controller?.yaw,deltaTime:dt,speed:actualSpeed,moving:controller?.hasDirectionalInput,sprinting:controller?.status.sprinting,
        paused:animationPaused||state!=='playing'||controller?.status.freeCursor});
    if(debug&&newMan&&Number.isFinite(facingBefore)){
        const angleStep=Math.atan2(Math.sin(newMan.frame.rotation.y-facingBefore),Math.cos(newMan.frame.rotation.y-facingBefore));
        if(Math.abs(angleStep)>.0001){
            turnTrace.push({yaw:+newMan.frame.rotation.y.toFixed(4),target:+controller.yaw.toFixed(4),
                step:+angleStep.toFixed(5),deltaTime:+dt.toFixed(5)});
            if(turnTrace.length>24)turnTrace.shift();
        }
    }
    newMan?.syncPlacement();
    const sakuraEnabled=Boolean(sakuraHere&&actorsReady&&state==='playing'&&!document.hidden&&!settingsPanel.isOpen
        &&!checkingRoutes&&controller?.status.supportReady&&!controller.status.freeCursor);
    const distanceToSakura=controller?Math.hypot(controller.position.x-goalPosition.x,controller.position.z-goalPosition.z):Infinity;
    const reaction=sakuraReaction.update({deltaTime:dt,distance:distanceToSakura,enabled:sakuraEnabled});
    sakuraMotion=sakuraFlee?.update({deltaTime:dt,position:goalPosition,playerPosition:controller?.position,
        world:manager?.active?.collisionWorld,floor:currentFloor(),
        enabled:sakuraEnabled&&reaction.allowFlee})||{speed:0,moving:false};
    if(sakuraEnabled)sakuraScared=reaction.startled||(reaction.alerted&&!sakuraMotion.moving&&distanceToSakura<=7);
    else if(!['playing','paused'].includes(state))sakuraScared=false;
    if(sakura){
        sakura.frame.position.copy(goalPosition);
        const facingPlayer=controller&&((canTalk||sakuraScared)&&!sakuraMotion.moving);
        const desiredYaw=inCatchView()?catchFacingYaw:facingPlayer?Math.atan2(goalPosition.x-controller.position.x,goalPosition.z-controller.position.z):sakuraMotion.yaw;
        if(!animationPaused&&!(state==='playing'&&controller?.status.freeCursor)&&Number.isFinite(desiredYaw)){
            const turn=Math.atan2(Math.sin(desiredYaw-sakura.frame.rotation.y),Math.cos(desiredYaw-sakura.frame.rotation.y));
            sakura.frame.rotation.y+=turn*(1-Math.exp(-(sakuraMotion.moving?18:10)*dt));
        }
        sakura.syncPlacement();
    }
    newMan?.updateAnimation({deltaTime:dt,speed:actualSpeed,
        moving:state==='playing'&&!controller.status.freeCursor&&!controller.status.recovered&&actualSpeed>.035,
        sprinting:controller?.status.sprinting,grounded:state==='ready'||controller?.status.grounded,
        airborne:state!=='ready'&&controller?.status.airborne,verticalVelocity:controller?.verticalVelocity,
        paused:animationPaused,visible:newManVisible});
    sakura?.updateAnimation({deltaTime:dt,speed:sakuraMotion.speed,moving:sakuraMotion.moving,grounded:true,
        sprinting:sakuraMotion.moving,scared:sakuraScared,
        talking:false,shocked:inCatchView(),paused:animationPaused||(state==='playing'&&controller?.status.freeCursor),visible:sakuraHere});
    characterLights.update({playerPosition:controller?.position,goalPosition,
        sakuraVisible:sakuraHere,floorId,cinematic:inCatchView(),cameraPosition:camera.position});
    setActorVisible(newMan,newManVisible);setActorVisible(sakura,sakuraHere);
    glow?.update(goalPosition,dt);glow?.setVisible(sakuraHere&&!inCatchView());
    emotionBubble?.update({position:goalPosition,deltaTime:dt,visible:sakuraHere&&state==='won',paused:animationPaused,
        camera,viewport:{width:innerWidth,height:innerHeight,topInset:emotionTopInset}});
    markers?.update(camera);
    if(controller){
        goalDistance=target?.floorId===floorId?Math.hypot(controller.position.x-goalPosition.x,controller.position.z-goalPosition.z):Infinity;
        const near=sakuraHere&&goalDistance<1.8&&Math.abs(controller.position.y-goalPosition.y)<1;
        if(!near)canTalk=false;
        else if(now-lastInteractionCheck>=100){canTalk=clearView();lastInteractionCheck=now;}
        if(state==='playing'&&controller.status.supportReady){
            if(!controller.status.freeCursor)elapsed+=dt;
            const zone=gate.update(controller.position,currentFloor().transitions||[],dt);
            if(zone)enterFloor(zone.to,zone.arrival,zone.arrival_yaw||0,{automatic:true}).catch(fail);
        }
    }
    const simulationEnd=performance.now();
    gpuTimer.poll(now);
    gpuTimer.begin();
    LCCRender.update();
    const sdkEnd=performance.now();
    manager?.active?.atmosphere?.update(state==='playing'?dt:0);
    manager?.active?.mist?.update(state==='playing'?dt:0);
    manager?.active?.industrial?.update(state==='playing'?dt:0);
    orderSplats(manager?.active?.mesh,-100);
    renderer.render(scene,camera);
    gpuTimer.end();
    const renderEnd=performance.now();
    framePerformance.record(now,{simulationMs:simulationEnd-now,sdkMs:sdkEnd-simulationEnd,
        renderMs:renderEnd-sdkEnd,drawCalls:renderer.info.render.calls});
    const gpu=gpuTimer.snapshot;
    const budget=renderBudget.update(renderInterval,{active:['playing','cutscene'].includes(state)&&!checkingRoutes,
        loading:!floorLoaded||!actorsReady,hidden:document.hidden,focused:document.hasFocus(),
        targetFps:settings.fpsLimit,workMs:gpu.samples&&now-gpu.completedAtMs<1000?gpu.gpuMs:undefined});
    if(budget.changed&&manager)qualityInfo=manager.setAdaptiveQuality(budget);
    if(now-lastHUD>120){prepareReady();updateHUD();lastHUD=now;}
});

try {
    const [floorConfig,characterConfig,registry,navigationManifest,gameConfig]=await Promise.all([
        readJSON('/config/floors.json'),readJSON('/config/characters.json'),readJSON('/config/assets.json'),
        readJSON('/manifests/floor_links.json'),readJSON('/config/game.json')
    ]);
    ({floors,initialFloor}=selectGameFloors(floorConfig,gameConfig));
    sakuraFlee=new SakuraFlee({navigation:navigationManifest.navigation,speed:characterConfig.characters.sakura.run_speed});
    manager=new FloorManager({scene,camera,renderer,floors,assets:registry.assets,graphicsLevel:settings.graphics,
        scanCleanup:!(debug && query.get('cleanup')==='off')});
    characterPlaytest=floors.some(floor=>floor.transitions.length)?await resolveCharacterPlaytest({query,floors,readJSON}):null;
    characterPlaytest=resolveCatchPlaytest({query,floors,navigation:navigationManifest.navigation})||characterPlaytest;
    characterPlaytest=resolveRepairPlaytest({query,floors,navigation:navigationManifest.navigation})||characterPlaytest;
    floorId=characterPlaytest?.floorId||(debug&&floors.some(floor=>floor.id===query.get('floor'))?query.get('floor'):initialFloor);
    const first=manager.floor(floorId);
    const initialPosition=characterPlaytest?.position||first.spawn;
    const initialYaw=characterPlaytest?.yaw??(debug&&query.has('yaw')&&Number.isFinite(Number(query.get('yaw')))
        ?Math.max(-Math.PI,Math.min(Math.PI,Number(query.get('yaw')))):(first.spawn_yaw||0));
    controller=new PlayerController({camera,domElement:renderer.domElement,spawnPosition:initialPosition,
        onInteract:interact,onPause:()=>{if(!settingsPanel.isOpen)pauseGame();}});
    controller.setControls(settings);
    controller.setYaw(initialYaw);
    chooseTarget();
    const actorPromise=Promise.all([
        loadAnimatedCharacter({config:characterConfig.characters.new_man,scene}),
        loadAnimatedCharacter({config:characterConfig.characters.sakura,scene})
    ]).then(loaded=>{
        [newMan,sakura]=loaded;
        newMan.updateFacing({yaw:controller.yaw,deltaTime:0,snap:true});
        sakura.frame.position.copy(goalPosition);sakura.frame.rotation.y=target.yaw||0;sakura.syncPlacement();
        newMan.setFloor(floorId);sakura.setFloor(floorId);
        glow=createSakuraGlow(scene,characterConfig.characters.sakura.height);
        emotionBubble=createSakuraEmotionBubble(scene,characterConfig.characters.sakura.height);
        actorsReady=true;
    });
    await Promise.all([actorPromise,enterFloor(floorId,initialPosition,initialYaw)]);
} catch(error){fail(error);}
