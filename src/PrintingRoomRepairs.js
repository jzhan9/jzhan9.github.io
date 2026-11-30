import * as THREE from 'three';

// Targeted removal of the unused, poorly reconstructed stair section. These
// same boxes govern splat removal, depth geometry and collision replacement.
// Original scan/collision files remain untouched.
export const PRINTING_ROOM_REPAIRS = [
    {id:'stair-base',min:[3.8,-.9,4.9],max:[6.9,6.8,8.1],floorY:-.60,
        solids:[{min:[3.8,-.72,7.98],max:[6.9,.50,8.13]}]},
    {id:'overhead-stair-fragments',min:[3.8,1.8,4.3],max:[6.9,6.8,8.5]}
];

export function repairsForFloor(floorId,enabled=true) {
    return enabled&&floorId==='plant_2f'?PRINTING_ROOM_REPAIRS:[];
}

export function repairWalkingRoutes() {
    const y=-.60;
    return [
        {id:'repair-cross',label:'Cleared stair-base crossing',kind:'repair',
            points:[[3.55,y,5.8],[4.2,y,5.8],[5.4,y,5.8],[6.5,y,5.8],[7.15,y,5.8]]},
        {id:'repair-turn',label:'Cleared service-area turn and exit',kind:'repair',
            points:[[5.4,y,5.25],[5.4,y,7.35],[6.4,y,7.35],[6.4,y,5.25],[5.4,y,5.25]]}
    ];
}

/** Solid, modest replacement surfaces share exact bounds with the colliders. */
export function createRepairSurfaces(scene,regions) {
    const group=new THREE.Group();group.name='printing-room-repair-surfaces';
    const floorMaterial=new THREE.MeshStandardMaterial({color:0x30353d,roughness:1,
        transparent:true,opacity:1,blending:THREE.NoBlending,depthWrite:true});
    const wallMaterial=floorMaterial.clone();wallMaterial.color.setHex(0x242b35);
    const seamMaterial=new THREE.MeshBasicMaterial({color:0x141a23,transparent:true,
        opacity:1,blending:THREE.NoBlending,depthWrite:true});
    function box(min,max,material) {
        const geometry=new THREE.BoxGeometry(...min.map((value,axis)=>max[axis]-value));
        const mesh=new THREE.Mesh(geometry,material);
        mesh.position.fromArray(min.map((value,axis)=>(value+max[axis])/2));
        mesh.renderOrder=-85;group.add(mesh);return mesh;
    }
    for(const region of regions) {
        if(Number.isFinite(region.floorY)) {
            const {min,max,floorY}=region;
            box([min[0],floorY-.24,min[2]],[max[0],floorY,max[2]],floorMaterial);
            for(let z=Math.ceil(min[2]);z<max[2];z+=1)
                box([min[0],floorY+.0005,z-.008],[max[0],floorY+.002,z+.008],seamMaterial);
        }
        for(const solid of region.solids||[])box(solid.min,solid.max,wallMaterial);
    }
    scene.add(group);
    return {group,dispose(){group.removeFromParent();for(const child of group.children)child.geometry.dispose();
        floorMaterial.dispose();wallMaterial.dispose();seamMaterial.dispose();}};
}

/** Named, recorded starts for inspecting the service walkway. Debug only. */
export function resolveRepairPlaytest({query,floors,navigation}={}) {
    if(query?.get('debug')!=='1'||query.get('areaTest')!=='service_walkway')return null;
    const floor=floors?.find(item=>item.id==='plant_2f');
    const route=navigation?.plant_2f?.points?.stairs?.route;
    if(!floor||!Array.isArray(route))return null;
    const position=route.find(p=>Math.abs(p[0]-5.4)<.02&&Math.abs(p[2]-5.4)<.02);
    if(!position||!position.every(Number.isFinite))return null;
    return {floorId:floor.id,position:[...position],yaw:0};
}
