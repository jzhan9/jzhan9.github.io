import * as THREE from 'three';
import { loadLCC, LCCRender } from './AssetLoader.js';
import { loadWorldOcclusion } from './WorldOcclusion.js';
import { normalizeGraphicsLevel, normalizeAdaptiveQuality, optionsForGraphics, applyGraphicsQuality } from './RenderQuality.js';
import { applyEnvironmentAppearance } from './EnvironmentAppearance.js';
import { createCornerMist } from './CornerAtmosphere.js';
import { repairsForFloor, repairWalkingRoutes, createRepairSurfaces } from './PrintingRoomRepairs.js';
import { createSceneRepairCollision, filterOcclusionGeometry } from './SceneRepairCollision.js';
import { createIndustrialAtmosphere } from './IndustrialAtmosphere.js';

export const SCENE_MATRIX = new THREE.Matrix4(-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1);

export class FloorManager {
    constructor({ scene, camera, renderer, floors, assets, graphicsLevel = 1, scanCleanup = true }) {
        Object.assign(this, { scene, camera, renderer, floors, assets });
        this.graphicsLevel = normalizeGraphicsLevel(graphicsLevel);
        this.adaptiveQuality = normalizeAdaptiveQuality();
        this.scanCleanup=Boolean(scanCleanup);
        this.active = null;
    }

    setGraphicsLevel(level, scales = this.adaptiveQuality) {
        this.graphicsLevel = normalizeGraphicsLevel(level);
        this.active?.industrial?.setQuality(this.graphicsLevel);
        return this.setAdaptiveQuality(scales);
    }

    setAdaptiveQuality(scales = {}) {
        this.adaptiveQuality = normalizeAdaptiveQuality(scales);
        return applyGraphicsQuality({renderer:this.renderer,world:this.active?.object,
            level:this.graphicsLevel,adaptive:this.adaptiveQuality});
    }

    floor(id) {
        const floor = this.floors.find(item => item.id === id);
        if (!floor) throw new Error(`Unknown floor: ${id}`);
        return floor;
    }

    unload() {
        if (!this.active) return;
        this.active.atmosphere?.dispose();
        this.active.mist?.dispose();
        this.active.industrial?.dispose();
        this.active.repairSurfaces?.dispose();
        this.active.repairCollision?.dispose();
        this.active.occlusion.dispose();
        LCCRender.unload(this.active.object);
        this.active.mesh?.removeFromParent();
        this.active = null;
    }

    async load(id, onProgress = () => {}, adaptive = this.adaptiveQuality) {
        const config = this.floor(id);
        const asset = this.assets.find(item => item.id === config.asset_id);
        if (!asset) throw new Error(`Scene files are missing for ${config.label}.`);
        this.unload();
        this.adaptiveQuality=normalizeAdaptiveQuality(adaptive);
        const progress = { scan: 0, surfaces: 0 };
        const update = key => value => {
            progress[key] = value;
            onProgress((progress.scan + progress.surfaces) / 2);
        };
        const results = await Promise.allSettled([
            loadLCC({ scene: this.scene, camera: this.camera, renderer: this.renderer,
                entryPath: asset.entry_path, matrix: SCENE_MATRIX.clone(), environment: true,
                ...optionsForGraphics(this.graphicsLevel,this.adaptiveQuality), onProgress: update('scan') }),
            loadWorldOcclusion({ scene: this.scene, entryPath: asset.entry_path,
                modelMatrix: SCENE_MATRIX.clone(), onProgress: update('surfaces') })
        ]);
        const error = results.find(result => result.status === 'rejected');
        if (error) {
            if (results[0].status === 'fulfilled') LCCRender.unload(results[0].value.object);
            if (results[1].status === 'fulfilled') results[1].value.dispose();
            throw error.reason;
        }
        this.active = { ...results[0].value, occlusion: results[1].value, config, asset };
        const regions=repairsForFloor(id,this.scanCleanup);
        this.active.repairCollision=createSceneRepairCollision({world:this.active.object,
            occlusion:this.active.occlusion,regions});
        this.active.collisionWorld=this.active.repairCollision.world;
        this.active.repairRoutes=regions.length?repairWalkingRoutes():[];
        let trimmedTriangles=0;
        if(regions.length)this.active.occlusion.group.traverse(mesh=>{
            if(!mesh.isMesh)return;
            const result=filterOcclusionGeometry({geometry:mesh.geometry,matrixWorld:mesh.matrixWorld,regions});
            if(result.changed){mesh.geometry.dispose();mesh.geometry=result.geometry;trimmedTriangles+=result.trimmedTriangles;}
        });
        this.active.repairTrimmedTriangles=trimmedTriangles;
        this.active.repairSurfaces=createRepairSurfaces(this.scene,regions);
        this.active.atmosphere=applyEnvironmentAppearance({mesh:this.active.mesh,object:this.active.object,
            camera:this.camera,floorId:id,cleanupEnabled:this.scanCleanup,exclusions:regions});
        this.active.mist=createCornerMist(this.scene,id);
        this.active.industrial=createIndustrialAtmosphere(this.scene,id);
        this.setGraphicsLevel(this.graphicsLevel);
        return this.active;
    }

    supportReady(position) {
        try {
            const world = this.active?.collisionWorld||this.active?.object;
            if (!world?.hasCollision()) return false;
            const point = Array.isArray(position) ? new THREE.Vector3(...position) : position.clone();
            const hit = world.intersectsRayFromOriginExt({
                origin: point.add(new THREE.Vector3(0, .6, 0)),
                direction: new THREE.Vector3(0, -1, 0), maxDistance: 1.8
            });
            return Boolean(hit?.point && (!hit.normal || Math.abs(hit.normal.y) > .45));
        } catch (_) { return false; }
    }
}
