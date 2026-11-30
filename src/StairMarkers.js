import * as THREE from 'three';

export function createStairMarkers(scene, floor) {
    const group = new THREE.Group();
    group.name = 'stair-wayfinding';
    const resources = [];
    const labels = [];
    for (const zone of floor.transitions || []) {
        const canvas = document.createElement('canvas');
        canvas.width = 512; canvas.height = 128;
        const context = canvas.getContext('2d');
        context.fillStyle = '#102e38ee';
        context.beginPath(); context.roundRect(4, 4, 504, 120, 18); context.fill();
        context.strokeStyle = '#80dfea'; context.lineWidth = 4; context.stroke();
        context.fillStyle = '#d5fbff'; context.font = '600 32px system-ui';
        context.textAlign = 'center'; context.textBaseline = 'middle';
        context.fillText(zone.label, 256, 64, 465);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        const material = new THREE.SpriteMaterial({ map: texture, transparent: true,
            depthTest: true, depthWrite: false });
        const label = new THREE.Sprite(material);
        label.position.set(zone.center[0], zone.center[1] + 1.65, zone.center[2]);
        label.scale.set(1.9, .475, 1);
        label.renderOrder = -50;
        group.add(label);
        labels.push(label);
        const geometry = new THREE.RingGeometry(.55, .63, 48);
        const ringMaterial = new THREE.MeshBasicMaterial({ color: 0x70ddea,
            transparent: true, opacity: .7, side: THREE.DoubleSide, depthWrite: false });
        const ring = new THREE.Mesh(geometry, ringMaterial);
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(zone.center[0], zone.center[1] + .035, zone.center[2]);
        ring.renderOrder = -50;
        group.add(ring);
        resources.push(texture, material, geometry, ringMaterial);
    }
    scene.add(group);
    return { group,
        update(camera) {
            for (const label of labels) {
                const height = Math.min(.475, Math.max(.025, camera.position.distanceTo(label.position) * .065));
                label.scale.set(height * 4, height, 1);
            }
        },
        dispose() { group.removeFromParent(); for (const resource of resources) resource.dispose(); }
    };
}
