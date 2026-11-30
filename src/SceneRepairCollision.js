import * as THREE from 'three';
import { Octree } from 'three/addons/math/Octree.js';
import { Capsule } from 'three/addons/math/Capsule.js';

export const REPAIR_FLOOR_THICKNESS = .24;
const EPS = 1e-6;
const finitePoint = point => point && [point.x,point.y,point.z].every(Number.isFinite);
const point = value => value?.isVector3 ? value.clone() : new THREE.Vector3(value.x,value.y,value.z);

export function normalizeRepairRegions(regions = []) {
    return regions.map((region,index) => {
        if (!region || !Array.isArray(region.min) || !Array.isArray(region.max) ||
            region.min.length!==3 || region.max.length!==3 ||
            ![...region.min,...region.max].every(Number.isFinite) ||
            region.min.some((value,axis)=>value>=region.max[axis]) ||
            region.floorY!==undefined&&(!Number.isFinite(region.floorY)||region.floorY<region.min[1]||region.floorY>region.max[1])) {
            throw new Error(`Invalid scene repair region ${region?.id ?? index}.`);
        }
        const solids=(region.solids ?? []).map((solid,solidIndex)=>{
            if(!Array.isArray(solid?.min)||!Array.isArray(solid?.max)||solid.min.length!==3||solid.max.length!==3||
                ![...solid.min,...solid.max].every(Number.isFinite)||solid.min.some((value,axis)=>value>=solid.max[axis]))
                throw new Error(`Invalid scene repair solid ${region.id ?? index}/${solidIndex}.`);
            return {min:[...solid.min],max:[...solid.max]};
        });
        return {id:region.id ?? `repair-${index}`,min:[...region.min],max:[...region.max],floorY:region.floorY,
            floorThickness:Number.isFinite(region.floorThickness)&&region.floorThickness>0?region.floorThickness:REPAIR_FLOOR_THICKNESS,solids};
    });
}

function boxesFor(regions) {
    return regions.map(region=>new THREE.Box3(new THREE.Vector3(...region.min),new THREE.Vector3(...region.max)));
}

// Split a polygon along a half-space. Points on the boundary belong to both
// sides so the new edges meet without cracks in the retained depth geometry.
function splitPolygon(polygon,axis,limit,keepAbove) {
    const inside=[],outside=[];
    const signed=vertex=>(vertex.getComponent(axis)-limit)*(keepAbove?1:-1);
    const hasOutside=polygon.some(vertex=>signed(vertex)< -EPS);
    for(let i=0;i<polygon.length;i++) {
        const a=polygon[i],b=polygon[(i+1)%polygon.length],da=signed(a),db=signed(b);
        if(da>=-EPS)inside.push(a);
        if(da< -EPS || hasOutside&&Math.abs(da)<=EPS)outside.push(a);
        if((da>EPS && db< -EPS)||(da< -EPS && db>EPS)) {
            const crossing=a.clone().lerp(b,da/(da-db));inside.push(crossing);outside.push(crossing);
        }
    }
    return {inside,outside};
}

function triangulate(polygon) {
    const result=[];
    for(let i=1;i+1<polygon.length;i++) {
        const triangle=new THREE.Triangle(polygon[0].clone(),polygon[i].clone(),polygon[i+1].clone());
        if(triangle.getArea()>1e-10)result.push(triangle);
    }
    return result;
}

/** Remove only the portion inside a repair box, keeping large floor/wall
 * triangles outside the box instead of deleting their entire original face. */
function subtractBox(triangle,box) {
    if(!box.intersectsTriangle(triangle))return [triangle];
    let polygon=[triangle.a,triangle.b,triangle.c];const retained=[];
    for(const [axis,limit,above] of [[0,box.min.x,true],[0,box.max.x,false],
        [1,box.min.y,true],[1,box.max.y,false],[2,box.min.z,true],[2,box.max.z,false]]) {
        if(polygon.length<3)break;
        const split=splitPolygon(polygon,axis,limit,above);
        retained.push(...triangulate(split.outside));polygon=split.inside;
    }
    return retained;
}

function subtractBoxes(triangle,boxes) {
    let triangles=[triangle];
    for(const box of boxes)triangles=triangles.flatMap(face=>subtractBox(face,box));
    return triangles;
}

function eachTriangle(geometry,matrix,visit) {
    const positions=geometry.getAttribute('position'),indices=geometry.index;
    if(!positions)return;
    const count=indices?.count ?? positions.count;
    for(let i=0;i+2<count;i+=3) {
        const vertices=[0,1,2].map(offset=>new THREE.Vector3().fromBufferAttribute(positions,indices?indices.getX(i+offset):i+offset).applyMatrix4(matrix));
        visit(new THREE.Triangle(...vertices));
    }
}

