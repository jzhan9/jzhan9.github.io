import * as THREE from 'three';

function cloud(context,x,y,scale,colour) {
    context.save();context.translate(x,y);context.scale(scale,scale);
    context.beginPath();
    context.moveTo(-54,23);
    context.bezierCurveTo(-87,20,-82,-21,-53,-25);
    context.bezierCurveTo(-55,-57,-11,-71,8,-41);
    context.bezierCurveTo(34,-58,65,-36,61,-13);
    context.bezierCurveTo(91,-13,93,26,61,28);
    context.lineTo(-54,28);context.closePath();
    context.fillStyle=colour;context.fill();
    context.lineWidth=4;context.strokeStyle='#353044';context.stroke();
    context.restore();
}

function lightning(context,x,y,scale) {
    context.save();context.translate(x,y);context.scale(scale,scale);
    context.beginPath();context.moveTo(2,-16);context.lineTo(-16,13);
    context.lineTo(-2,11);context.lineTo(-10,38);context.lineTo(21,0);
    context.lineTo(7,2);context.lineTo(16,-16);context.closePath();
    context.fillStyle='#e4d2a0';context.fill();
    context.lineWidth=3;context.strokeStyle='#55495d';context.stroke();context.restore();
}

/** Vector-painted reaction: three slashes and storm doodles, with no written dialogue. */
export function drawSakuraEmotionBubble(canvas) {
    canvas.width=640;canvas.height=384;
    const context=canvas.getContext('2d');
    if(!context)throw new Error('The reaction bubble needs a 2D canvas.');
    context.clearRect(0,0,640,384);
    context.save();context.lineJoin='round';context.lineCap='round';
    const paper=context.createLinearGradient(0,32,0,322);
    paper.addColorStop(0,'#fffaf0');paper.addColorStop(1,'#d9d2e5');
    // A soft, outlined speech panel and a small tail pointing toward her head.
    context.beginPath();context.moveTo(116,39);
    context.bezierCurveTo(45,39,27,67,27,121);
    context.lineTo(27,232);context.bezierCurveTo(27,282,53,309,106,309);
    context.lineTo(181,309);context.quadraticCurveTo(174,334,148,352);
    context.quadraticCurveTo(206,350,230,309);
    context.lineTo(529,309);context.bezierCurveTo(584,309,610,280,610,230);
    context.lineTo(610,118);context.bezierCurveTo(610,65,584,39,526,39);
    context.closePath();
    context.shadowColor='#09071480';context.shadowBlur=16;context.shadowOffsetY=7;
    context.fillStyle=paper;context.fill();context.shadowColor='transparent';
    context.lineWidth=9;context.strokeStyle='#403346';context.stroke();
    // The fine inner highlight keeps it readable in the dark scene.
    context.beginPath();context.moveTo(98,58);context.lineTo(532,58);
    context.bezierCurveTo(567,58,588,79,588,105);
    context.lineWidth=4;context.strokeStyle='#fffdf7c7';context.stroke();

    cloud(context,165,121,.75,'#77728e');
    cloud(context,468,119,.91,'#5e596f');
    lightning(context,165,151,.72);lightning(context,477,154,.78);
    // Three hand-drawn forward slashes, deliberately independent of fonts.
    context.lineWidth=13;context.strokeStyle='#695276';
    for(const x of [260,313,366]) {
        context.beginPath();context.moveTo(x-14,240);context.lineTo(x+16,169);context.stroke();
    }
    // Small gloomy rain marks, rather than words or platform-dependent emoji.
    context.strokeStyle='#9790a9';context.lineWidth=5;
    for(const [x,y] of [[105,200],[204,213],[426,219],[526,203]]) {
        context.beginPath();context.moveTo(x,y);context.lineTo(x-5,y+17);context.stroke();
    }
    context.restore();
    return canvas;
}

