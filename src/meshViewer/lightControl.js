// The light control of the 3D viewer (viewer.js): a button that swaps the soft
// studio lighting for one point light, and a gimbal to aim it.
//
// The gimbal is a small sphere drawn as seen from the viewer's camera: its
// equator, the meridian through the light, and a handle where the light sits.
// Dragging the handle moves the light over the half of the sphere that faces
// the camera. The light is fixed to the model, not to the camera, so while the
// view turns the handle turns with it, and the lit side stays put on the model.
//
// The controls show only while the pointer is over the page (or a drag is
// under way): a still captured for the poster, and an audience watching the
// slide, see the model alone.
import * as THREE from 'three';

const SIZE = 132;
const CENTRE = SIZE / 2;
const RADIUS = 52;
const RING_STEPS = 72;

const STYLE = `
.dw-light{position:fixed;top:12px;right:12px;display:flex;flex-direction:column;align-items:flex-end;gap:8px;
  font:12px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;color:#f4f4f6;opacity:0;transition:opacity .18s ease;
  user-select:none;-webkit-user-select:none;z-index:2}
html:hover .dw-light,.dw-light.dw-dragging,.dw-light:focus-within{opacity:1}
.dw-light-button{width:38px;height:38px;border-radius:50%;border:1px solid rgba(255,255,255,.18);
  background:rgba(24,24,30,.62);color:#e9e9ee;display:grid;place-items:center;cursor:pointer;padding:0;
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 2px 10px rgba(0,0,0,.25);
  transition:background .15s ease,color .15s ease}
.dw-light-button:hover{background:rgba(40,40,48,.78)}
.dw-light-button[aria-pressed="true"]{color:#ffd166;border-color:rgba(255,209,102,.55)}
.dw-light-button svg{width:20px;height:20px}
.dw-light-panel{display:none;flex-direction:column;gap:6px;padding:10px 12px 12px;border-radius:12px;
  width:${SIZE}px;box-sizing:content-box;
  background:rgba(24,24,30,.62);border:1px solid rgba(255,255,255,.14);
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 4px 18px rgba(0,0,0,.28)}
.dw-light.dw-on .dw-light-panel{display:flex}
.dw-gimbal{width:${SIZE}px;height:${SIZE}px;display:block;cursor:grab;touch-action:none}
.dw-dragging .dw-gimbal{cursor:grabbing}
.dw-light-readout{display:flex;justify-content:space-between;color:rgba(244,244,246,.7);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.dw-light-readout span{display:inline-block;min-width:4.6em}
.dw-light-readout span:last-child{text-align:right}
.dw-light-row{display:flex;align-items:center;gap:8px}
.dw-light-row input{flex:1;width:0;accent-color:#ffd166}
`;

const BULB = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2V16h5v-.2c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z"/></svg>`;

const svg = (tag, attrs) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};

/**
 * Build the control and append it to the page.
 *
 * `state` is { on, direction: THREE.Vector3 (unit, world space), intensity },
 * changed in place; `onChange()` is called after every change. Call
 * `update(camera)` once per frame: the gimbal redraws when the camera or the
 * light has moved.
 */
