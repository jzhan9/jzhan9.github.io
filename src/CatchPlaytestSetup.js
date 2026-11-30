/** Debug-only catch starts from recorded walking routes, never query coordinates. */
export function resolveCatchPlaytest({query,floors,navigation}={}){
    if(query?.get('debug')!=='1'||!query.has('catchTest'))return null;
    const id=query.get('catchTest');
    const floor=floors?.find(floor=>floor.hiding_spots?.some(spot=>spot.id===id));
    if(!floor)return null;
    const target=floor.hiding_spots.find(spot=>spot.id===id);
    const route=navigation?.[floor.id]?.points?.[id]?.route;
    if(!Array.isArray(route))throw new Error(`The catch playtest needs a recorded route: ${id}`);
    const position=[...route].reverse().find(point=>{
        if(!Array.isArray(point)||point.length!==3||!point.every(Number.isFinite))return false;
        const distance=Math.hypot(point[0]-target.position[0],point[2]-target.position[2]);
        return distance>=1.2&&distance<=1.55&&Math.abs(point[1]-target.position[1])<.3;
    });
    if(!position)throw new Error(`No recorded close approach exists for catch playtest: ${id}`);
    return {floorId:floor.id,targetSpot:id,position:position.slice(),
        yaw:Math.atan2(position[0]-target.position[0],position[2]-target.position[2])};
}
