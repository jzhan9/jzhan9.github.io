import * as THREE from 'three';

const finitePoint=p=>p&&[p.x,p.y,p.z].every(Number.isFinite);
const vector=value=>Array.isArray(value)?new THREE.Vector3(...value):value?.clone?.()||(finitePoint(value)?new THREE.Vector3(value.x,value.y,value.z):null);
const smoother=t=>{t=THREE.MathUtils.clamp(t,0,1);return t*t*t*(t*(t*6-15)+10);};
const roundPoint=point=>point.toArray().map(n=>+n.toFixed(4));

/** A brief, collision-planned push-in. The caller owns input and camera priority. */
export class SakuraCatchCinematic {
    constructor({camera,duration=3.2,dollyDuration=2.65}={}) {
        if(!camera?.isCamera)throw new Error('The catch cinematic needs a camera.');
        this.camera=camera;this.duration=Number.isFinite(duration)&&duration>.5?duration:3.2;
        this.dollyDuration=Math.min(this.duration,Number.isFinite(dollyDuration)&&dollyDuration>.3?dollyDuration:2.65);
        this.active=false;this.finished=false;this.elapsed=0;this._saved=null;
        this._path=[];this._lengths=[];this._world=null;this._face=new THREE.Vector3();
        this._from=new THREE.Vector3();this._to=new THREE.Vector3();
        this._queries=0;this._blocked=false;this._fallback=null;this._angle=0;this._distance=0;
    }

