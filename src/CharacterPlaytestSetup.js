import {insideTransition} from './SearchRules.js';

function point(value) {
    return Array.isArray(value) && value.length===3 && value.every(Number.isFinite);
}

/** Resolve an explicitly requested debug fixture. Production spawns are never changed here. */
export async function resolveCharacterPlaytest({query,floors,readJSON}={}) {
    if(query?.get('debug')!=='1')return null;
    const id=query.get('link');
    if(!id)return null;
    if(typeof readJSON!=='function')throw new Error('Debug character playtests need a JSON loader.');
    const setup=await readJSON('/config/character-playtests.json');
    if(!setup || typeof setup.fixtures!=='object' || !setup.fixtures || Array.isArray(setup.fixtures)) {
        throw new Error('The character playtest fixture file is invalid.');
    }
    if(!Object.hasOwn(setup.fixtures,id))return null;
    const fixture=setup.fixtures[id];
    const list=Array.isArray(floors)?floors:Array.isArray(floors?.floors)?floors.floors:[];
    const bad=message=>{throw new Error(`Invalid character playtest ${id}: ${message}`);};
    if(!fixture || fixture.id!==id)bad('fixture ID does not match the requested loading link.');
    if(!point(fixture.position) || !Number.isFinite(fixture.yaw))bad('position and yaw must be finite numbers.');
    const floor=list?.find(item=>item.id===fixture.floor_id);
    if(!floor)bad('source floor is not configured.');
    const zone=floor.transitions?.find(zone=>zone.id===id);
    if(!zone || zone.to!==fixture.to || !list.some(item=>item.id===fixture.to))bad('loading link or destination does not match the configured floor.');
    if(!point(zone.center))bad('loading link has an invalid centre.');
    if(floor.transitions.some(zone=>insideTransition(fixture.position,zone)))bad('fixture must start outside all loading-link trigger zones.');
    return {floorId:floor.id,position:fixture.position.slice(),yaw:fixture.yaw,to:fixture.to};
}