export function createLightControl(state, onChange) {
  const style = document.createElement('style');
  style.textContent = STYLE;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.className = 'dw-light';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'dw-light-button';
  button.title = 'Point light';
  button.setAttribute('aria-label', 'Point light');
  button.innerHTML = BULB;

  const panel = document.createElement('div');
  panel.className = 'dw-light-panel';

  const gimbal = svg('svg', { class: 'dw-gimbal', viewBox: `0 0 ${SIZE} ${SIZE}`, role: 'slider', 'aria-label': 'Light direction' });
  const sphere = svg('circle', { cx: CENTRE, cy: CENTRE, r: RADIUS, fill: 'rgba(255,255,255,.06)', stroke: 'rgba(255,255,255,.35)', 'stroke-width': 1 });
  const ringsBack = svg('path', { fill: 'none', stroke: 'rgba(255,255,255,.18)', 'stroke-width': 1, 'stroke-dasharray': '2 3' });
  const ringsFront = svg('path', { fill: 'none', stroke: 'rgba(255,255,255,.55)', 'stroke-width': 1.1 });
  const ray = svg('line', { x1: CENTRE, y1: CENTRE, stroke: 'rgba(255,209,102,.8)', 'stroke-width': 1.4 });
  const centre = svg('circle', { cx: CENTRE, cy: CENTRE, r: 2, fill: 'rgba(255,255,255,.6)' });
  const handle = svg('circle', { r: 7, 'stroke-width': 2 });
  gimbal.append(sphere, ringsBack, ringsFront, ray, centre, handle);

  // Two fixed-width fields, so the panel never changes size while the light moves.
  const readout = document.createElement('div');
  readout.className = 'dw-light-readout';
  const azimuthText = document.createElement('span');
  const elevationText = document.createElement('span');
  azimuthText.title = 'Azimuth';
  elevationText.title = 'Elevation';
  readout.append(azimuthText, elevationText);

  const row = document.createElement('label');
  row.className = 'dw-light-row';
  row.textContent = 'Intensity';
  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '40';
  slider.step = '0.5';
  slider.value = String(state.intensity);
  row.appendChild(slider);

  panel.append(gimbal, readout, row);
  root.append(button, panel);
  document.body.appendChild(root);

  const sync = () => {
    root.classList.toggle('dw-on', state.on);
    button.setAttribute('aria-pressed', String(state.on));
  };
  sync();

  button.addEventListener('click', () => {
    state.on = !state.on;
    sync();
    onChange();
    // A focused button would take the presenter's next Space as a click.
    button.blur();
  });
  slider.addEventListener('input', () => {
    state.intensity = Number(slider.value);
    onChange();
  });
  // Arrow keys belong to the deck (they change slides), not to the slider.
  slider.addEventListener('keydown', (event) => { if (event.key.startsWith('Arrow')) slider.blur(); });
  slider.addEventListener('change', () => slider.blur());

  let camera = null;
  const viewToWorld = new THREE.Quaternion();
  const worldToView = new THREE.Quaternion();
  const point = new THREE.Vector3();

  // Aim the light at the point of the camera-facing half sphere under the pointer.
  const aim = (event) => {
    if (!camera) return;
    const rect = gimbal.getBoundingClientRect();
    let x = ((event.clientX - rect.left) * (SIZE / rect.width) - CENTRE) / RADIUS;
    let y = -((event.clientY - rect.top) * (SIZE / rect.height) - CENTRE) / RADIUS;
    const length = Math.hypot(x, y);
    if (length > 0.999) { x *= 0.999 / length; y *= 0.999 / length; }
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    state.direction.set(x, y, z).applyQuaternion(viewToWorld.copy(camera.quaternion)).normalize();
    onChange();
  };
  // The drag is tracked by pointer id, not by capture alone: capture is what
  // keeps it going past the gimbal's edge, but a browser may refuse it.
  let dragging = null;
  gimbal.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    dragging = event.pointerId;
    try { gimbal.setPointerCapture(event.pointerId); } catch { /* moves over the gimbal still aim */ }
    root.classList.add('dw-dragging');
    aim(event);
  });
  gimbal.addEventListener('pointermove', (event) => {
    if (event.pointerId === dragging) aim(event);
  });
  const release = (event) => {
    if (event.pointerId !== dragging) return;
    dragging = null;
    if (gimbal.hasPointerCapture(event.pointerId)) gimbal.releasePointerCapture(event.pointerId);
    root.classList.remove('dw-dragging');
  };
  gimbal.addEventListener('pointerup', release);
  gimbal.addEventListener('pointercancel', release);

  // Project a world direction onto the gimbal: x, y in SVG units, z > 0 facing the camera.
  const project = (v) => {
    point.copy(v).applyQuaternion(worldToView);
    return { x: CENTRE + RADIUS * point.x, y: CENTRE - RADIUS * point.y, z: point.z };
  };
  // A great circle through unit vectors a and b (perpendicular), split into
  // the part in front of the sphere and the part behind it.
  const ring = (a, b, paths) => {
    const v = new THREE.Vector3();
    let last = null;
    for (let i = 0; i <= RING_STEPS; i += 1) {
      const t = (i / RING_STEPS) * Math.PI * 2;
      const p = project(v.copy(a).multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t)));
      if (last) paths[(last.z + p.z) / 2 >= 0 ? 'front' : 'back'] += `M${last.x.toFixed(1)} ${last.y.toFixed(1)}L${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      last = p;
    }
  };

  const X = new THREE.Vector3(1, 0, 0);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(0, 0, 1);
  const horizontal = new THREE.Vector3();
  let drawn = '';

  function update(cam) {
    camera = cam;
    if (!state.on) return;
    const d = state.direction;
    const key = `${cam.quaternion.toArray().map((n) => n.toFixed(4))}|${d.toArray().map((n) => n.toFixed(4))}`;
    if (key === drawn) return;
    drawn = key;
    worldToView.copy(cam.quaternion).invert();

    const paths = { front: '', back: '' };
    ring(X, Z, paths); // the equator
    horizontal.set(d.x, 0, d.z);
    if (horizontal.lengthSq() < 1e-6) horizontal.set(1, 0, 0);
    ring(horizontal.normalize(), Y, paths); // the meridian through the light
    ringsFront.setAttribute('d', paths.front);
    ringsBack.setAttribute('d', paths.back);

    const p = project(d);
    const facing = p.z >= 0;
    handle.setAttribute('cx', p.x.toFixed(1));
    handle.setAttribute('cy', p.y.toFixed(1));
    handle.setAttribute('fill', facing ? '#ffd166' : 'rgba(255,209,102,.25)');
    handle.setAttribute('stroke', facing ? 'rgba(255,255,255,.9)' : 'rgba(255,209,102,.6)');
    ray.setAttribute('x2', p.x.toFixed(1));
    ray.setAttribute('y2', p.y.toFixed(1));
    ray.setAttribute('stroke-dasharray', facing ? '' : '2 3');

    const azimuth = THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z));
    const elevation = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(d.y, -1, 1)));
    // A true minus sign is as wide as the digits, so the text keeps one width.
    const degrees = (n) => `${Math.round(n) < 0 ? '\u2212' : ''}${Math.abs(Math.round(n))}°`;
    azimuthText.textContent = `az ${degrees(azimuth)}`;
    elevationText.textContent = `el ${degrees(elevation)}`;
  }

  /** Whether the controls are showing (pointer over the page, or dragging). */
  const visible = () => root.matches('html:hover .dw-light') || root.classList.contains('dw-dragging');

  return { update, visible };
}