/** Persistent found reaction, displayed as a readable world-anchored UI bubble. */
export function createSakuraEmotionBubble(scene,height=1.65,{canvasFactory=()=>document.createElement('canvas')}={}) {
    const canvas=drawSakuraEmotionBubble(canvasFactory());
    const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
    texture.minFilter=THREE.LinearFilter;texture.magFilter=THREE.LinearFilter;
    const material=new THREE.SpriteMaterial({map:texture,color:0xffffff,transparent:true,
        depthTest:false,depthWrite:false,toneMapped:false,opacity:.97});
    const sprite=new THREE.Sprite(material);sprite.name='sakura-disappointment-bubble';
    sprite.renderOrder=1000;sprite.frustumCulled=false;
    const group=new THREE.Group();group.name='sakura-found-reaction';group.renderOrder=0;
    group.add(sprite);group.visible=false;scene?.add(group);
    const safeHeight=Number.isFinite(height)?height:1.65;
    let active=false,elapsed=0,disposed=false,screenBounds=null;
    const width=1.12,aspect=640/384;
    function place() {
        const pop=.86+.14*(1-Math.exp(-elapsed*14));
        sprite.position.set(.18,safeHeight+.55+Math.sin(elapsed*2.1)*.035,0);
        sprite.scale.set(width*pop,width/aspect*pop,1);
        material.rotation=-.035+Math.sin(elapsed*1.4)*.012;
    }
    function show() {if(disposed)return;active=true;elapsed=0;place();group.visible=true;}
    function hide() {active=false;group.visible=false;screenBounds=null;}
    function reset() {hide();elapsed=0;place();}
    function clampToViewport(camera,viewport) {
        const width=Number(viewport?.width),height=Number(viewport?.height);
        if(!camera?.isCamera||!(width>0)||!(height>0))return;
        camera.updateMatrixWorld();group.updateMatrixWorld(true);
        const centre=sprite.getWorldPosition(new THREE.Vector3());
        const depth=-centre.clone().applyMatrix4(camera.matrixWorldInverse).z;
        if(depth<=Math.max(.001,camera.near)){group.visible=false;return;}
        const margin=Math.min(12,width*.04,height*.04);
        const topInset=THREE.MathUtils.clamp(Number(viewport.topInset)||0,0,Math.max(0,height-margin*2-32));
        const availableWidth=width-margin*2,availableHeight=height-topInset-margin*2;
        const projection=camera.projectionMatrix.elements,divisor=camera.isPerspectiveCamera?depth:1;
        const pixelsPerWorldX=Math.abs(projection[0])*width/(2*divisor);
        const pixelsPerWorldY=Math.abs(projection[5])*height/(2*divisor);
        const worldScale=sprite.getWorldScale(new THREE.Vector3());
        const cosine=Math.abs(Math.cos(material.rotation)),sine=Math.abs(Math.sin(material.rotation));
        let halfX=pixelsPerWorldX*(cosine*Math.abs(worldScale.x)+sine*Math.abs(worldScale.y))/2;
        let halfY=pixelsPerWorldY*(sine*Math.abs(worldScale.x)+cosine*Math.abs(worldScale.y))/2;
        // A very short camera distance must not turn this into a full-screen panel.
        const shrink=Math.min(1,Math.min(240,availableWidth)/(halfX*2),Math.min(150,availableHeight)/(halfY*2));
        sprite.scale.multiplyScalar(shrink);halfX*=shrink;halfY*=shrink;
        const projected=centre.clone().project(camera);
        const naturalX=(projected.x+1)*width/2,naturalY=(1-projected.y)*height/2;
        const x=THREE.MathUtils.clamp(naturalX,margin+halfX,width-margin-halfX);
        const y=THREE.MathUtils.clamp(naturalY,topInset+margin+halfY,height-margin-halfY);
        // Unproject at the same depth: it continues to float with Sakura rather
        // than sticking to a fixed screen coordinate when the camera moves.
        const clampedWorld=new THREE.Vector3(x/width*2-1,1-y/height*2,projected.z).unproject(camera);
        sprite.position.copy(group.worldToLocal(clampedWorld));
        screenBounds={left:x-halfX,right:x+halfX,top:y-halfY,bottom:y+halfY,
            depth,clamped:Math.abs(x-naturalX)>.01||Math.abs(y-naturalY)>.01,scale:shrink};
    }
    function update({position,deltaTime=0,visible=true,paused=false,camera,viewport}={}) {
        if(disposed)return;
        if(position?.isVector3)group.position.copy(position);
        else if(Array.isArray(position)&&position.length>=3&&position.slice(0,3).every(Number.isFinite))group.position.fromArray(position);
        group.visible=active&&Boolean(visible);
        if(group.visible&&!paused&&Number.isFinite(deltaTime))elapsed+=Math.min(.1,Math.max(0,deltaTime));
        place();
        screenBounds=null;
        if(group.visible)clampToViewport(camera,viewport);
    }
    function diagnostics() {
        return {active,visible:group.visible,elapsed:+elapsed.toFixed(4),content:'/// and storm clouds',
            anchor:group.position.toArray(),offset:sprite.position.toArray(),screenBounds};
    }
    function dispose() {
        if(disposed)return;disposed=true;active=false;group.visible=false;
        group.removeFromParent();material.dispose();texture.dispose();
    }
    place();
    return {group,sprite,show,hide,reset,update,diagnostics,dispose};
}
