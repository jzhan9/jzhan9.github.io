import * as THREE from 'three';

// These are display-referred grades over the scans' already baked colours.
// They match the room's overall light; they cannot relight captured shadows.
export const CHARACTER_LIGHTING = Object.freeze({
    plant_2f: {
        new_man: { exposure: -0.28, saturation: 0.84, contrast: 0.96, lift: -0.004, tint: [0.96, 1.015, 1.035] },
        sakura: { exposure: -0.22, saturation: 0.76, contrast: 0.95, lift: -0.005, tint: [0.965, 1.015, 1.035] }
    },
    plant_3f: {
        new_man: { exposure: -0.40, saturation: 0.82, contrast: 0.97, lift: -0.006, tint: [0.98, 1.01, 1.025] },
        sakura: { exposure: -0.34, saturation: 0.74, contrast: 0.96, lift: -0.006, tint: [0.98, 1.01, 1.025] }
    },
    plant_rooftop: {
        new_man: { exposure: -0.03, saturation: 0.94, contrast: 1.0, lift: 0, tint: [1.015, 1.005, 0.985] },
        sakura: { exposure: -0.06, saturation: 0.88, contrast: 0.98, lift: 0, tint: [1.015, 1.005, 0.985] }
    }
});

const GRADE_MARKER = '// TONICHI_CHARACTER_GRADE';
const COLOUR_ANCHOR = 'vec3 color = vColor.rgb;';
const GRADE_DECLARATION = `
${GRADE_MARKER}
uniform vec4 tonichiCharacterGrade; // exposure stops, saturation, contrast, lift
uniform vec3 tonichiCharacterTint;
vec3 tonichiGradeColour(vec3 inputColour) {
    vec3 linearColour = pow(max(inputColour, vec3(0.0)), vec3(2.2));
    float luminance = dot(linearColour, vec3(0.2126, 0.7152, 0.0722));
    linearColour = mix(vec3(luminance), linearColour, tonichiCharacterGrade.y);
    linearColour *= tonichiCharacterTint * exp2(tonichiCharacterGrade.x);
    vec3 graded = pow(max(linearColour, vec3(0.0)), vec3(1.0 / 2.2));
    graded = (graded - vec3(0.5)) * tonichiCharacterGrade.z + vec3(0.5 + tonichiCharacterGrade.w);
    return clamp(graded, vec3(0.0), vec3(1.0));
}
`;

