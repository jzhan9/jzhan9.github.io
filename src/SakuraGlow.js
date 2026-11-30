import * as THREE from 'three';

function haloTexture(size = 128) {
    const data = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const radius = Math.hypot((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1);
        const edge = Math.max(0, Math.min(1, (1.03 - radius) / 0.25));
        const ring = Math.exp(-Math.pow((radius - 0.63) / 0.24, 2));
        const alpha = (0.025 * Math.exp(-radius * radius * 3) + ring * 0.27) * edge;
        const offset = (y * size + x) * 4;
        data[offset] = data[offset + 1] = data[offset + 2] = 255;
        data[offset + 3] = Math.round(alpha * 255);
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    texture.magFilter = texture.minFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
}

/** A persistent, warm halo around Sakura which still respects scene depth. */
export function createSakuraGlow(scene, height = 1.65) {
    const group = new THREE.Group();
    group.name = 'sakura-golden-aura';
    scene.add(group);
    const texture = haloTexture();
    const spriteMaterial = new THREE.SpriteMaterial({ map: texture, color: 0xffd36a,
        transparent: true, blending: THREE.AdditiveBlending,
        depthTest: true, depthWrite: false, toneMapped: false, opacity: 0.95 });
    const aura = new THREE.Sprite(spriteMaterial);
    aura.position.y = height * 0.49;
    aura.renderOrder = -60;
    group.add(aura);

    let elapsed = 0;
    function update(position, deltaTime = 0) {
        if (position) group.position.copy(position);
        elapsed += Math.max(0, Math.min(deltaTime, 0.1));
        const pulse = 1 + Math.sin(elapsed * 2.8) * 0.045;
        aura.scale.set(height * 1.35 * pulse, height * 1.45 * pulse, 1);
        spriteMaterial.opacity = 0.88 + Math.sin(elapsed * 2.8) * 0.12;
    }
    function dispose() {
        group.removeFromParent();
        texture.dispose(); spriteMaterial.dispose();
    }
    update();
    return { group, update, setVisible: flag => { group.visible = Boolean(flag); }, dispose };
}
