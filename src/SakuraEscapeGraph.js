import {Vector3} from 'three';

const horizontal=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const valid=p=>Array.isArray(p)&&p.length>=3&&p.slice(0,3).every(Number.isFinite);

export function segmentSeparation(point,a,b) {
    const dx=b.x-a.x,dz=b.z-a.z,length=dx*dx+dz*dz;
    const t=length?Math.max(0,Math.min(1,((point.x-a.x)*dx+(point.z-a.z)*dz)/length)):0;
    return Math.hypot(point.x-a.x-dx*t,point.z-a.z-dz*t);
}

/** Only the recorded hiding-place aisles form this graph. Stair/arrival routes
 * are deliberately excluded, even when their transition markers are hidden. */
export function buildEscapeGraph(navigation,floor) {
    const entries=Object.entries(navigation?.points||{}).filter(([id,entry])=>
        id.startsWith('hide_')&&entry.reachable!==false&&valid(entry.position)&&entry.route?.length);
    if(entries.length<2)return null;
    const nodes=[],byKey=new Map();
    function add(raw) {
        const key=raw.slice(0,3).map(n=>Math.round(n*10000)).join(',');
        if(!byKey.has(key)){byKey.set(key,nodes.length);nodes.push({position:new Vector3(...raw),neighbors:new Set()});}
        return byKey.get(key);
    }
    for(const [,entry] of entries) {
        const route=[floor.spawn,...entry.route,entry.position].filter(valid);
        let previous=null;
        for(const raw of route){
            if(previous===null){previous=add(raw);continue;}
            const from=nodes[previous].position,to=new Vector3(...raw);
            if(Math.abs(from.y-to.y)>=.45){previous=add(raw);continue;}
            // Dense source routes already contain their junctions. Subdivide
            // sparse straight records too, so a waypoint lying along another
            // recorded edge is usable without first returning to its root.
            const steps=Math.max(1,Math.ceil(horizontal(from,to)/.4));
            for(let step=1;step<=steps;step++){
                const next=add(from.clone().lerp(to,step/steps).toArray());
                if(previous!==next){nodes[previous].neighbors.add(next);nodes[next].neighbors.add(previous);}
                previous=next;
            }
        }
    }
    return nodes.length>2?{nodes}:null;
}

/** Choose a route by onward separation, not the next centimetre's distance.
 * Connectors are approved against live collisions by the caller. The graph
 * edges are recorded routes and are still collision-checked during travel. */
export function planEscapeRoute({graph,position,playerPosition,canConnect,catchDistance=1.55}) {
    if(!graph)return null;
    const {nodes}=graph,startSeparation=horizontal(position,playerPosition);
    const clearance=Math.min(startSeparation,catchDistance+.22);
    const candidates=nodes.map((node,id)=>({id,distance:horizontal(position,node.position),
        separation:horizontal(playerPosition,node.position)}))
        .filter(node=>node.distance>.06&&node.distance<=2.6&&Math.abs(nodes[node.id].position.y-position.y)<.35&&
            segmentSeparation(playerPosition,position,nodes[node.id].position)>=clearance-.005)
        .sort((a,b)=>(b.separation-.25*b.distance)-(a.separation-.25*a.distance));
    // Compare onward routes before testing joins. The nearest safe graph node
    // may itself be in a dead end separated from the main aisle by the player.
    const routes=[];
    for(const seed of candidates.slice(0,32)){
        const distance=new Map([[seed.id,seed.distance]]),previous=new Map(),open=new Set([seed.id]);
        const minimumSeparation=new Map([[seed.id,segmentSeparation(playerPosition,position,nodes[seed.id].position)]]);
        while(open.size){
            let current=null;
            for(const id of open)if(current===null||distance.get(id)<distance.get(current))current=id;
            open.delete(current);
            for(const next of nodes[current].neighbors){
                const edge=horizontal(nodes[current].position,nodes[next].position);
                const separation=segmentSeparation(playerPosition,nodes[current].position,nodes[next].position);
                if(separation<clearance-.005)continue;
                const cost=distance.get(current)+edge;
                if(cost>36||cost>=(distance.get(next)??Infinity))continue;
                distance.set(next,cost);previous.set(next,current);open.add(next);
                minimumSeparation.set(next,Math.min(minimumSeparation.get(current),separation));
            }
        }
        let goal=null,best=-Infinity;
        for(const [id,cost] of distance){
            const separation=horizontal(nodes[id].position,playerPosition);
            if(separation<startSeparation+.25)continue;
            const score=separation+.1*Math.min(cost,12)+.5*minimumSeparation.get(id)-.025*cost;
            if(score>best){best=score;goal=id;}
        }
        if(goal===null)continue;
        const ids=[goal];
        while(previous.has(ids[0]))ids.unshift(previous.get(ids[0]));
        routes.push({points:ids.map(id=>nodes[id].position.clone()),goal:goal,score:best,
            length:distance.get(goal),minimumSeparation:minimumSeparation.get(goal)});
    }
    // A bounded number of alternate aisle joins avoids an unbounded collision
    // search. A failed attempt is retried later as streamed tiles become ready.
    routes.sort((a,b)=>b.score-a.score);
    for(const route of routes.slice(0,10))if(canConnect(route.points[0]))return route;
    return null;
}