function worldBounds(geometry,matrix) {
    const positions=geometry.getAttribute('position');
    if(!positions)return new THREE.Box3();
    const bounds=geometry.boundingBox?.clone() ?? new THREE.Box3().setFromBufferAttribute(positions);
    return bounds.applyMatrix4(matrix);
}

/** Prepare matching depth-only geometry. Original geometry is never mutated or
 * disposed; callers replace/dispose it only when changed is true. */
export function trimSceneRepairGeometry({geometry,matrixWorld=new THREE.Matrix4(),regions=[]}={}) {
    const normalized=normalizeRepairRegions(regions),boxes=boxesFor(normalized);
    if(!geometry || !boxes.length)return {geometry,changed:false,trimmedTriangles:0};
    const bounds=worldBounds(geometry,matrixWorld);
    if(!boxes.some(box=>box.intersectsBox(bounds)))return {geometry,changed:false,trimmedTriangles:0};
    let trimmedTriangles=0;const retained=[];
    eachTriangle(geometry,matrixWorld,triangle=>{
        if(boxes.some(box=>box.intersectsTriangle(triangle))) {
            trimmedTriangles++;retained.push(...subtractBoxes(triangle,boxes));
        } else retained.push(triangle);
    });
    if(!trimmedTriangles)return {geometry,changed:false,trimmedTriangles:0};
    const inverse=matrixWorld.clone().invert(),positions=[];
    for(const triangle of retained)for(const vertex of [triangle.a,triangle.b,triangle.c])positions.push(...vertex.applyMatrix4(inverse).toArray());
    const replacement=new THREE.BufferGeometry();
    replacement.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    replacement.computeBoundingSphere();replacement.computeBoundingBox();
    return {geometry:replacement,changed:true,trimmedTriangles,retainedTriangles:retained.length};
}

// Alternate descriptive name for callers that already deal in occlusion meshes.
export const filterOcclusionGeometry = trimSceneRepairGeometry;

function rayInterval(origin,direction,box) {
    let enter=-Infinity,exit=Infinity;
    for(let axis=0;axis<3;axis++) {
        const o=origin.getComponent(axis),d=direction.getComponent(axis),lo=box.min.getComponent(axis),hi=box.max.getComponent(axis);
        if(Math.abs(d)<EPS){if(o<lo-EPS||o>hi+EPS)return null;continue;}
        let near=(lo-o)/d,far=(hi-o)/d;if(near>far)[near,far]=[far,near];
        enter=Math.max(enter,near);exit=Math.min(exit,far);if(exit<enter)return null;
    }
    return exit>=0?{enter:Math.max(0,enter),exit}:null;
}

// Dense overlapping scan triangles cause the bundled recursive Octree to
// duplicate many faces through sixteen levels. A fixed local grid gives a
// bounded build cost and still uses Three's capsule/triangle collision maths.
class LocalTriangleGrid {
    constructor() {
        this.size=.5;this.cells=new Map();this.large=[];this.bounds=new THREE.Box3();this.solver=new Octree();
    }
    key(x,y,z){return `${x},${y},${z}`;}
    addTriangle(triangle) {
        if(triangle.getArea()<1e-10)return;
        const bounds=new THREE.Box3().setFromPoints([triangle.a,triangle.b,triangle.c]);this.bounds.union(bounds);
        const low=bounds.min.clone().divideScalar(this.size).floor(),high=bounds.max.clone().divideScalar(this.size).floor();
        const count=(high.x-low.x+1)*(high.y-low.y+1)*(high.z-low.z+1);
        if(count>256){this.large.push(triangle);return;}
        for(let x=low.x;x<=high.x;x++)for(let y=low.y;y<=high.y;y++)for(let z=low.z;z<=high.z;z++) {
            const key=this.key(x,y,z);let cell=this.cells.get(key);if(!cell){cell=[];this.cells.set(key,cell);}cell.push(triangle);
        }
    }
    getCapsuleTriangles(capsule,target) {
        const bounds=new THREE.Box3().setFromPoints([capsule.start,capsule.end]).expandByScalar(capsule.radius);
        const low=bounds.min.clone().divideScalar(this.size).floor(),high=bounds.max.clone().divideScalar(this.size).floor();
        const found=new Set(this.large);
        for(let x=low.x;x<=high.x;x++)for(let y=low.y;y<=high.y;y++)for(let z=low.z;z<=high.z;z++)
            for(const triangle of this.cells.get(this.key(x,y,z)) ?? [])found.add(triangle);
        target.push(...found);
    }
    getRayTriangles(ray,target,maxDistance) {
        const found=new Set(this.large),interval=rayInterval(ray.origin,ray.direction,this.bounds);
        if(!interval || interval.enter>maxDistance){target.push(...found);return;}
        const begin=Math.max(0,interval.enter),finish=Math.min(maxDistance,interval.exit);
        const origin=ray.at(begin,new THREE.Vector3()),cell=origin.clone().divideScalar(this.size).floor();
        const direction=ray.direction,step=new THREE.Vector3(Math.sign(direction.x),Math.sign(direction.y),Math.sign(direction.z));
        const next=[0,1,2].map(axis=>{
            const d=direction.getComponent(axis);if(Math.abs(d)<EPS)return Infinity;
            const boundary=(cell.getComponent(axis)+(step.getComponent(axis)>0?1:0))*this.size;
            return begin+(boundary-origin.getComponent(axis))/d;
        });
        const stride=[0,1,2].map(axis=>Math.abs(direction.getComponent(axis))>EPS?this.size/Math.abs(direction.getComponent(axis)):Infinity);
        const maximumCells=Math.min(4096,Math.ceil((finish-begin)/this.size*3)+4);
        for(let index=0;index<maximumCells;index++) {
            // Neighbour cells cover exact grid-plane/corner rays without
            // depending on floating-point tie ordering in the voxel walk.
            for(let x=cell.x-1;x<=cell.x+1;x++)for(let y=cell.y-1;y<=cell.y+1;y++)for(let z=cell.z-1;z<=cell.z+1;z++)
                for(const triangle of this.cells.get(this.key(x,y,z)) ?? [])found.add(triangle);
            let axis=0;if(next[1]<next[axis])axis=1;if(next[2]<next[axis])axis=2;
            if(next[axis]>finish || !Number.isFinite(next[axis]))break;
            cell.setComponent(axis,cell.getComponent(axis)+step.getComponent(axis));next[axis]+=stride[axis];
        }
        target.push(...found);
    }
    triangleCapsuleIntersect(capsule,triangle){return this.solver.triangleCapsuleIntersect(capsule,triangle);}
    clear(){this.cells.clear();this.large.length=0;this.bounds.makeEmpty();}
}

