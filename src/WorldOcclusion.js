import * as THREE from 'three';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

/** Draw scene collision geometry into depth between world and avatar splats.
 * The material must remain in Three's transparent queue: an opaque depth pass
 * would hide portions of the world splats before those splats are drawn.
 */
export async function loadWorldOcclusion({ scene, entryPath, modelMatrix,
    onProgress = () => {}, depthBias = 0 }) {
    const entryURL = new URL(entryPath, `${location.origin}/`);
    const response = await fetch(entryURL, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`Could not load occlusion metadata (${response.status}).`);
    const metadata = await response.json();
    const files = metadata.root?.meshFiles;
    if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string')) {
        throw new Error('The scene has no collision mesh files for occlusion.');
    }

    const group = new THREE.Group();
    group.name = 'world-depth-occlusion';
    // A nonzero group renderOrder would override child ordering in the queue.
    group.renderOrder = 0;
    if (modelMatrix) {
        if (modelMatrix.isMatrix4) group.matrix.copy(modelMatrix);
        else group.matrix.fromArray(modelMatrix);
        group.matrixAutoUpdate = false;
    }
    const material = new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: true,
        depthTest: true,
        transparent: true,
        opacity: 1,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        polygonOffset: depthBias !== 0,
        polygonOffsetFactor: depthBias,
        polygonOffsetUnits: depthBias
    });
    const loader = new PLYLoader();
    const abort = new AbortController();
    let nextFile = 0;
    let completed = 0;
    let totalVertices = 0;
    let totalTriangles = 0;

    function dispose() {
        group.removeFromParent();
        for (const child of group.children) child.geometry.dispose();
        group.clear();
        material.dispose();
    }

    async function worker() {
        while (nextFile < files.length && !abort.signal.aborted) {
            const filename = files[nextFile++];
            const meshURL = new URL(filename, entryURL);
            const meshResponse = await fetch(meshURL, { signal: abort.signal });
            if (!meshResponse.ok) {
                throw new Error(`Could not load scene occlusion mesh ${filename} (${meshResponse.status}).`);
            }
            const geometry = loader.parse(await meshResponse.arrayBuffer());
            const positions = geometry.getAttribute('position');
            if (!positions?.count) {
                geometry.dispose();
                throw new Error(`Scene occlusion mesh has no vertices: ${filename}`);
            }
            geometry.computeBoundingSphere();
            const mesh = new THREE.Mesh(geometry, material);
            mesh.name = filename;
            mesh.renderOrder = -90;
            group.add(mesh);
            totalVertices += positions.count;
            totalTriangles += (geometry.index?.count ?? positions.count) / 3;
            completed++;
            onProgress(completed / files.length);
        }
    }

    onProgress(0);
    const workers = Array.from({ length: Math.min(4, files.length) }, worker);
    try {
        await Promise.all(workers);
    } catch (error) {
        abort.abort();
        await Promise.allSettled(workers);
        dispose();
        throw error;
    }
    scene.add(group);
    group.updateMatrixWorld(true);
    return { group, meshCount: completed, totalVertices, totalTriangles, dispose };
}
