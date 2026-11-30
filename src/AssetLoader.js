import * as THREE from 'three';
import { LCCRender } from '/vendor/lcc-web-sdk/0.6.4/sdk/lcc-sdk-three.js';

export async function readJSON(path) {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Could not load ${path} (${response.status}).`);
    return response.json();
}

export function loadLCC({ scene, camera, renderer, entryPath, matrix, environment = false,
                          maxSplats = 250000, maxNodeSplats = Math.max(250000, Math.floor(maxSplats / 2)),
                          useIndexDB = true, onProgress = () => {} }) {
    return new Promise((resolve, reject) => {
        let object;
        object = LCCRender.load({
            scene, camera, renderer, canvas: renderer.domElement, renderLib: THREE,
            dataPath: new URL('/' + entryPath.replace(/^\//, ''), location.origin).href,
            modelMatrix: matrix, useEnv: environment, useIndexDB,
            useLoadingEffect: false, appKey: null
        }, mesh => {
            object.useEnvironment(environment);
            object.setStartLod(0);
            object.setMaxSplats(maxSplats);
            object.setMaxNodeSplats(maxNodeSplats);
            object.setMaxDistance(140);
            object.setLodAutoLevelUp(true);
            resolve({ object, mesh });
        }, onProgress, () => reject(new Error(`The model could not load: ${entryPath}`)));
    });
}

export async function loadCharacter({ config, scene, camera, renderer, onProgress }) {
    const result = await loadLCC({
        scene, camera, renderer, entryPath: config.entry_path,
        matrix: new THREE.Matrix4().fromArray(config.model_matrix),
        environment: false, maxSplats: 250000, useIndexDB: false, onProgress
    });
    const frame = new THREE.Group();
    frame.name = 'character-placement';
    scene.add(frame);
    const mesh = result.mesh?.isObject3D ? result.mesh : result.object.getInstancedMesh();
    if (!mesh?.isObject3D) throw new Error('The character model did not provide a movable Three.js object.');
    // The SDK also mirrors the root's local transform into auxiliary passes.
    // Keep its root in the original parent and compose placement directly.
    mesh.updateMatrix();
    const normalization = mesh.matrix.clone();
    const combined = new THREE.Matrix4();
    const syncPlacement = () => {
        frame.updateMatrix();
        combined.multiplyMatrices(frame.matrix, normalization);
        combined.decompose(mesh.position, mesh.quaternion, mesh.scale);
        mesh.matrixAutoUpdate = true;
        mesh.updateMatrixWorld(true);
    };
    syncPlacement();
    return { ...result, mesh, frame, syncPlacement, calibration: config };
}

export { LCCRender };
