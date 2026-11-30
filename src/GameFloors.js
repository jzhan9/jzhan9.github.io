/** Choose playable areas without changing the preserved scan catalogue. */
export function selectGameFloors(catalogue,game) {
    if(!Array.isArray(catalogue?.floors)||!Array.isArray(game?.playable_floor_ids)||!game.playable_floor_ids.length)
        throw new Error('The game needs at least one playable floor.');
    const ids=[...new Set(game.playable_floor_ids)];
    const floors=ids.map(id=>{
        const source=catalogue.floors.find(floor=>floor.id===id);
        if(!source)throw new Error(`Playable floor is missing: ${id}`);
        return {...source,label:game.floor_labels?.[id]||source.label,
            hiding_spots:source.hiding_spots.map(spot=>({...spot,position:[...spot.position]})),
            transitions:(source.transitions||[]).filter(zone=>ids.includes(zone.to)).map(zone=>({...zone}))};
    });
    const initialFloor=ids.includes(game.initial_floor)?game.initial_floor:floors[0].id;
    return {floors,initialFloor};
}
