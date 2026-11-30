import {Vector3} from 'three';
import {buildEscapeGraph,planEscapeRoute} from './SakuraEscapeGraph.js';

const DOWN=new Vector3(0,-1,0);
const finitePoint=p=>p && [p.x,p.y,p.z].every(Number.isFinite);
const asPoint=value=>Array.isArray(value)?new Vector3(...value):value?.clone?.();
const horizontal=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);

function distanceToSegment(point,a,b) {
    const dx=b.x-a.x,dz=b.z-a.z,length=dx*dx+dz*dz;
    const t=length?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.z-a.z)*dz)/length)):0;
    return {distance:Math.hypot(point.x-a.x-dx*t,point.z-a.z-dz*t),height:a.y+(b.y-a.y)*t};
}

/**
 * A small, conservative retreat, not a second player controller. Recorded safe
 * routes bound the search area; real SDK rays/capsules still approve each short
 * segment. Approved segments interpolate smoothly between collision decisions.
 * Missing collision tiles, route boundaries and drops stop her in place.
 */
export class SakuraFlee {
    constructor({navigation={},speed=3.4}={}) {
        this.navigation=navigation;
        this.speed=Math.max(.1,Math.min(3.7,Number.isFinite(speed)?speed:3.4));
        this.radius=.20;this.height=1.65;this.skin=.015;
        this.noticeDistance=5;this.calmDistance=7;this.catchDistance=1.55;
        this.roamRadius=8;this.routeMargin=2;
        // Faster flight still samples at <=3.5 cm to avoid skipping a thin
        // obstacle or unsupported strip between approved positions.
        this.planSeconds=Math.min(.05,.035/this.speed);
        this._segments=new Map();this._graphs=new Map();this._anchor=null;this._floorId=null;
        this._fleeing=false;this._yaw=0;this._plan=null;this._world=null;
        this._turnSide=1;this._retryDelay=0;
        this._lastRejections={};this._worldQueries=0;this._lastObstacle=null;
        this._escapeRoute=null;this._escapeIndex=0;this._escapeRetry=0;this._escapeReason='not planned';
        this._motion={speed:0,moving:false,yaw:0,fleeing:false,blocked:false,reason:'waiting'};
    }

    reset({floor,position,yaw=0}={}) {
        this._floorId=typeof floor==='string'?floor:floor?.id;
        this._anchor=asPoint(position)||null;this._yaw=Number.isFinite(yaw)?yaw:0;
        this._fleeing=false;this._plan=null;this._world=null;this._retryDelay=0;this._turnSide=1;
        this._lastRejections={};this._worldQueries=0;this._lastObstacle=null;
        this._escapeRoute=null;this._escapeIndex=0;this._escapeRetry=0;this._escapeReason='not planned';
        this._motion={speed:0,moving:false,yaw:this._yaw,fleeing:false,blocked:false,reason:'waiting'};
    }

    _routes(floor) {
        if(this._segments.has(floor.id))return this._segments.get(floor.id);
        const segments=[];
        for(const entry of Object.values(this.navigation[floor.id]?.points||{})) {
            if(entry.reachable===false)continue;
            const raw=[floor.spawn,...(entry.route||[]),entry.position].filter(p=>Array.isArray(p)&&p.length>=3&&p.slice(0,3).every(Number.isFinite));
            for(let i=1;i<raw.length;i++)segments.push([new Vector3(...raw[i-1]),new Vector3(...raw[i])]);
        }
        this._segments.set(floor.id,segments);return segments;
    }

    _areaReason(point,floor) {
        // A multi-aisle escape can leave the original hiding-place radius, but
        // never the recorded corridor envelope or the live support/collision checks.
        if(!this._graph(floor)&&horizontal(point,this._anchor)>this.roamRadius)return 'roam limit';
        if(!this._routes(floor).some(([a,b])=>{
            const near=distanceToSegment(point,a,b);
            return near.distance<=this.routeMargin && Math.abs(point.y-near.height)<.45;
        }))return 'outside navigation';
        for(const zone of floor.transitions||[]) {
            const [x,,z]=zone.center;
            const margin=this.radius+.30;
            if(zone.half_size) {
                if(Math.abs(point.x-x)<=zone.half_size[0]+margin && Math.abs(point.z-z)<=zone.half_size[2]+margin)return 'floor transition';
            } else if(Math.hypot(point.x-x,point.z-z)<=(zone.radius??.8)+margin)return 'floor transition';
        }
        return null;
    }

    _graph(floor) {
        if(!this._graphs.has(floor.id))this._graphs.set(floor.id,buildEscapeGraph(this.navigation[floor.id],floor));
        return this._graphs.get(floor.id);
    }

    _connectorClear(position,target,world,floor) {
        const direction=target.clone().sub(position).setY(0),length=direction.length();
        if(length<.01)return true;
        direction.normalize();let probe=position.clone();
        for(let travelled=0;travelled<length-.04;travelled+=this.speed*this.planSeconds){
            const approved=this._approve(probe,direction,world,floor);
            if(!approved)return false;
            probe=approved;
        }
        return true;
    }

