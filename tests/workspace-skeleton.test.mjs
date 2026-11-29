import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Bone, Group, Matrix4, Mesh, Vector3} from '../vendor/three/three.module.js';
import {createSkeletonView} from '../workspace-skeleton.mjs';

// Use the shipped hierarchy without initializing WebGL or loading its textures.
function actualRig() {
  const bytes = readFileSync(new URL('../assets/human/human.glb', import.meta.url));
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const boneIndices = new Set(json.skins.flatMap(skin => skin.joints));
  const nodes = json.nodes.map((def, index) => {
    const node = boneIndices.has(index) ? new Bone() : def.mesh === undefined ? new Group() : new Mesh();
    node.name = def.name;
    if (def.matrix) new Matrix4().fromArray(def.matrix).decompose(node.position, node.quaternion, node.scale);
    if (def.translation) node.position.fromArray(def.translation);
    if (def.rotation) node.quaternion.fromArray(def.rotation);
    if (def.scale) node.scale.fromArray(def.scale);
    return node;
  });
  json.nodes.forEach((def, i) => def.children?.forEach(k => nodes[i].add(nodes[k])));
  const model = new Group();
  json.scenes[json.scene ?? 0].nodes.forEach(i => model.add(nodes[i]));
  return model;
}

test('mesh and skeleton share the real wrist in a turned, moving chair', () => {
  const person = new Group(), model = actualRig();
  person.add(model);
  model.position.set(-.003, -.4, .015);
  const view = createSkeletonView(model, person);
  const proxy = person.getObjectByName('Articulated skeleton');
  const markers = proxy.getObjectByName('Joint centers');
  const skin = model.getObjectByName('Human');
  const wrist = model.getObjectByName('RightHand');
  assert.equal(skin.visible, true);
  assert.equal(proxy.visible, false);

  function checkWrist() {
    view.update();
    person.updateMatrixWorld(true);
    const actual = wrist.getWorldPosition(new Vector3());
    const offset = new Matrix4(), point = new Vector3();
    const errors = Array.from({length: markers.count}, (_, i) => {
      markers.getMatrixAt(i, offset);
      return point.setFromMatrixPosition(offset).applyMatrix4(markers.matrixWorld).distanceTo(actual);
    });
    assert.ok(Math.min(...errors) < 1e-6, 'wrist glyph must coincide with its actual rig joint');
  }
  view.setMode('skeleton');
  assert.equal(skin.visible, false);
  checkWrist();
  person.rotation.y = .73;
  person.position.set(.24, .06, -.17);
  model.getObjectByName('RightArm').rotation.z += .75;
  checkWrist();
  view.setMode('human');
  assert.equal(skin.visible, true);
  assert.equal(proxy.visible, false);
  view.dispose();
  assert.equal(proxy.parent, null);
});