    _collisionReady() {
        try{return Boolean(this._world?.intersectsRayFromOriginExt&&this._world.hasCollision?.());}
        catch{return false;}
    }
    _ray(origin,target,padding=.09) {
        const delta=target.clone().sub(origin),distance=delta.length();
        if(distance<1e-7)return {distance:null,length:distance};
        try {
            this._queries++;
            const hit=this._world.intersectsRayFromOriginExt({origin:origin.clone(),direction:delta.divideScalar(distance),maxDistance:distance+padding});
            if(finitePoint(hit?.point))return {distance:origin.distanceTo(vector(hit.point)),length:distance};
            if(hit?.hit)return {distance:0,length:distance};
            return {distance:null,length:distance};
        } catch{return {distance:0,length:distance};}
    }
    _actorClear(a,b) {
        // Sakura is a skinned mesh, not part of the SDK collision world. A
        // behind-to-front shot must go around her rather than through her head.
        const segment=b.clone().sub(a),lengthSq=segment.lengthSq(),offset=this._face.clone().sub(a);
        const t=lengthSq?THREE.MathUtils.clamp(offset.dot(segment)/lengthSq,0,1):0;
        const closest=a.clone().addScaledVector(segment,t);
        if(closest.distanceToSquared(this._face)>=.48*.48)return true;
        const fromFace=a.clone().sub(this._face);
        return fromFace.lengthSq()<.48*.48&&fromFace.dot(segment)>=0&&b.distanceToSquared(this._face)>fromFace.lengthSq();
    }
    _clear(a,b,padding=.09,avoidActor=true) {
        if(avoidActor&&!this._actorClear(a,b))return false;
        const hit=this._ray(a,b,padding);
        return hit.distance===null||hit.distance>=hit.length+padding;
    }
    _route(nodes) {
        const edges=nodes.map(()=>[]);
        for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++) {
            if(!this._clear(nodes[i].point,nodes[j].point))continue;
            const distance=nodes[i].point.distanceTo(nodes[j].point);
            edges[i].push([j,distance]);edges[j].push([i,distance]);
        }
        const cost=nodes.map(()=>Infinity),previous=nodes.map(()=>-1),visited=new Set();cost[0]=0;
        for(let pass=0;pass<nodes.length;pass++) {
            let next=-1;
            for(let i=0;i<nodes.length;i++)if(!visited.has(i)&&(next<0||cost[i]<cost[next]))next=i;
            if(next<0||!Number.isFinite(cost[next]))break;
            visited.add(next);
            for(const [index,length] of edges[next])if(cost[next]+length<cost[index]){cost[index]=cost[next]+length;previous[index]=next;}
        }
        let chosen=-1,score=Infinity,bestAngle=Infinity;
        nodes.forEach((node,index)=>{
            if(!node.finish||!Number.isFinite(cost[index]))return;
            const angle=Math.abs(node.angle),candidate=cost[index];
            // Face readability wins over a shorter path to a side profile.
            if(angle<bestAngle-1e-7||(Math.abs(angle-bestAngle)<1e-7&&candidate<score)){
                bestAngle=angle;score=candidate;chosen=index;
            }
        });
        if(chosen<0)return null;
        this._angle=nodes[chosen].angle;
        const path=[];
        for(let i=chosen;i>=0;i=previous[i]){path.unshift(nodes[i].point.clone());if(i===0)break;}
        return path;
    }

    start({position,yaw=0,world,playerPosition}={}) {
        const feet=vector(position);
        if(!finitePoint(feet))throw new Error('The catch cinematic needs Sakura’s finite position.');
        yaw=Number.isFinite(yaw)?yaw:0;
        if(this._saved)this.reset({restore:true});
        const camera=this.camera;
        this._saved={position:camera.position.clone(),quaternion:camera.quaternion.clone(),up:camera.up.clone(),fov:camera.fov};
        this._from.copy(camera.position);this._world=world;
        this._face.copy(feet).add(new THREE.Vector3(0,1.51,.025).applyAxisAngle(new THREE.Vector3(0,1,0),yaw));
        this._queries=0;this._blocked=false;this._fallback=null;this._angle=0;
        this.elapsed=0;this.active=true;this.finished=false;
        const aspect=Number.isFinite(camera.aspect)&&camera.aspect>0?camera.aspect:1;
        // The shocked asset spans about .80m in its held arms-up pose (.88m
        // during the opening lift). Give normal portrait shots .90m of width.
        this._targetFOV=Math.min(38,this._saved.fov||52);
        this._distance=Math.max(1.30,.90/(2*Math.tan(THREE.MathUtils.degToRad(this._targetFOV/2))*aspect));
        const angles=[0,25,-25,45,-45,70,-70].map(n=>n*Math.PI/180);
        const nodes=[{point:this._from.clone()}];
        if(this._collisionReady()) {
            for(const angle of angles) {
                const forward=new THREE.Vector3(-Math.sin(yaw+angle),0,-Math.cos(yaw+angle));
                const near=this._face.clone().addScaledVector(forward,this._distance);near.y+=.025;
                if(this._clear(this._face,near,.13,false))nodes.push({point:near,finish:true,angle});
                // In narrow machine aisles the wider portrait framing can be
                // blocked while a tighter frontal face shot is still clear.
                if(Math.abs(angle)<=25*Math.PI/180+.0001)for(const distance of [1.10,.86]){
                    const close=this._face.clone().addScaledVector(forward,distance);close.y+=.025;
                    if(this._clear(this._face,close,.13,false))nodes.push({point:close,finish:true,angle});
                }
                const wide=this._face.clone().addScaledVector(forward,this._distance+.8);wide.y+=.08;
                if(this._clear(this._face,wide,.13,false))nodes.push({point:wide,angle});
            }
            const player=vector(playerPosition);
            if(finitePoint(player))nodes.push({point:player.add(new THREE.Vector3(0,1.35,0))});
            this._path=this._route(nodes)||[];
        } else this._path=[];
        if(this._path.length<2){
            this._fallback='stationary-safe-zoom';this._path=[this._from.clone(),this._from.clone()];
            this._targetFOV=Math.min(this._saved.fov||52,42);
        }
        this._to.copy(this._path.at(-1));this._lengths=[0];
        for(let i=1;i<this._path.length;i++)this._lengths.push(this._lengths[i-1]+this._path[i-1].distanceTo(this._path[i]));
        return this.diagnostics();
    }

    _pointAt(progress) {
        const length=this._lengths.at(-1),distance=progress*length;
        if(length<1e-7)return this._from.clone();
        let segment=1;
        while(segment<this._lengths.length-1&&this._lengths[segment]<distance)segment++;
        const start=this._lengths[segment-1],span=this._lengths[segment]-start;
        return this._path[segment-1].clone().lerp(this._path[segment],span>0?(distance-start)/span:1);
    }
    update({deltaTime=0,paused=false}={}) {
        if(!this.active||paused)return {active:this.active,finished:this.finished,progress:this.duration?this.elapsed/this.duration:1};
        const dt=Number.isFinite(deltaTime)?THREE.MathUtils.clamp(deltaTime,0,.1):0;
        this.elapsed=Math.min(this.duration,this.elapsed+dt);
        const move=smoother(this.elapsed/this.dollyDuration),desired=this._pointAt(move),camera=this.camera;
        if(!this._fallback&&desired.distanceToSquared(camera.position)>1e-12) {
            if(this._collisionReady()&&this._actorClear(camera.position,desired)) {
                const hit=this._ray(camera.position,desired,.10);
                if(hit.distance!==null&&hit.distance<hit.length+.10){
                    this._blocked=true;
                    const amount=Math.max(0,hit.distance-.10);
                    desired.copy(camera.position).addScaledVector(desired.clone().sub(camera.position).normalize(),Math.min(amount,hit.length));
                }
                camera.position.copy(desired);
            } else this._blocked=true;
        }
        const look=smoother(this.elapsed/.8);
        const matrix=new THREE.Matrix4().lookAt(camera.position,this._face,this._saved.up);
        const rotation=new THREE.Quaternion().setFromRotationMatrix(matrix);
        camera.quaternion.copy(this._saved.quaternion).slerp(rotation,look);
        if(Number.isFinite(camera.fov)){
            camera.fov=THREE.MathUtils.lerp(this._saved.fov,this._targetFOV,smoother((this.elapsed-.2)/(this.dollyDuration-.2)));
            camera.updateProjectionMatrix();
        }
        camera.updateMatrixWorld();
        if(this.elapsed>=this.duration){this.active=false;this.finished=true;}
        return {active:this.active,finished:this.finished,progress:this.elapsed/this.duration};
    }
    reset({restore=true}={}) {
        if(restore&&this._saved){
            this.camera.position.copy(this._saved.position);this.camera.quaternion.copy(this._saved.quaternion);this.camera.up.copy(this._saved.up);
            if(Number.isFinite(this._saved.fov)){this.camera.fov=this._saved.fov;this.camera.updateProjectionMatrix();}
            this.camera.updateMatrixWorld();
        }
        this.active=false;this.finished=false;this.elapsed=0;this._saved=null;this._path=[];this._lengths=[];
    }
    diagnostics() {
        return {active:this.active,finished:this.finished,elapsed:+this.elapsed.toFixed(3),progress:+(this.elapsed/this.duration).toFixed(4),
            phase:this.finished?'hold':this.elapsed<.8?'framing':this.elapsed<this.dollyDuration?'push-in':'hold',
            from:roundPoint(this._from),to:roundPoint(this._to),face:roundPoint(this._face),camera:roundPoint(this.camera.position),
            fov:+(this.camera.fov||0).toFixed(3),finishDistance:+this._to.distanceTo(this._face).toFixed(3),pathPoints:this._path.length,pathCollision:this._blocked,
            fallback:this._fallback,angleDegrees:+THREE.MathUtils.radToDeg(this._angle).toFixed(1),rayQueries:this._queries};
    }
}