    _escapeDirection(position,playerPosition,world,floor) {
        const graph=this._graph(floor);
        if(!graph)return null;
        while(this._escapeRoute&&this._escapeIndex<this._escapeRoute.points.length&&
            horizontal(position,this._escapeRoute.points[this._escapeIndex])<.065)this._escapeIndex++;
        if(this._escapeRoute&&this._escapeIndex>=this._escapeRoute.points.length){
            this._escapeRoute=null;this._escapeRetry=0;this._escapeReason='route end';
        }
        if(!this._escapeRoute&&this._escapeRetry<=0){
            this._escapeRoute=planEscapeRoute({graph,position,playerPosition,catchDistance:this.catchDistance,
                canConnect:target=>this._connectorClear(position,target,world,floor)});
            this._escapeIndex=0;this._escapeRetry=.75;
            this._escapeReason=this._escapeRoute?'following aisle route':'no safe aisle connector';
        }
        const target=this._escapeRoute?.points[this._escapeIndex];
        return target?target.clone().sub(position).setY(0).normalize():null;
    }

    _reject(reason) {
        this._lastRejections[reason]=(this._lastRejections[reason]||0)+1;
        return null;
    }

    _ground(world,point,referenceY) {
        this._worldQueries++;
        const hit=world.intersectsRayFromOriginExt({origin:point.clone().setY(referenceY+.26),direction:DOWN,maxDistance:.48});
        if(!finitePoint(hit?.point) || hit.point.y>referenceY+.18 || hit.point.y<referenceY-.20)return null;
        if(hit.normal && (!Number.isFinite(hit.normal.y)||Math.abs(hit.normal.y)<.65))return null;
        return hit.point.y;
    }

    _approve(position,direction,world,floor) {
        const candidate=position.clone().addScaledVector(direction,this.speed*this.planSeconds);
        const areaReason=this._areaReason(candidate,floor);
        if(areaReason)return this._reject(areaReason);
        const y=this._ground(world,candidate,position.y);
        if(y===null)return this._reject('no centre support');
        // Check centre plus leading and both side feet. The wider navigation
        // envelope permits useful retreats beyond recorded endpoints; these
        // live probes still prevent stepping off a roof or over a scan hole.
        const side=new Vector3(-direction.z,0,direction.x);
        const footprint=[['leading',direction],['left',side],['right',side.clone().negate()]];
        let highest=y;
        for(const [name,offset] of footprint){
            const support=this._ground(world,candidate.clone().addScaledVector(offset,this.radius*.85),position.y);
            if(support===null)return this._reject(`no ${name} support`);
            highest=Math.max(highest,support);
        }
        candidate.y=highest+this.skin;
        const unresolved=candidate.clone();let collided=false,clear=false;
        // Match the player's iterative contact resolution, with tighter NPC
        // bounds: rough floor triangles may lift/slide her a few centimetres,
        // but a wall cannot depenetrate her into a teleport or an unsupported gap.
        for(let attempt=0;attempt<7;attempt++){
            this._worldQueries++;
            const hit=world.intersectsCapsule({start:candidate.clone().add(new Vector3(0,this.radius,0)),
                end:candidate.clone().add(new Vector3(0,this.height-this.radius,0)),radius:this.radius,noDelta:false});
            if(!hit?.hit){clear=true;break;}
            this._lastObstacle=finitePoint(hit.delta)?{x:hit.delta.x,y:hit.delta.y,z:hit.delta.z}:null;
            if(!finitePoint(hit.delta))return this._reject('capsule obstacle');
            const delta=new Vector3(hit.delta.x,hit.delta.y,hit.delta.z);
            if(delta.lengthSq()<1e-12){clear=true;break;}
            collided=true;candidate.add(delta);
            if(horizontal(candidate,unresolved)>.045||Math.abs(candidate.y-unresolved.y)>.16)
                return this._reject('capsule obstacle');
        }
        if(!clear)return this._reject('capsule obstacle');
        const progress=horizontal(candidate,position),maximumStep=this.speed*this.planSeconds;
        if(progress>maximumStep+.00001||progress<maximumStep*.08||candidate.y-position.y>.24||candidate.y<position.y-.20)
            return this._reject('capsule obstacle');
        const resolvedAreaReason=this._areaReason(candidate,floor);
        if(resolvedAreaReason)return this._reject(resolvedAreaReason);
        if(collided){
            // Corrections can move the footprint sideways. Recheck the exact
            // resolved location, rather than trusting the original support.
            const centre=this._ground(world,candidate,position.y);
            if(centre===null)return this._reject('no centre support after slide');
            let supported=centre;
            for(const [name,offset] of footprint){
                const support=this._ground(world,candidate.clone().addScaledVector(offset,this.radius*.85),position.y);
                if(support===null)return this._reject(`no ${name} support after slide`);
                supported=Math.max(supported,support);
            }
            candidate.y=Math.max(candidate.y,supported+this.skin);
            if(candidate.y-position.y>.24)return this._reject('capsule obstacle');
        }
        return candidate;
    }