/** A local collision replacement, not a mutation of the SDK or source files.
 * A two-metre guard retains neighbouring machines for capsule boundary tests;
 * original SDK queries remain authoritative outside the repaired volumes. */
export function createSceneRepairCollision({world,occlusion,regions=[],guard=2}={}) {
    if(!world)throw new Error('Scene repair needs the original collision world.');
    const normalized=normalizeRepairRegions(regions),boxes=boxesFor(normalized);
    const floorBoxes=normalized.filter(region=>Number.isFinite(region.floorY)).map(region=>new THREE.Box3(
        new THREE.Vector3(region.min[0],region.floorY-region.floorThickness,region.min[2]),
        new THREE.Vector3(region.max[0],region.floorY,region.max[2])));
    const solidBoxes=normalized.flatMap(region=>boxesFor(region.solids));
    const guardSize=Number.isFinite(guard)?Math.max(2,guard):2;
    const affected=[...boxes,...floorBoxes,...solidBoxes],guards=affected.map(box=>box.clone().expandByScalar(guardSize));
    const tree=new LocalTriangleGrid();let disposed=false;
    const stats={regions:normalized.length,sourceTriangles:0,localSourceTriangles:0,trimmedTriangles:0,
        retainedTriangles:0,floorTriangles:0,solidTriangles:0,localCapsuleQueries:0,localRayQueries:0,skippedSdkHits:0};
    const group=occlusion?.group ?? occlusion;
    if(normalized.length && !group?.traverse)throw new Error('Loaded scene collision geometry is required for repair.');
    group?.updateWorldMatrix?.(true,true);
    if(normalized.length)group?.traverse?.(mesh=>{
        if(!mesh.isMesh || !mesh.geometry)return;
        stats.sourceTriangles+=(mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position')?.count ?? 0)/3;
        const bounds=worldBounds(mesh.geometry,mesh.matrixWorld);
        if(!guards.some(box=>box.intersectsBox(bounds)))return;
        eachTriangle(mesh.geometry,mesh.matrixWorld,triangle=>{
            if(!guards.some(box=>box.intersectsTriangle(triangle)))return;
            stats.localSourceTriangles++;
            const trimmed=boxes.some(box=>box.intersectsTriangle(triangle));
            if(trimmed)stats.trimmedTriangles++;
            for(const retained of trimmed?subtractBoxes(triangle,boxes):[triangle]) {
                tree.addTriangle(retained);stats.retainedTriangles++;
            }
        });
    });
    if(normalized.length && !stats.sourceTriangles)throw new Error('Loaded scene collision triangles are required for repair.');
    for(const box of [...floorBoxes,...solidBoxes]) {
        const size=box.getSize(new THREE.Vector3()),centre=box.getCenter(new THREE.Vector3());
        const geometry=new THREE.BoxGeometry(size.x,size.y,size.z);
        eachTriangle(geometry,new THREE.Matrix4().makeTranslation(...centre.toArray()),triangle=>{
            tree.addTriangle(triangle);if(floorBoxes.includes(box))stats.floorTriangles++;else stats.solidTriangles++;
        });
        geometry.dispose();
    }

    function capsuleQuery(params) {
        if(disposed || !normalized.length || !finitePoint(params?.start)||!finitePoint(params?.end)||!(params.radius>0))return world.intersectsCapsule(params);
        const start=point(params.start),end=point(params.end),radius=params.radius;
        const bounds=new THREE.Box3().setFromPoints([start,end]).expandByScalar(radius);
        if(!affected.some(box=>box.intersectsBox(bounds)))return world.intersectsCapsule(params);
        stats.localCapsuleQueries++;
        const capsule=new Capsule(start,end,radius),initial=capsule.getCenter(new THREE.Vector3());
        const candidates=[];tree.getCapsuleTriangles(capsule,candidates);let hit=false;
        // Query winding is chosen toward the capsule, allowing the original
        // double-sided scan surfaces to collide correctly from either side.
        for(let pass=0;pass<3;pass++) {
            let corrected=false;
            for(const candidate of candidates) {
                const centre=capsule.getCenter(new THREE.Vector3()),plane=candidate.getPlane(new THREE.Plane());
                const triangle=plane.distanceToPoint(centre)<0?new THREE.Triangle(candidate.c,candidate.b,candidate.a):candidate;
                const result=tree.triangleCapsuleIntersect(capsule,triangle);
                if(!result || !(result.depth>1e-7) || !finitePoint(result.normal))continue;
                const correction=result.normal.multiplyScalar(result.depth);
                if(!finitePoint(correction))continue;
                capsule.translate(correction);hit=true;corrected=true;
            }
            if(!corrected)break;
        }
        return {hit,delta:capsule.getCenter(new THREE.Vector3()).sub(initial)};
    }

    function localRay(ray,maxDistance) {
        const candidates=[];tree.getRayTriangles(ray,candidates,maxDistance);let best=null;
        for(const triangle of candidates) {
            const location=ray.intersectTriangle(triangle.a,triangle.b,triangle.c,false,new THREE.Vector3());
            if(!location)continue;
            const distance=ray.origin.distanceTo(location);
            if(distance>maxDistance+EPS || best&&distance>=best.distance)continue;
            const normal=triangle.getNormal(new THREE.Vector3());if(normal.dot(ray.direction)>0)normal.negate();
            best={point:location,normal,distance};
        }
        return best;
    }

    function rayQuery(params) {
        if(disposed || !normalized.length || !finitePoint(params?.origin)||!finitePoint(params?.direction)||!Number.isFinite(params.maxDistance)||!(params.maxDistance>0))return world.intersectsRayFromOriginExt(params);
        const origin=point(params.origin),direction=point(params.direction);
        if(direction.lengthSq()<EPS)return world.intersectsRayFromOriginExt(params);
        direction.normalize();const limit=params.maxDistance;
        if(!affected.some(box=>{const interval=rayInterval(origin,direction,box);return interval&&interval.enter<=limit;}))return world.intersectsRayFromOriginExt(params);
        stats.localRayQueries++;
        const local=localRay(new THREE.Ray(origin,direction),limit);let sdk=null,travel=0;
        for(let retry=0;retry<normalized.length+4 && travel<limit;retry++) {
            const raw=world.intersectsRayFromOriginExt({...params,origin:origin.clone().addScaledVector(direction,travel),direction,maxDistance:limit-travel});
            if(!finitePoint(raw?.point))break;
            const distance=origin.distanceTo(point(raw.point));
            if(distance>limit+EPS)break;
            const cleared=boxes.filter(box=>box.clone().expandByScalar(EPS).containsPoint(point(raw.point)));
            if(!cleared.length){sdk={...raw,distance};break;}
            stats.skippedSdkHits++;
            const exits=cleared.map(box=>rayInterval(origin,direction,box)?.exit ?? distance);
            travel=Math.max(travel+.002,distance+.002,...exits.map(exit=>exit+.002));
        }
        const nearest=local&&(!sdk||local.distance<sdk.distance)?local:sdk;
        return nearest?{...nearest,point:point(nearest.point),normal:nearest.normal?point(nearest.normal):undefined}:null;
    }

    const overrides={intersectsCapsule:capsuleQuery,intersectsRayFromOriginExt:rayQuery};
    const proxy=new Proxy(world,{get(target,key){
        if(Object.hasOwn(overrides,key))return overrides[key];
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
    return {world:proxy,diagnostics:()=>({...stats,disposed,guard:guardSize,gridCells:tree.cells.size,largeTriangles:tree.large.length,regions:normalized.map(region=>({...region}))}),
        dispose(){if(disposed)return;disposed=true;tree.clear();}};
}