/** Patch only colour, keeping the SDK alpha, clipping, and depth code intact. */
export function gradeFragmentShader(source) {
    if (source.includes(GRADE_MARKER)) return source;
    if (!source.includes(COLOUR_ANCHOR)) return null;
    const main = /void\s+main\s*\(\s*\)\s*\{/;
    if (!main.test(source)) return null;
    return source.replace(main, match => GRADE_DECLARATION + '\n' + match)
        .replace(COLOUR_ANCHOR, 'vec3 color = tonichiGradeColour(vColor.rgb);');
}

function profileFor(characterId, floorId) {
    return CHARACTER_LIGHTING[floorId]?.[characterId] ?? CHARACTER_LIGHTING.plant_2f[characterId]
        ?? { exposure: 0, saturation: 1, contrast: 1, lift: 0, tint: [1, 1, 1] };
}

function contactShadow() {
    const material = new THREE.ShaderMaterial({
        uniforms: { opacity: { value: 0.23 } },
        vertexShader: `varying vec2 shadowUV;
            void main() { shadowUV = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `varying vec2 shadowUV; uniform float opacity;
            void main() {
                vec2 p = (shadowUV - 0.5) * 2.0;
                float alpha = exp(-dot(p, p) * 3.7) * opacity;
                if (alpha < 0.003) discard;
                gl_FragColor = vec4(0.06, 0.07, 0.065, alpha);
            }`,
        transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
        toneMapped: false
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.68), material);
    mesh.name = 'character-contact-shadow';
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.023;
    mesh.renderOrder = -65;
    return mesh;
}

/**
 * Apply a per-floor character grade without touching the world or vendor files.
 * Call update() after LCCRender.update(), before the final renderer.render().
 * update({grounded}) keeps the contact shadow on the last ground during a jump.
 */
export function applyCharacterAppearance(actor, { characterId = 'new_man', floorId = 'plant_2f', shadow = true, exposureOffset = 0 } = {}) {
    if (!actor?.mesh?.traverse) throw new Error('A loaded character mesh is required.');
    let profile = profileFor(characterId, floorId);
    let visible = true;
    let lastGroundY = actor.frame?.position.y ?? 0;
    const originals = new WeakMap();
    const ownedClones = new WeakSet();
    const records = new Set();
    const shadowMesh = shadow && actor.frame ? contactShadow() : null;
    if (shadowMesh) actor.frame.add(shadowMesh);

    function gradedMaterial(source) {
        if (!source?.isShaderMaterial || !source.fragmentShader?.includes(COLOUR_ANCHOR)) return source;
        if (ownedClones.has(source)) return source;
        let record = originals.get(source);
        if (!record) {
            const fragmentShader = gradeFragmentShader(source.fragmentShader);
            if (!fragmentShader) return source;
            // ShaderMaterial.clone() deep-copies uniforms, which cannot clone
            // the SDK's render-target textures. Copy all material properties
            // through a facade with no uniforms, then share their live
            // descriptors in update(). The source is never modified.
            const copySource = Object.create(source);
            copySource.uniforms = {};
            const clone = new source.constructor().copy(copySource);
            clone.name = `${source.name || 'lcc'}-${characterId}-room-grade`;
            clone.fragmentShader = fragmentShader;
            record = {
                source, clone, sourceVersion: source.version,
                grade: { value: new THREE.Vector4() }, tint: { value: new THREE.Vector3() }
            };
            originals.set(source, record);
            ownedClones.add(clone);
            records.add(record);
            clone.needsUpdate = true;
        }
        return record.clone;
    }

    function update({ grounded = true, visible: nextVisible, floorId: nextFloorId } = {}) {
        if (nextFloorId && nextFloorId !== floorId) {
            floorId = nextFloorId;
            profile = profileFor(characterId, floorId);
            lastGroundY = actor.frame?.position.y ?? 0;
        }
        if (nextVisible !== undefined) visible = Boolean(nextVisible);
        actor.mesh.traverse(child => {
            if (!child.isMesh) return;
            if (Array.isArray(child.material)) child.material = child.material.map(gradedMaterial);
            else child.material = gradedMaterial(child.material);
        });
        // SDK uniforms are updated through their original descriptors. Share those
        // descriptors instead of cloning their textures or streamed values.
        for (const record of records) {
            record.clone.uniforms = { ...record.source.uniforms,
                tonichiCharacterGrade: record.grade, tonichiCharacterTint: record.tint };
            record.grade.value.set(profile.exposure + exposureOffset, profile.saturation, profile.contrast, profile.lift);
            record.tint.value.fromArray(profile.tint);
            if (record.sourceVersion !== record.source.version) {
                record.clone.defines = { ...record.source.defines };
                record.clone.needsUpdate = true;
                record.sourceVersion = record.source.version;
            }
        }
        if (shadowMesh) {
            if (grounded) lastGroundY = actor.frame.position.y;
            shadowMesh.position.y = lastGroundY - actor.frame.position.y + 0.023;
            shadowMesh.visible = visible && actor.frame.visible && grounded;
            shadowMesh.material.uniforms.opacity.value = floorId === 'plant_rooftop' ? 0.18 : 0.23;
        }
    }

    function setFloor(nextFloorId) {
        floorId = nextFloorId;
        profile = profileFor(characterId, floorId);
        lastGroundY = actor.frame?.position.y ?? 0;
        update();
    }

    function dispose() {
        actor.mesh.traverse(child => {
            const originalFor = material => {
                for (const record of records) if (record.clone === material) return record.source;
                return material;
            };
            if (Array.isArray(child.material)) child.material = child.material.map(originalFor);
            else if (child.material) child.material = originalFor(child.material);
        });
        for (const record of records) record.clone.dispose();
        records.clear();
        if (shadowMesh) {
            shadowMesh.removeFromParent();
            shadowMesh.geometry.dispose();
            shadowMesh.material.dispose();
        }
    }

    update();
    return { update, setFloor, setVisible: flag => { visible = Boolean(flag); update(); }, contactShadow: shadowMesh,
        dispose, get profile() { return profile; }, get patchedMaterials() { return records.size; } };
}