    _stop(reason,blocked=false) {
        this._plan=null;
        this._motion={speed:0,moving:false,yaw:this._yaw,fleeing:this._fleeing,blocked,reason};
        return this._motion;
    }

    update({deltaTime=0,position,playerPosition,world,floor,enabled=false}={}) {
        const dt=Number.isFinite(deltaTime)?Math.min(.1,Math.max(0,deltaTime)):0;
        if(!enabled || !dt)return this._stop('paused');
        if(!finitePoint(position)||!finitePoint(playerPosition)||!this._anchor||floor?.id!==this._floorId)return this._stop('different floor');
        const distance=horizontal(position,playerPosition);
        if(distance<=this.catchDistance){this._fleeing=false;return this._stop('caught');}
        if(distance>this.calmDistance){this._fleeing=false;return this._stop('safe distance');}
        if(distance<=this.noticeDistance)this._fleeing=true;
        if(!this._fleeing)return this._stop('waiting');
        try {
            if(!world?.hasCollision?.() || !world.intersectsCapsule || !world.intersectsRayFromOriginExt)return this._stop('collision loading',true);
            if(this._world!==world){this._plan=null;this._retryDelay=0;this._world=world;}
            this._escapeRetry=Math.max(0,this._escapeRetry-dt);
            if(this._retryDelay>0){this._retryDelay-=dt;return this._stop('blocked',true);}
            const before=position.clone();
            let remaining=dt,blocked=false;
            const maximumSegments=Math.ceil(dt/this.planSeconds)+1;
            for(let step=0;remaining>1e-7 && step<maximumSegments;step++) {
                if(!this._plan) {
                    this._lastRejections={};this._worldQueries=0;this._lastObstacle=null;
                    const away=position.clone().sub(playerPosition).setY(0).normalize();
                    const escape=this._escapeDirection(position,playerPosition,world,floor);
                    const heading=escape||away,candidates=[heading];
                    // Try straight away first; alternating side steps let her
                    // follow a desk/corridor edge without choosing toward you.
                    for(const angle of (escape?[30,-30,60,-60,85,-85,90,-90]:[60,-60,85,-85,90,-90]).map(degrees=>this._turnSide*degrees*Math.PI/180)) {
                        candidates.push(new Vector3(heading.x*Math.cos(angle)-heading.z*Math.sin(angle),0,
                            heading.x*Math.sin(angle)+heading.z*Math.cos(angle)));
                    }
                    let approved=null;
                    for(const direction of candidates) {
                        const candidate=this._approve(position,direction,world,floor);
                        if(candidate && (escape?horizontal(candidate,playerPosition)>this.catchDistance+.03:
                            horizontal(candidate,playerPosition)>=horizontal(position,playerPosition)-.00001)){approved=candidate;break;}
                    }
                    if(!approved){
                        this._turnSide*=-1;this._retryDelay=.10;blocked=true;
                        if(escape){this._escapeRoute=null;this._escapeIndex=0;this._escapeRetry=0;this._escapeReason='route blocked; replanning';}
                        break;
                    }
                    this._plan={end:approved,time:this.planSeconds};
                }
                const consume=Math.min(remaining,this._plan.time);
                position.lerp(this._plan.end,consume/this._plan.time);
                this._plan.time-=consume;remaining-=consume;
                if(this._plan.time<1e-7)this._plan=null;
            }
            const travelled=horizontal(position,before);
            if(travelled>1e-6)this._yaw=Math.atan2(-(position.x-before.x),-(position.z-before.z));
            this._motion={speed:travelled/dt,moving:travelled>1e-6,yaw:this._yaw,
                fleeing:this._fleeing,blocked,reason:travelled>1e-6?'retreating':blocked?'blocked':'waiting'};
            return this._motion;
        } catch(error) {
            this._motion=this._stop('collision unavailable',true);
            return this._motion;
        }
    }

    diagnostics() {
        return {...this._motion,floor:this._floorId,pace:this.speed,noticeDistance:this.noticeDistance,
            calmDistance:this.calmDistance,catchDistance:this.catchDistance,roamRadius:this.roamRadius,
            safeRouteMargin:this.routeMargin,lastRejections:{...this._lastRejections},
            escapeMode:Boolean(this._graphs.get(this._floorId)),escapeReason:this._escapeReason,
            escapeTarget:this._escapeRoute?.points[this._escapeIndex]?.toArray()??null,
            escapeGoal:this._escapeRoute?.points.at(-1)?.toArray()??null,
            escapeRemaining:this._escapeRoute?this._escapeRoute.points.length-this._escapeIndex:0,
            escapeLength:this._escapeRoute?.length??0,
            lastDecisionWorldQueries:this._worldQueries,lastObstacleDelta:this._lastObstacle};
    }
}
