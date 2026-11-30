import * as THREE from 'three';

/** Mesh-only illumination: the LCC scans keep their existing baked night grade. */
export function createCharacterSceneLighting(scene) {
    const ambient=new THREE.HemisphereLight(0x9dbbd5,0x172431,.55);
    const key=new THREE.DirectionalLight(0xb9d6ee,.95);
    const rim=new THREE.DirectionalLight(0x668fc6,.35);
    const sakuraFill=new THREE.PointLight(0xffcb85,.10,3.5,2);
    const faceFill=new THREE.PointLight(0xcbd9e6,.65,4,2);
    ambient.name='character-night-ambient';key.name='character-soft-key';
    rim.name='character-blue-rim';sakuraFill.name='sakura-glow-light';
    const keyOffset=new THREE.Vector3(-3,6,3),rimOffset=new THREE.Vector3(3,4,-4);
    faceFill.name='cinematic-face-fill';faceFill.visible=false;
    scene.add(ambient,key,key.target,rim,rim.target,sakuraFill,faceFill);
    let floor='plant_2f';
    function update({playerPosition,goalPosition,sakuraVisible=false,floorId='plant_2f',cinematic=false,cameraPosition}={}) {
        floor=floorId;
        const factor=floor==='plant_3f'?.90:floor==='plant_rooftop'?1.08:1;
        ambient.intensity=(floor==='plant_2f'?.42:.55)*factor;
        key.intensity=(floor==='plant_2f'?.62:.95)*factor;rim.intensity=floor==='plant_2f'?.26:.35;
        if(playerPosition) {
            key.target.position.copy(playerPosition).y+=1.0;
            rim.target.position.copy(key.target.position);
            key.position.copy(playerPosition).add(keyOffset);
            rim.position.copy(playerPosition).add(rimOffset);
        }
        if(goalPosition){sakuraFill.position.copy(goalPosition);sakuraFill.position.y+=1.1;}
        sakuraFill.visible=Boolean(sakuraVisible);
        faceFill.visible=Boolean(cinematic&&sakuraVisible&&cameraPosition);
        if(cameraPosition)faceFill.position.copy(cameraPosition);
        key.target.updateMatrixWorld();rim.target.updateMatrixWorld();
    }
    update();
    return {update,dispose(){
        for(const light of [ambient,key,rim,sakuraFill,faceFill]){light.removeFromParent();light.dispose();}
        key.target.removeFromParent();rim.target.removeFromParent();
    },get diagnostics(){return {floor,ambient:ambient.intensity,key:key.intensity,rim:rim.intensity,sakuraFill:sakuraFill.visible,cinematicFaceFill:faceFill.visible};}};
}
