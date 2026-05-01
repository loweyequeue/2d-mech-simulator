/* ================================================================
   MECHANISM TESTER - app.js
   ================================================================ */
'use strict';

const DEFAULT_COLORS = ['#4a90e2','#e85d5d','#50c878','#f5a623','#9b59b6','#1abc9c','#e67e22','#e91e63'];
const DEFAULT_SCALE  = 80;
const SNAP_DIST_PX   = 15;
const MIN_SHAPE_SIZE = 0.15;
const SIM_VEL_ITER   = 8;
const SIM_POS_ITER   = 3;

const APP = {
  canvas: null, ctx: null,
  world: null, groundBody: null,
  bodies: [], joints: [],
  nextId: 1, colorIndex: 0,
  camera: { x: 0, y: 0, scale: DEFAULT_SCALE },
  logicalW: 800, logicalH: 600,
  cameraReady: false,
  tool: 'select',
  selectedId: null, selectedType: null,
  drag: null, preview: null,
  snapGuides: [],
  simRunning: false, savedState: null, lastTime: 0, rafHandle: null,
  gravityOn: false,
  mouse: { x: 0, y: 0, wx: 0, wy: 0 },
};

function initPhysics() {
  APP.world = planck.World({ gravity: planck.Vec2(0, 0) });
  APP.groundBody = APP.world.createBody({ type: 'static', position: planck.Vec2(0, 0) });
}

function setGravity(on) {
  APP.gravityOn = on;
  APP.world.setGravity(planck.Vec2(0, on ? -10 : 0));
}

function w2s(wx, wy) {
  const c = APP.camera;
  return { x: c.x + wx * c.scale, y: c.y - wy * c.scale };
}
function s2w(sx, sy) {
  const c = APP.camera;
  return { x: (sx - c.x) / c.scale, y: -(sy - c.y) / c.scale };
}
function zoomAt(sx, sy, factor) {
  const c = APP.camera;
  const w = s2w(sx, sy);
  c.scale = Math.max(10, Math.min(800, c.scale * factor));
  c.x = sx - w.x * c.scale;
  c.y = sy + w.y * c.scale;
}
function resetCamera() {
  APP.camera.x = APP.logicalW / 2;
  APP.camera.y = APP.logicalH / 2;
  APP.camera.scale = DEFAULT_SCALE;
}

function getBodyById(id) { return APP.bodies.find(b => b.id === id); }
function getJointById(id) { return APP.joints.find(j => j.id === id); }

function getBodyPos(bd) {
  if (APP.simRunning && bd.body) {
    const p = bd.body.getPosition();
    return { x: p.x, y: p.y, angle: bd.body.getAngle() };
  }
  return { x: bd.ex, y: bd.ey, angle: bd.ea };
}
function nextColor() {
  return DEFAULT_COLORS[(APP.colorIndex++) % DEFAULT_COLORS.length];
}
function newId() { return 'id_' + (APP.nextId++); }
function rotateVec(x, y, a) {
  const c = Math.cos(a), s = Math.sin(a);
  return { x: c*x - s*y, y: s*x + c*y };
}

function createBodyData(shapeType, ex, ey, shapeParams, opts) {
  opts = opts || {};
  const id = newId();
  const color = opts.color || nextColor();
  const body = APP.world.createBody({
    type: opts.isStatic ? 'static' : 'dynamic',
    position: planck.Vec2(ex, ey),
    angle: opts.angle || 0,
    linearDamping: 0.05,
    angularDamping: 0.05,
  });
  const shape = shapeType === 'box'
    ? planck.Box(shapeParams.w / 2, shapeParams.h / 2)
    : planck.Circle(shapeParams.r);
  body.createFixture({ shape: shape, density: opts.density||1, friction: opts.friction||0.5, restitution: opts.restitution||0.2, filterMaskBits: 0 });
  const bd = {
    id: id, body: body, shapeType: shapeType,
    shapeParams: Object.assign({}, shapeParams),
    ex: ex, ey: ey, ea: opts.angle || 0,
    color: color, zIndex: opts.zIndex || 0,
    label: opts.label || (shapeType==='box' ? 'Rectangle' : 'Circle'),
    isStatic: opts.isStatic || false,
    ignoreGravity: opts.ignoreGravity || false,
    density: opts.density || 1,
    friction: opts.friction || 0.5,
    restitution: opts.restitution || 0.2,
  };
  APP.bodies.push(bd);
  return bd;
}

function deleteBody(id) {
  const idx = APP.bodies.findIndex(function(b){ return b.id === id; });
  if (idx < 0) return;
  const bd = APP.bodies[idx];
  APP.joints.filter(function(j){ return j.bodyAId===id || j.bodyBId===id; }).forEach(function(j){ deleteJoint(j.id); });
  if (bd.body) APP.world.destroyBody(bd.body);
  APP.bodies.splice(idx, 1);
  if (APP.selectedId === id) { APP.selectedId = null; APP.selectedType = null; }
}

function updateBodyInPlanck(bd) {
  if (!bd.body) return;
  bd.body.setPosition(planck.Vec2(bd.ex, bd.ey));
  bd.body.setAngle(bd.ea);
  bd.body.setLinearVelocity(planck.Vec2(0, 0));
  bd.body.setAngularVelocity(0);
  bd.body.setAwake(true);
}

function rebuildBodyFixture(bd) {
  var f = bd.body.getFixtureList();
  while (f) { var nxt = f.getNext(); bd.body.destroyFixture(f); f = nxt; }
  const shape = bd.shapeType === 'box'
    ? planck.Box(bd.shapeParams.w / 2, bd.shapeParams.h / 2)
    : planck.Circle(bd.shapeParams.r);
  bd.body.createFixture({ shape: shape, density: bd.density, friction: bd.friction, restitution: bd.restitution, filterMaskBits: 0 });
}

function computeLocalAnchor(body, wx, wy) {
  const lp = body.getLocalPoint(planck.Vec2(wx, wy));
  return { x: lp.x, y: lp.y };
}

function getJointWorldAnchor(jd) {
  if (jd.bodyAId === 'world') return { x: jd.laA.x, y: jd.laA.y };
  const bd = getBodyById(jd.bodyAId);
  if (!bd) return { x: 0, y: 0 };
  const pos = getBodyPos(bd);
  const rot = rotateVec(jd.laA.x, jd.laA.y, pos.angle);
  return { x: pos.x + rot.x, y: pos.y + rot.y };
}

function createJointData(type, bodyAId, bodyBId, anchorWX, anchorWY, opts) {
  opts = opts || {};
  const id = newId();
  const bdA = bodyAId === 'world' ? null : getBodyById(bodyAId);
  const bdB = getBodyById(bodyBId);
  if (!APP.simRunning) {
    if (bdA) updateBodyInPlanck(bdA);
    if (bdB) updateBodyInPlanck(bdB);
  }
  const bodyA = bodyAId === 'world' ? APP.groundBody : bdA.body;
  const bodyB = bdB.body;
  const laA = computeLocalAnchor(bodyA, anchorWX, anchorWY);
  const laB = computeLocalAnchor(bodyB, anchorWX, anchorWY);
  var joint = null;
  try {
    if (type === 'pivot' || type === 'motor') {
      joint = APP.world.createJoint(planck.RevoluteJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(laA.x, laA.y),
        localAnchorB: planck.Vec2(laB.x, laB.y),
        collideConnected: false,
        enableMotor: type === 'motor',
        motorSpeed: opts.motorSpeed || 3,
        maxMotorTorque: opts.maxTorque || 1000,
      }));
    } else if (type === 'slider') {
      const axisAngle = opts.axisAngle || 0;
      const bodyAAngle = bodyAId === 'world' ? 0 : getBodyById(bodyAId).ea;
      const worldAxis = { x: Math.cos(axisAngle), y: Math.sin(axisAngle) };
      const localAxis = rotateVec(worldAxis.x, worldAxis.y, -bodyAAngle);
      joint = APP.world.createJoint(planck.PrismaticJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(laA.x, laA.y),
        localAnchorB: planck.Vec2(laB.x, laB.y),
        localAxisA: planck.Vec2(localAxis.x, localAxis.y),
        collideConnected: false,
        enableMotor: opts.sliderMotorOn || false,
        motorSpeed: opts.sliderSpeed || 1,
        maxMotorForce: opts.maxForce || 500,
      }));
    } else if (type === 'weld') {
      joint = APP.world.createJoint(planck.WeldJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(laA.x, laA.y),
        localAnchorB: planck.Vec2(laB.x, laB.y),
        collideConnected: false,
        referenceAngle: bodyB.getAngle() - bodyA.getAngle(),
      }));
    }
  } catch(e) { throw new Error('Physics joint error: ' + e.message); }
  const jd = {
    id: id, joint: joint, type: type, bodyAId: bodyAId, bodyBId: bodyBId,
    laA: laA, laB: laB,
    motorOn: type === 'motor',
    motorSpeed: opts.motorSpeed || 3,
    maxTorque: opts.maxTorque || 1000,
    axisAngle: opts.axisAngle || 0,
    sliderMotorOn: opts.sliderMotorOn || false,
    sliderSpeed: opts.sliderSpeed || 1,
    maxForce: opts.maxForce || 500,
    referenceAngle: type === 'weld' ? (bodyB.getAngle() - bodyA.getAngle()) : 0,
    lockedToWorld: false,
    _unlockedBodyAId: null,
    _unlockedLaA: null,
  };
  APP.joints.push(jd);
  return jd;
}

function deleteJoint(id) {
  const idx = APP.joints.findIndex(function(j){ return j.id === id; });
  if (idx < 0) return;
  const jd = APP.joints[idx];
  if (jd.joint) { try { APP.world.destroyJoint(jd.joint); } catch(e) {} }
  APP.joints.splice(idx, 1);
  if (APP.selectedId === id) { APP.selectedId = null; APP.selectedType = null; }
}

function rebuildJoint(jd) {
  if (jd.joint) { try { APP.world.destroyJoint(jd.joint); } catch(e) {} jd.joint = null; }
  const bodyA = jd.bodyAId === 'world' ? APP.groundBody : (getBodyById(jd.bodyAId) || {}).body;
  const bodyB = (getBodyById(jd.bodyBId) || {}).body;
  if (!bodyA || !bodyB) return;
  try {
    if (jd.type === 'slider') {
      const worldAxis = { x: Math.cos(jd.axisAngle), y: Math.sin(jd.axisAngle) };
      const bodyAAngle = jd.bodyAId === 'world' ? 0 : ((getBodyById(jd.bodyAId) || {}).ea || 0);
      const localAxis = rotateVec(worldAxis.x, worldAxis.y, -bodyAAngle);
      jd.joint = APP.world.createJoint(planck.PrismaticJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(jd.laA.x, jd.laA.y),
        localAnchorB: planck.Vec2(jd.laB.x, jd.laB.y),
        localAxisA: planck.Vec2(localAxis.x, localAxis.y),
        collideConnected: false,
        enableMotor: jd.sliderMotorOn, motorSpeed: jd.sliderSpeed, maxMotorForce: jd.maxForce,
      }));
    } else if (jd.type === 'weld') {
      jd.joint = APP.world.createJoint(planck.WeldJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(jd.laA.x, jd.laA.y),
        localAnchorB: planck.Vec2(jd.laB.x, jd.laB.y),
        collideConnected: false,
        referenceAngle: bodyB.getAngle() - bodyA.getAngle(),
      }));
    } else {
      jd.joint = APP.world.createJoint(planck.RevoluteJoint({
        bodyA: bodyA, bodyB: bodyB,
        localAnchorA: planck.Vec2(jd.laA.x, jd.laA.y),
        localAnchorB: planck.Vec2(jd.laB.x, jd.laB.y),
        collideConnected: false,
        enableMotor: jd.type === 'motor' && jd.motorOn,
        motorSpeed: jd.motorSpeed, maxMotorTorque: jd.maxTorque,
      }));
    }
  } catch(e) { console.warn('rebuildJoint failed', e); }
}

function computeSnap(wx, wy) {
  const snapDistW = SNAP_DIST_PX / APP.camera.scale;
  var snapX = wx, snapY = wy, guides = [];
  for (var i=0; i<APP.bodies.length; i++) {
    const bd = APP.bodies[i];
    const pos = getBodyPos(bd);
    if (Math.abs(wy - pos.y) < snapDistW) { snapY = pos.y; guides.push({ type: 'h', value: pos.y }); }
    if (Math.abs(wx - pos.x) < snapDistW) { snapX = pos.x; guides.push({ type: 'v', value: pos.x }); }
  }
  return { x: snapX, y: snapY, guides: guides };
}

function hitTestBodies(wx, wy) {
  var hits = [];
  for (var i = 0; i < APP.bodies.length; i++) {
    const bd = APP.bodies[i];
    const pos = getBodyPos(bd);
    const dx = wx - pos.x, dy = wy - pos.y;
    const cos = Math.cos(-pos.angle), sin = Math.sin(-pos.angle);
    const lx = cos*dx - sin*dy, ly = sin*dx + cos*dy;
    var inside = bd.shapeType === 'box'
      ? Math.abs(lx) <= bd.shapeParams.w/2 && Math.abs(ly) <= bd.shapeParams.h/2
      : Math.hypot(lx, ly) <= bd.shapeParams.r;
if (inside) hits.push(bd);
  }
  return hits.sort(function(a,b){ return b.zIndex - a.zIndex; });
}

function hitTestJoints(wx, wy) {
  const sp = w2s(wx, wy);
  return APP.joints.filter(function(jd) {
    const a = getJointWorldAnchor(jd);
    const as_ = w2s(a.x, a.y);
    return Math.hypot(as_.x - sp.x, as_.y - sp.y) < 10;
  });
}

function getCSSVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function hexToRgba(hex, alpha) {
  if (!hex || hex.length < 7) return 'rgba(100,100,200,' + alpha + ')';
  const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

function renderGrid(ctx, w, h) {
  const topLeft  = s2w(0, 0);
  const botRight = s2w(w, h);
  const minor = 1.0, major = 5.0;
  const startX = Math.floor(topLeft.x / minor) * minor;
  const endX   = Math.ceil(botRight.x / minor) * minor;
  const startY = Math.floor(botRight.y / minor) * minor;
  const endY   = Math.ceil(topLeft.y / minor) * minor;
  ctx.lineWidth = 1;
  ctx.strokeStyle = getCSSVar('--grid-minor');
  ctx.beginPath();
  for (var x = startX; x <= endX; x += minor) {
    if (Math.abs(x % major) < 0.001) continue;
    const sx = w2s(x, 0).x; ctx.moveTo(sx, 0); ctx.lineTo(sx, h);
  }
  for (var y = startY; y <= endY; y += minor) {
    if (Math.abs(y % major) < 0.001) continue;
    const sy = w2s(0, y).y; ctx.moveTo(0, sy); ctx.lineTo(w, sy);
  }
  ctx.stroke();
  ctx.strokeStyle = getCSSVar('--grid-major');
  ctx.beginPath();
  for (var x2 = Math.floor(topLeft.x/major)*major; x2 <= endX; x2 += major) {
    if (Math.abs(x2) < 0.001) continue;
    const sx2 = w2s(x2, 0).x; ctx.moveTo(sx2, 0); ctx.lineTo(sx2, h);
  }
  for (var y2 = Math.floor(botRight.y/major)*major; y2 <= endY; y2 += major) {
    if (Math.abs(y2) < 0.001) continue;
    const sy2 = w2s(0, y2).y; ctx.moveTo(0, sy2); ctx.lineTo(w, sy2);
  }
  ctx.stroke();
  ctx.strokeStyle = getCSSVar('--grid-axis');
  ctx.lineWidth = 1.5;
  const o = w2s(0, 0);
  ctx.beginPath();
  ctx.moveTo(o.x, 0); ctx.lineTo(o.x, h);
  ctx.moveTo(0, o.y); ctx.lineTo(w, o.y);
  ctx.stroke();
}

function renderBody(ctx, bd, isSelected) {
  const pos = getBodyPos(bd);
  const sp = w2s(pos.x, pos.y);
  const sc = APP.camera.scale;
  const isBlueprint = document.documentElement.dataset.theme === 'blueprint';
  ctx.save();
  ctx.translate(sp.x, sp.y);
  ctx.rotate(-pos.angle);
  if (isBlueprint) {
    ctx.strokeStyle = isSelected ? '#ffffff' : (bd.isStatic ? '#7aafd4' : '#4a9eff');
    ctx.lineWidth = isSelected ? 2.5 : 1.5;
    ctx.setLineDash(bd.isStatic ? [5, 3] : []);
    ctx.fillStyle = isSelected ? 'rgba(74,158,255,0.1)' : 'rgba(74,158,255,0.04)';
  } else {
    ctx.fillStyle = hexToRgba(bd.color, bd.isStatic ? 0.45 : 0.7);
    ctx.strokeStyle = isSelected ? '#ffffff' : bd.color;
    ctx.lineWidth = isSelected ? 2.5 : 1.5;
    ctx.setLineDash([]);
  }
  if (bd.shapeType === 'box') {
    const hw = bd.shapeParams.w / 2 * sc, hh = bd.shapeParams.h / 2 * sc;
    ctx.beginPath(); ctx.rect(-hw, -hh, hw*2, hh*2);
    ctx.fill(); ctx.stroke();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = isBlueprint ? 'rgba(74,158,255,0.25)' : hexToRgba(bd.color, 0.35);
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(-hw, 0); ctx.lineTo(hw, 0);
    ctx.moveTo(0, -hh); ctx.lineTo(0, hh);
    ctx.stroke();
  } else {
    const r = bd.shapeParams.r * sc;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI*2);
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = isBlueprint ? 'rgba(74,158,255,0.4)' : hexToRgba(bd.color, 0.6);
    ctx.lineWidth = 1; ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(0,0); ctx.lineTo(r,0); ctx.stroke();
    ctx.setLineDash([3,3]); ctx.lineWidth = 0.5;
    ctx.strokeStyle = isBlueprint ? 'rgba(74,158,255,0.25)' : hexToRgba(bd.color, 0.35);
    ctx.beginPath();
    ctx.moveTo(-r,0); ctx.lineTo(r,0);
    ctx.moveTo(0,-r); ctx.lineTo(0,r);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  const labelPx = Math.max(8, Math.min(11, sc * 0.14));
  if (sc > 30 && bd.label) {
    ctx.fillStyle = isBlueprint ? 'rgba(74,158,255,0.8)' : 'rgba(255,255,255,0.8)';
    ctx.font = labelPx + 'px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(bd.label, 0, 0);
  }
  ctx.restore();
}

function renderJoint(ctx, jd, isSelected) {
  const anchor = getJointWorldAnchor(jd);
  const sp = w2s(anchor.x, anchor.y);
  // Type-specific colors: pivot=cyan, motor=orange, slider=lime
  const TYPE_COL = { pivot: '#00d4ff', motor: '#ff8800', slider: '#44ff88', weld: '#dd44ff' };
  const col = TYPE_COL[jd.type] || '#ffffff';
  const selCol = '#ffffff';
  const drawCol = isSelected ? selCol : col;

  // Connection lines to body centers
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = col + '88';
  var bodyIds = [jd.bodyAId, jd.bodyBId];
  for (var i = 0; i < bodyIds.length; i++) {
    if (bodyIds[i] === 'world') continue;
    const b = getBodyById(bodyIds[i]);
    if (b) {
      const pb = getBodyPos(b);
      const sb = w2s(pb.x, pb.y);
      ctx.beginPath(); ctx.moveTo(sp.x, sp.y); ctx.lineTo(sb.x, sb.y); ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  ctx.restore();

  ctx.save();
if (jd.type === 'pivot' || jd.type === 'motor') {
    const R = isSelected ? 18 : 15;
    // Dark background circle
    ctx.beginPath(); ctx.arc(sp.x, sp.y, R, 0, Math.PI*2);
    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fill();
    // Colored ring
    ctx.strokeStyle = drawCol; ctx.lineWidth = isSelected ? 3 : 2.5;
    ctx.stroke();
    // Crosshairs
    ctx.strokeStyle = drawCol; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(sp.x - R + 4, sp.y); ctx.lineTo(sp.x + R - 4, sp.y);
    ctx.moveTo(sp.x, sp.y - R + 4); ctx.lineTo(sp.x, sp.y + R - 4);
    ctx.stroke();
    ctx.globalAlpha = 1;
    // Center dot
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI*2);
    ctx.fillStyle = drawCol; ctx.fill();
    // Motor arc + arrow
    if (jd.type === 'motor') {
      const MR = R + 8, spd = jd.motorSpeed || 3;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, MR, -0.5, Math.PI - 0.5, spd < 0);
      ctx.strokeStyle = drawCol; ctx.lineWidth = 2.5; ctx.stroke();
      const endA = spd >= 0 ? Math.PI - 0.5 : -0.5;
      const hx = sp.x + Math.cos(endA)*MR, hy = sp.y + Math.sin(endA)*MR;
      const ta = endA + (spd >= 0 ? Math.PI/2 : -Math.PI/2);
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx + Math.cos(ta-0.5)*8, hy + Math.sin(ta-0.5)*8);
      ctx.lineTo(hx + Math.cos(ta+0.5)*8, hy + Math.sin(ta+0.5)*8);
      ctx.closePath(); ctx.fillStyle = drawCol; ctx.fill();
    }
    // Label inside circle
    ctx.fillStyle = drawCol; ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(jd.type === 'motor' ? 'M' : 'P', sp.x, sp.y);
  } else if (jd.type === 'slider') {
    const axisLen = 90;
    const ax = Math.cos(jd.axisAngle), ay = -Math.sin(jd.axisAngle);
    // Rail line
    ctx.strokeStyle = drawCol + 'aa'; ctx.lineWidth = 2.5;
    ctx.setLineDash([8, 4]);
    ctx.beginPath();
    ctx.moveTo(sp.x - ax*axisLen, sp.y - ay*axisLen);
    ctx.lineTo(sp.x + ax*axisLen, sp.y + ay*axisLen);
    ctx.stroke(); ctx.setLineDash([]);
    // Rail end ticks
    for (var t = -1; t <= 1; t += 2) {
      const ex = sp.x + ax*axisLen*t, ey = sp.y + ay*axisLen*t;
      ctx.strokeStyle = drawCol; ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(ex - ay*8, ey + ax*8);
      ctx.lineTo(ex + ay*8, ey - ax*8);
      ctx.stroke();
    }
    // Slider block
    ctx.save(); ctx.translate(sp.x, sp.y); ctx.rotate(-jd.axisAngle);
    ctx.beginPath(); ctx.rect(-15, -10, 30, 20);
    ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fill();
    ctx.strokeStyle = drawCol; ctx.lineWidth = isSelected ? 3 : 2.5; ctx.stroke();
    // Center dot
    ctx.beginPath(); ctx.arc(0, 0, 3.5, 0, Math.PI*2);
    ctx.fillStyle = drawCol; ctx.fill();
    // Label
    ctx.fillStyle = drawCol; ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('S', 0, 0);
    ctx.restore();
    // Slider motor arrows
    if (jd.sliderMotorOn) {
      const D = 35, dir = jd.sliderSpeed >= 0 ? 1 : -1;
      ctx.strokeStyle = drawCol; ctx.lineWidth = 2.5;
      for (var s = -1; s <= 1; s += 2) {
        const ox = sp.x + ax*D*s*dir, oy = sp.y + ay*D*s*dir;
        ctx.beginPath();
        ctx.moveTo(ox - ax*7*s, oy - ay*7*s);
        ctx.lineTo(ox, oy);
        ctx.lineTo(ox - ax*7*s + ay*5*s, oy - ay*7*s - ax*5*s);
        ctx.stroke();
      }
    }
  } else if (jd.type === 'weld') {
    const R = isSelected ? 13 : 11;
    // Diamond shape
    ctx.beginPath();
    ctx.moveTo(sp.x,      sp.y - R);
    ctx.lineTo(sp.x + R,  sp.y);
    ctx.lineTo(sp.x,      sp.y + R);
    ctx.lineTo(sp.x - R,  sp.y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fill();
    ctx.strokeStyle = drawCol; ctx.lineWidth = isSelected ? 3 : 2.5; ctx.stroke();
    // Center dot
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 3, 0, Math.PI*2);
    ctx.fillStyle = drawCol; ctx.fill();
    // Label
    ctx.fillStyle = drawCol; ctx.font = 'bold 11px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('W', sp.x, sp.y);
  }
  ctx.restore();
}

function renderSnap(ctx, w, h, guides) {
  if (!guides.length) return;
  ctx.save();
  ctx.strokeStyle = getCSSVar('--accent');
  ctx.lineWidth = 1; ctx.setLineDash([4,4]); ctx.globalAlpha = 0.5;
  for (var i=0; i<guides.length; i++) {
    const g = guides[i];
    if (g.type === 'h') {
      const sy = w2s(0, g.value).y;
      ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(w, sy); ctx.stroke();
    } else {
      const sx = w2s(g.value, 0).x;
      ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke();
    }
  }
  ctx.restore();
}

function renderPreview(ctx) {
  const p = APP.preview;
  if (!p) return;
  ctx.save();
  ctx.strokeStyle = getCSSVar('--accent');
  ctx.fillStyle = getCSSVar('--accent') + '22';
  ctx.lineWidth = 1.5; ctx.setLineDash([4,4]);
  if (p.tool === 'addBox') {
    const s1 = w2s(p.startWX, p.startWY), s2 = w2s(p.endWX, p.endWY);
    ctx.beginPath(); ctx.rect(Math.min(s1.x,s2.x), Math.min(s1.y,s2.y), Math.abs(s2.x-s1.x), Math.abs(s2.y-s1.y));
    ctx.fill(); ctx.stroke();
  } else if (p.tool === 'addCircle') {
    const c = w2s(p.startWX, p.startWY);
    const r = Math.hypot(p.endWX-p.startWX, p.endWY-p.startWY) * APP.camera.scale;
    ctx.beginPath(); ctx.arc(c.x, c.y, Math.max(r,2), 0, Math.PI*2);
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

function renderJointCursor(ctx) {
  const t = APP.tool;
  if (t !== 'addPivot' && t !== 'addMotor' && t !== 'addSlider' && t !== 'addWeld') return;
  const sx = APP.mouse.x, sy = APP.mouse.y;
  ctx.save();
  ctx.strokeStyle = getCSSVar('--accent');
  ctx.lineWidth = 1.5; ctx.setLineDash([3,3]);
  ctx.beginPath(); ctx.arc(sx, sy, 8, 0, Math.PI*2);
  ctx.stroke();
  if (t === 'addSlider') {
    ctx.beginPath(); ctx.moveTo(sx-20, sy); ctx.lineTo(sx+20, sy); ctx.stroke();
  }
  ctx.restore();
}

function render() {
  const canvas = APP.canvas, ctx = APP.ctx;
  const w = APP.logicalW, h = APP.logicalH;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = getCSSVar('--canvas-bg');
  ctx.fillRect(0, 0, w, h);
  renderGrid(ctx, w, h);
  var sorted = APP.bodies.slice().sort(function(a,b){ return a.zIndex - b.zIndex; });
  for (var i=0; i<sorted.length; i++) {
    renderBody(ctx, sorted[i], APP.selectedId === sorted[i].id && APP.selectedType === 'body');
  }
  for (var j=0; j<APP.joints.length; j++) {
    renderJoint(ctx, APP.joints[j], APP.selectedId === APP.joints[j].id && APP.selectedType === 'joint');
  }
  renderSnap(ctx, w, h, APP.snapGuides);
  renderPreview(ctx);
  renderJointCursor(ctx);
  if (APP.simRunning) {
    ctx.save();
    ctx.beginPath(); ctx.arc(w-14, 14, 6, 0, Math.PI*2);
    ctx.fillStyle = '#4caf50'; ctx.fill();
    ctx.restore();
  }
}

function simStep(ts) {
  if (!APP.simRunning) return;
  const dt = Math.min((ts - APP.lastTime) / 1000, 1/30);
  APP.lastTime = ts;
  APP.world.step(dt, SIM_VEL_ITER, SIM_POS_ITER);
  render();
  APP.rafHandle = requestAnimationFrame(simStep);
}

function startSim() {
  if (APP.simRunning) return;
  APP.savedState = serializeScene();
  for (var i=0; i<APP.bodies.length; i++) {
    const bd = APP.bodies[i];
    bd.body.setType(bd.isStatic ? 'static' : 'dynamic');
    bd.body.setGravityScale(bd.ignoreGravity ? 0 : 1);
    updateBodyInPlanck(bd);
  }
  APP.simRunning = true;
  APP.lastTime = performance.now();
  document.getElementById('topbar').classList.add('sim-running');
  APP.rafHandle = requestAnimationFrame(simStep);
}

function pauseSim() {
  if (!APP.simRunning) return;
  APP.simRunning = false;
  document.getElementById('topbar').classList.remove('sim-running');
  if (APP.rafHandle) { cancelAnimationFrame(APP.rafHandle); APP.rafHandle = null; }
  render();
}

function resetSim() {
  pauseSim();
  if (APP.savedState) { loadScene(APP.savedState, false); APP.savedState = null; }
  render();
}

function stepOnce() {
  if (APP.simRunning) return;
  for (var i=0; i<APP.bodies.length; i++) {
    const bd = APP.bodies[i];
    bd.body.setType(bd.isStatic ? 'static' : 'dynamic');
    updateBodyInPlanck(bd);
  }
  APP.world.step(1/60, SIM_VEL_ITER, SIM_POS_ITER);
  for (var j=0; j<APP.bodies.length; j++) {
    const bd = APP.bodies[j];
    if (!bd.isStatic) {
      const p = bd.body.getPosition();
      bd.ex = p.x; bd.ey = p.y; bd.ea = bd.body.getAngle();
    }
  }
  render();
}

function setTool(name) {
  APP.tool = name;
  APP.preview = null;
  APP.snapGuides = [];
  document.querySelectorAll('.tool-btn[data-tool]').forEach(function(btn) {
    btn.classList.toggle('active', btn.dataset.tool === name);
  });
  APP.canvas.className = '';
  if (name !== 'select') APP.canvas.classList.add('tool-' + name);
  const hints = {
    addBox: 'Drag to place a rectangle',
    addCircle: 'Drag to place a circle (center to edge)',
    addPivot: 'Click on 1 or 2 overlapping shapes for a pivot joint',
    addMotor: 'Click on 1 or 2 overlapping shapes for a motor joint',
    addSlider: 'Click on 1 or 2 overlapping shapes for a slider joint',
    addWeld: 'Click on 2 overlapping shapes to weld them together',
    delete: 'Click a shape or joint to delete it',
    pan: 'Drag to pan — or hold middle mouse button',
  };
  setStatus(hints[name] || '');
}

function getCanvasPos(e) {
  const rect = APP.canvas.getBoundingClientRect();
  const scaleX = APP.logicalW / rect.width;
  const scaleY = APP.logicalH / rect.height;
  return { sx: (e.clientX - rect.left) * scaleX, sy: (e.clientY - rect.top) * scaleY };
}

function handleMouseDown(e) {
  if (e.button === 1) {
    e.preventDefault();
    APP.drag = { type: 'pan', startX: e.clientX, startY: e.clientY, camX: APP.camera.x, camY: APP.camera.y };
    APP.canvas.classList.add('dragging');
    return;
  }
  if (e.button !== 0) return;
  const cp = getCanvasPos(e);
  const wp = s2w(cp.sx, cp.sy);
  const tool = APP.tool;
  if (tool === 'pan') {
    APP.drag = { type: 'pan', startX: e.clientX, startY: e.clientY, camX: APP.camera.x, camY: APP.camera.y };
    APP.canvas.classList.add('dragging');
    return;
  }
  if (tool === 'select') {
    const hitJ = hitTestJoints(wp.x, wp.y);
    if (hitJ.length) { APP.selectedId = hitJ[0].id; APP.selectedType = 'joint'; updatePropsPanel(); render(); return; }
    const hitB = hitTestBodies(wp.x, wp.y);
    if (hitB.length) {
      APP.selectedId = hitB[0].id; APP.selectedType = 'body';
      updatePropsPanel();
      if (!APP.simRunning) {
        const pos = getBodyPos(hitB[0]);
        APP.drag = { type: 'move', bodyId: hitB[0].id, startWX: wp.x, startWY: wp.y, bx0: pos.x, by0: pos.y };
      }
      render(); return;
    }
    APP.selectedId = null; APP.selectedType = null;
    updatePropsPanel(); render(); return;
  }
  if (tool === 'addBox' || tool === 'addCircle') {
    APP.drag = { type: 'place', tool: tool, startWX: wp.x, startWY: wp.y };
    APP.preview = { tool: tool, startWX: wp.x, startWY: wp.y, endWX: wp.x, endWY: wp.y };
    return;
  }
  if (tool === 'addPivot' || tool === 'addMotor' || tool === 'addSlider' || tool === 'addWeld') {
    if (APP.simRunning) { setStatus('Stop simulation first'); return; }
    const snapped = computeSnap(wp.x, wp.y);
    const jointType = { addPivot: 'pivot', addMotor: 'motor', addSlider: 'slider', addWeld: 'weld' }[tool];
    placeJoint(jointType, snapped.x, snapped.y);
    return;
  }
  if (tool === 'delete') {
    const hitJ = hitTestJoints(wp.x, wp.y);
    if (hitJ.length) { deleteJoint(hitJ[0].id); updatePropsPanel(); render(); return; }
    const hitB = hitTestBodies(wp.x, wp.y);
    if (hitB.length) { deleteBody(hitB[0].id); updatePropsPanel(); render(); return; }
  }
}

function handleMouseMove(e) {
  const cp = getCanvasPos(e);
  const wp = s2w(cp.sx, cp.sy);
  APP.mouse = { x: cp.sx, y: cp.sy, wx: wp.x, wy: wp.y };
  if (APP.drag) {
    if (APP.drag.type === 'pan') {
      APP.camera.x = APP.drag.camX + (e.clientX - APP.drag.startX);
      APP.camera.y = APP.drag.camY + (e.clientY - APP.drag.startY);
      render(); return;
    }
    if (APP.drag.type === 'move' && !APP.simRunning) {
      const bd = getBodyById(APP.drag.bodyId);
      if (bd) {
        bd.ex = APP.drag.bx0 + (wp.x - APP.drag.startWX);
        bd.ey = APP.drag.by0 + (wp.y - APP.drag.startWY);
        updateBodyInPlanck(bd);
      }
      render(); return;
    }
    if (APP.drag.type === 'place') {
      APP.preview = { tool: APP.drag.tool, startWX: APP.drag.startWX, startWY: APP.drag.startWY, endWX: wp.x, endWY: wp.y };
      render(); return;
    }
  }
  const t = APP.tool;
  if (t === 'addPivot' || t === 'addMotor' || t === 'addSlider' || t === 'addWeld') {
    APP.snapGuides = computeSnap(wp.x, wp.y).guides;
  } else { APP.snapGuides = []; }
  if (!APP.simRunning) render();
}

function handleMouseUp(e) {
  if (e.button === 1 || (APP.drag && APP.drag.type === 'pan')) {
    APP.canvas.classList.remove('dragging'); APP.drag = null; return;
  }
  if (e.button !== 0) return;
  const cp = getCanvasPos(e);
  const wp = s2w(cp.sx, cp.sy);
  if (APP.drag && APP.drag.type === 'place') {
    const dx = wp.x - APP.drag.startWX, dy = wp.y - APP.drag.startWY;
    var bd = null;
    if (APP.drag.tool === 'addBox') {
      const bw = Math.abs(dx), bh = Math.abs(dy);
      if (bw < MIN_SHAPE_SIZE || bh < MIN_SHAPE_SIZE) {
        bd = createBodyData('box', APP.drag.startWX, APP.drag.startWY, { w: 2, h: 0.6 });
      } else {
        bd = createBodyData('box', APP.drag.startWX + dx/2, APP.drag.startWY + dy/2, { w: bw, h: bh });
      }
    } else if (APP.drag.tool === 'addCircle') {
      const r = Math.max(MIN_SHAPE_SIZE, Math.hypot(dx, dy));
      bd = createBodyData('circle', APP.drag.startWX, APP.drag.startWY, { r: r });
    }
    if (bd) { APP.selectedId = bd.id; APP.selectedType = 'body'; updatePropsPanel(); setTool('select'); }
    APP.drag = null; APP.preview = null; render(); return;
  }
  APP.drag = null;
}

function handleWheel(e) {
  e.preventDefault();
  const cp = getCanvasPos(e);
  zoomAt(cp.sx, cp.sy, e.deltaY < 0 ? 1.12 : 1/1.12);
  render();
}

function placeJoint(type, wx, wy) {
  const hits = hitTestBodies(wx, wy);
  if (hits.length === 0) { setStatus('Click on a shape to place a joint'); render(); return; }
  const bodyAId = hits.length >= 2 ? hits[0].id : 'world';
  const bodyBId = hits.length >= 2 ? hits[1].id : hits[0].id;
  try {
    const jd = createJointData(type, bodyAId, bodyBId, wx, wy);
    APP.selectedId = jd.id; APP.selectedType = 'joint';
    updatePropsPanel(); setTool('select'); render();
  } catch(err) {
    console.error(err);
    setStatus('Joint error: ' + err.message);
  }
}

function updatePropsPanel() {
  const empty = document.getElementById('props-empty');
  const bodyEl = document.getElementById('props-body');
  const jointEl = document.getElementById('props-joint');
  empty.classList.add('hidden');
  bodyEl.classList.add('hidden');
  jointEl.classList.add('hidden');
  if (!APP.selectedId) { empty.classList.remove('hidden'); return; }
  if (APP.selectedType === 'body') {
    const bd = getBodyById(APP.selectedId);
    if (!bd) { empty.classList.remove('hidden'); return; }
    bodyEl.classList.remove('hidden');
    document.getElementById('prop-label').value       = bd.label;
    document.getElementById('prop-color').value       = bd.color;
    document.getElementById('prop-zindex').value      = bd.zIndex;
    document.getElementById('prop-static').checked      = bd.isStatic;
    document.getElementById('prop-no-gravity').checked  = bd.ignoreGravity || false;
    document.getElementById('prop-density').value     = bd.density;
    document.getElementById('prop-friction').value    = bd.friction;
    document.getElementById('prop-restitution').value = bd.restitution;
    document.getElementById('prop-angle').value       = Math.round(bd.ea * 180 / Math.PI);
    const boxEl  = document.getElementById('prop-box-size');
    const circEl = document.getElementById('prop-circle-size');
    if (bd.shapeType === 'box') {
      boxEl.classList.remove('hidden'); circEl.classList.add('hidden');
      document.getElementById('prop-width').value  = +bd.shapeParams.w.toFixed(3);
      document.getElementById('prop-height').value = +bd.shapeParams.h.toFixed(3);
    } else {
      boxEl.classList.add('hidden'); circEl.classList.remove('hidden');
      document.getElementById('prop-radius').value = +bd.shapeParams.r.toFixed(3);
    }
  } else if (APP.selectedType === 'joint') {
    const jd = getJointById(APP.selectedId);
    if (!jd) { empty.classList.remove('hidden'); return; }
    jointEl.classList.remove('hidden');
    const typeNames = { pivot:'Pivot Joint', motor:'Motor (Revolute)', slider:'Slider (Prismatic)', weld:'Weld Joint' };
    document.getElementById('prop-joint-type').textContent  = typeNames[jd.type] || jd.type;
    document.getElementById('prop-joint-bodyA').textContent = jd.bodyAId === 'world' ? 'World' : ((getBodyById(jd.bodyAId) || {}).label || '?');
    document.getElementById('prop-joint-bodyB').textContent = (getBodyById(jd.bodyBId) || {}).label || '?';
    document.getElementById('prop-joint-locked').checked = jd.lockedToWorld || false;
    const motorOpts  = document.getElementById('prop-motor-opts');
    const sliderOpts = document.getElementById('prop-slider-opts');
    motorOpts.classList.add('hidden'); sliderOpts.classList.add('hidden');
    if (jd.type === 'motor') {
      motorOpts.classList.remove('hidden');
      document.getElementById('prop-motor-on').checked   = jd.motorOn;
      document.getElementById('prop-motor-speed').value  = +(jd.motorSpeed * 60 / (2*Math.PI)).toFixed(1);
      document.getElementById('prop-motor-torque').value = jd.maxTorque;
    } else if (jd.type === 'slider') {
      sliderOpts.classList.remove('hidden');
      document.getElementById('prop-slider-motor-on').checked = jd.sliderMotorOn;
      document.getElementById('prop-slider-speed').value      = jd.sliderSpeed;
      document.getElementById('prop-slider-force').value      = jd.maxForce;
      document.getElementById('prop-slider-angle').value      = Math.round(jd.axisAngle * 180 / Math.PI);
    }
  }
}

function bindPropsEvents() {
  function bodyChange(id, apply, rebuild) {
    document.getElementById(id).addEventListener('change', function() {
      const bd = getBodyById(APP.selectedId);
      if (!bd || APP.selectedType !== 'body') return;
      apply(bd, document.getElementById(id).value);
      if (rebuild) { rebuildBodyFixture(bd); updateBodyInPlanck(bd); }
      render();
    });
  }
  document.getElementById('prop-label').addEventListener('input', function() {
    const bd = getBodyById(APP.selectedId);
    if (bd && APP.selectedType === 'body') { bd.label = document.getElementById('prop-label').value; render(); }
  });
  document.getElementById('prop-color').addEventListener('input', function() {
    const bd = getBodyById(APP.selectedId);
    if (bd && APP.selectedType === 'body') { bd.color = document.getElementById('prop-color').value; render(); }
  });
  bodyChange('prop-zindex',      function(bd,v){ bd.zIndex = parseInt(v)||0; }, false);
  bodyChange('prop-angle',       function(bd,v){ bd.ea = parseFloat(v)*Math.PI/180; updateBodyInPlanck(bd); }, false);
  bodyChange('prop-width',       function(bd,v){ const n=parseFloat(v); if(n>0) bd.shapeParams.w=n; }, true);
  bodyChange('prop-height',      function(bd,v){ const n=parseFloat(v); if(n>0) bd.shapeParams.h=n; }, true);
  bodyChange('prop-radius',      function(bd,v){ const n=parseFloat(v); if(n>0) bd.shapeParams.r=n; }, true);
  bodyChange('prop-density',     function(bd,v){ const n=parseFloat(v); if(n>0) bd.density=n; }, true);
  bodyChange('prop-friction',    function(bd,v){ bd.friction=Math.max(0,Math.min(1,parseFloat(v))); }, true);
  bodyChange('prop-restitution', function(bd,v){ bd.restitution=Math.max(0,Math.min(1,parseFloat(v))); }, true);
  document.getElementById('prop-static').addEventListener('change', function() {
    const bd = getBodyById(APP.selectedId);
    if (bd && APP.selectedType === 'body') {
      bd.isStatic = document.getElementById('prop-static').checked;
      bd.body.setType(bd.isStatic ? 'static' : 'dynamic');
      render();
    }
  });
  document.getElementById('prop-no-gravity').addEventListener('change', function() {
    const bd = getBodyById(APP.selectedId);
    if (bd && APP.selectedType === 'body') {
      bd.ignoreGravity = document.getElementById('prop-no-gravity').checked;
      bd.body.setGravityScale(bd.ignoreGravity ? 0 : 1);
      render();
    }
  });
  document.getElementById('btn-delete-body').addEventListener('click', function() {
    if (APP.selectedId && APP.selectedType === 'body') { deleteBody(APP.selectedId); updatePropsPanel(); render(); }
  });
  function jointChange(id, apply) {
    document.getElementById(id).addEventListener('change', function() {
      const jd = getJointById(APP.selectedId);
      if (!jd || APP.selectedType !== 'joint') return;
      apply(jd, document.getElementById(id));
      render();
    });
  }
  jointChange('prop-motor-on',       function(jd,el){ jd.motorOn=el.checked; if(jd.joint) jd.joint.enableMotor(jd.motorOn); });
  jointChange('prop-motor-speed',    function(jd,el){ jd.motorSpeed=parseFloat(el.value)*2*Math.PI/60; if(jd.joint) jd.joint.setMotorSpeed(jd.motorSpeed); });
  jointChange('prop-motor-torque',   function(jd,el){ jd.maxTorque=parseFloat(el.value); if(jd.joint) jd.joint.setMaxMotorTorque(jd.maxTorque); });
  jointChange('prop-slider-motor-on',function(jd,el){ jd.sliderMotorOn=el.checked; if(jd.joint) jd.joint.enableMotor(jd.sliderMotorOn); });
  jointChange('prop-slider-speed',   function(jd,el){ jd.sliderSpeed=parseFloat(el.value); if(jd.joint) jd.joint.setMotorSpeed(jd.sliderSpeed); });
  jointChange('prop-slider-force',   function(jd,el){ jd.maxForce=parseFloat(el.value); if(jd.joint) jd.joint.setMaxMotorForce(jd.maxForce); });
  jointChange('prop-slider-angle',   function(jd,el){ jd.axisAngle=parseFloat(el.value)*Math.PI/180; rebuildJoint(jd); });
  document.getElementById('prop-joint-locked').addEventListener('change', function() {
    const jd = getJointById(APP.selectedId);
    if (!jd || APP.selectedType !== 'joint') return;
    const anchor = getJointWorldAnchor(jd);
    if (this.checked) {
      jd._unlockedBodyAId = jd.bodyAId;
      jd._unlockedLaA = { x: jd.laA.x, y: jd.laA.y };
      jd.bodyAId = 'world';
      jd.laA = { x: anchor.x, y: anchor.y };
    } else {
      if (jd._unlockedBodyAId) {
        jd.bodyAId = jd._unlockedBodyAId;
        jd.laA = { x: jd._unlockedLaA.x, y: jd._unlockedLaA.y };
      }
    }
    jd.lockedToWorld = this.checked;
    rebuildJoint(jd);
    updatePropsPanel();
    render();
  });
  document.getElementById('btn-delete-joint').addEventListener('click', function() {
    if (APP.selectedId && APP.selectedType === 'joint') { deleteJoint(APP.selectedId); updatePropsPanel(); render(); }
  });
}

function serializeScene() {
  return {
    version: 1,
    camera: Object.assign({}, APP.camera),
    nextId: APP.nextId,
    colorIndex: APP.colorIndex,
    bodies: APP.bodies.map(function(bd) {
      return { id:bd.id, shapeType:bd.shapeType, shapeParams:Object.assign({},bd.shapeParams),
        ex:bd.ex, ey:bd.ey, ea:bd.ea, color:bd.color, zIndex:bd.zIndex, label:bd.label,
        isStatic:bd.isStatic, ignoreGravity:bd.ignoreGravity||false,
        density:bd.density, friction:bd.friction, restitution:bd.restitution };
    }),
    joints: APP.joints.map(function(jd) {
      return { id:jd.id, type:jd.type, bodyAId:jd.bodyAId, bodyBId:jd.bodyBId,
        laA:Object.assign({},jd.laA), laB:Object.assign({},jd.laB),
        motorOn:jd.motorOn, motorSpeed:jd.motorSpeed, maxTorque:jd.maxTorque,
        axisAngle:jd.axisAngle, sliderMotorOn:jd.sliderMotorOn, sliderSpeed:jd.sliderSpeed, maxForce:jd.maxForce,
        referenceAngle:jd.referenceAngle||0,
        lockedToWorld:jd.lockedToWorld||false, _unlockedBodyAId:jd._unlockedBodyAId, _unlockedLaA:jd._unlockedLaA };
    }),
  };
}

function clearScene() {
  pauseSim();
  for (var i=0; i<APP.joints.length; i++) {
    const jd = APP.joints[i];
    if (jd.joint) { try { APP.world.destroyJoint(jd.joint); } catch(e) {} }
  }
  APP.joints = [];
  for (var j=0; j<APP.bodies.length; j++) {
    if (APP.bodies[j].body) APP.world.destroyBody(APP.bodies[j].body);
  }
  APP.bodies = [];
  APP.selectedId = null; APP.selectedType = null;
}

function loadScene(data, restoreCamera) {
  if (restoreCamera === undefined) restoreCamera = true;
  clearScene();
  if (restoreCamera && data.camera) { Object.assign(APP.camera, data.camera); }
  APP.nextId = data.nextId || 1;
  APP.colorIndex = data.colorIndex || 0;
  var bodies = data.bodies || [];
  for (var i=0; i<bodies.length; i++) {
    const b = bodies[i];
    const body = APP.world.createBody({
      type: b.isStatic ? 'static' : 'dynamic',
      position: planck.Vec2(b.ex, b.ey), angle: b.ea,
      linearDamping: 0.05, angularDamping: 0.05,
    });
    const shape = b.shapeType === 'box' ? planck.Box(b.shapeParams.w/2, b.shapeParams.h/2) : planck.Circle(b.shapeParams.r);
    body.createFixture({ shape: shape, density: b.density, friction: b.friction, restitution: b.restitution, filterMaskBits: 0 });
    APP.bodies.push({ id:b.id, body:body, shapeType:b.shapeType, shapeParams:Object.assign({},b.shapeParams),
      ex:b.ex, ey:b.ey, ea:b.ea, color:b.color, zIndex:b.zIndex, label:b.label,
      isStatic:b.isStatic, ignoreGravity:b.ignoreGravity||false,
      density:b.density, friction:b.friction, restitution:b.restitution });
  }
  var joints = data.joints || [];
  for (var j=0; j<joints.length; j++) {
    const jData = joints[j];
    const bodyA = jData.bodyAId === 'world' ? APP.groundBody : (getBodyById(jData.bodyAId) || {}).body;
    const bodyB = (getBodyById(jData.bodyBId) || {}).body;
    if (!bodyA || !bodyB) continue;
    var joint = null;
    try {
      if (jData.type === 'pivot' || jData.type === 'motor') {
        joint = APP.world.createJoint(planck.RevoluteJoint({
          bodyA: bodyA, bodyB: bodyB,
          localAnchorA: planck.Vec2(jData.laA.x, jData.laA.y),
          localAnchorB: planck.Vec2(jData.laB.x, jData.laB.y),
          collideConnected: false,
          enableMotor: jData.type==='motor' && jData.motorOn,
          motorSpeed: jData.motorSpeed, maxMotorTorque: jData.maxTorque,
        }));
      } else if (jData.type === 'slider') {
        const wa = { x: Math.cos(jData.axisAngle), y: Math.sin(jData.axisAngle) };
        const baAngle = jData.bodyAId === 'world' ? 0 : ((getBodyById(jData.bodyAId)||{}).ea||0);
        const la = rotateVec(wa.x, wa.y, -baAngle);
        joint = APP.world.createJoint(planck.PrismaticJoint({
          bodyA: bodyA, bodyB: bodyB,
          localAnchorA: planck.Vec2(jData.laA.x, jData.laA.y),
          localAnchorB: planck.Vec2(jData.laB.x, jData.laB.y),
          localAxisA: planck.Vec2(la.x, la.y),
          collideConnected: false,
          enableMotor: jData.sliderMotorOn, motorSpeed: jData.sliderSpeed, maxMotorForce: jData.maxForce,
        }));
      } else if (jData.type === 'weld') {
        joint = APP.world.createJoint(planck.WeldJoint({
          bodyA: bodyA, bodyB: bodyB,
          localAnchorA: planck.Vec2(jData.laA.x, jData.laA.y),
          localAnchorB: planck.Vec2(jData.laB.x, jData.laB.y),
          collideConnected: false,
          referenceAngle: jData.referenceAngle || 0,
        }));
      }
    } catch(e) { console.warn('Joint load error', e); }
    APP.joints.push({ id:jData.id, joint:joint, type:jData.type, bodyAId:jData.bodyAId, bodyBId:jData.bodyBId,
      laA:Object.assign({},jData.laA), laB:Object.assign({},jData.laB),
      motorOn:jData.motorOn, motorSpeed:jData.motorSpeed, maxTorque:jData.maxTorque,
      axisAngle:jData.axisAngle, sliderMotorOn:jData.sliderMotorOn, sliderSpeed:jData.sliderSpeed, maxForce:jData.maxForce,
      lockedToWorld:jData.lockedToWorld||false,
      _unlockedBodyAId:jData._unlockedBodyAId||null,
      _unlockedLaA:jData._unlockedLaA ? Object.assign({},jData._unlockedLaA) : null });
  }
  updatePropsPanel();
}

function saveToFile() {
  const blob = new Blob([JSON.stringify(serializeScene(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = 'mechanism.mech'; a.click();
  URL.revokeObjectURL(url);
}

function loadFromFile(file) {
  const reader = new FileReader();
  reader.onload = function(e) {
    try { loadScene(JSON.parse(e.target.result)); render(); setStatus('Scene loaded'); }
    catch(err) { alert('Load failed: ' + err.message); }
  };
  reader.readAsText(file);
}

var statusTO = null;
function setStatus(msg) {
  const el = document.getElementById('status-overlay');
  if (!msg) { el.classList.remove('visible'); return; }
  el.textContent = msg;
  el.classList.add('visible');
  if (statusTO) clearTimeout(statusTO);
  statusTO = setTimeout(function(){ el.classList.remove('visible'); }, 3500);
}

function handleKey(e) {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  switch(e.key) {
    case 'v': case 'V': setTool('select'); break;
    case 'h': case 'H': setTool('pan'); break;
    case 'r': case 'R': setTool('addBox'); break;
    case 'c': case 'C': setTool('addCircle'); break;
    case 'p': case 'P': setTool('addPivot'); break;
    case 'm': case 'M': setTool('addMotor'); break;
    case 's': case 'S': setTool('addSlider'); break;
    case 'w': case 'W': setTool('addWeld'); break;
    case 'x': case 'X': case 'Delete': setTool('delete'); break;
    case ' ':
      e.preventDefault();
      APP.simRunning ? pauseSim() : startSim();
      break;
    case '0': resetCamera(); render(); break;
    case '+': case '=': zoomAt(APP.logicalW/2, APP.logicalH/2, 1.2); render(); break;
    case '-': zoomAt(APP.logicalW/2, APP.logicalH/2, 1/1.2); render(); break;
    case 'Escape':
      if (APP.simRunning) pauseSim();
      setTool('select');
      APP.selectedId = null; APP.selectedType = null;
      updatePropsPanel(); render();
      break;
  }
}

function resizeCanvas() {
  if (!APP.canvas) return;
  const container = document.getElementById('canvas-container');
  const dpr = window.devicePixelRatio || 1;
  const w = container.clientWidth, h = container.clientHeight;
  if (!w || !h) { requestAnimationFrame(resizeCanvas); return; }
  APP.canvas.width  = w * dpr;
  APP.canvas.height = h * dpr;
  APP.canvas.style.width  = w + 'px';
  APP.canvas.style.height = h + 'px';
  APP.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  APP.logicalW = w; APP.logicalH = h;
  if (!APP.cameraReady) {
    APP.camera.x = w / 2;
    APP.camera.y = h / 2;
    APP.cameraReady = true;
  }
  render();
}

function showConfirm(msg, onOk) {
  const overlay = document.getElementById('modal-overlay');
  document.getElementById('modal-message').textContent = msg;
  overlay.classList.remove('hidden');
  document.getElementById('modal-confirm').onclick = function() { overlay.classList.add('hidden'); onOk(); };
  document.getElementById('modal-cancel').onclick  = function() { overlay.classList.add('hidden'); };
  overlay.onclick = function(e) { if (e.target === overlay) overlay.classList.add('hidden'); };
}

function init() {
  APP.canvas = document.getElementById('canvas');
  APP.ctx    = APP.canvas.getContext('2d');
  initPhysics();
  document.querySelectorAll('.tool-btn[data-tool]').forEach(function(btn) {
    btn.addEventListener('click', function() { setTool(btn.dataset.tool); });
  });
  setTool('select');
  APP.canvas.addEventListener('mousedown',   handleMouseDown);
  APP.canvas.addEventListener('mousemove',   handleMouseMove);
  APP.canvas.addEventListener('mouseup',     handleMouseUp);
  APP.canvas.addEventListener('wheel',       handleWheel, { passive: false });
  APP.canvas.addEventListener('contextmenu', function(e){ e.preventDefault(); });
  document.addEventListener('keydown', handleKey);
  document.getElementById('btn-play').addEventListener('click',  startSim);
  document.getElementById('btn-pause').addEventListener('click', pauseSim);
  document.getElementById('btn-step').addEventListener('click',  stepOnce);
  document.getElementById('btn-reset').addEventListener('click', resetSim);
  document.getElementById('chk-gravity').addEventListener('change', function(e){ setGravity(e.target.checked); });
  document.getElementById('btn-new').addEventListener('click', function() {
    showConfirm('Start a new scene? Unsaved work will be lost.', function() {
      clearScene(); resetCamera(); APP.nextId = 1; APP.colorIndex = 0;
      updatePropsPanel(); render();
    });
  });
  document.getElementById('btn-save').addEventListener('click', saveToFile);
  document.getElementById('inp-load').addEventListener('change', function(e) {
    const f = e.target.files[0]; if (f) loadFromFile(f); e.target.value = '';
  });
  document.querySelectorAll('.theme-btn').forEach(function(btn) {
    btn.addEventListener('click', function() {
      const t = btn.dataset.theme;
      document.documentElement.dataset.theme = t;
      document.querySelectorAll('.theme-btn').forEach(function(b){ b.classList.toggle('active', b.dataset.theme === t); });
      render();
    });
  });
  document.getElementById('btn-zoom-in').addEventListener('click',  function(){ zoomAt(APP.logicalW/2, APP.logicalH/2, 1.25); render(); });
  document.getElementById('btn-zoom-out').addEventListener('click', function(){ zoomAt(APP.logicalW/2, APP.logicalH/2, 0.8);  render(); });
  document.getElementById('btn-zoom-fit').addEventListener('click', function(){ resetCamera(); render(); });
  bindPropsEvents();
  const ro = new ResizeObserver(resizeCanvas);
  ro.observe(document.getElementById('canvas-container'));
  resizeCanvas();
  requestAnimationFrame(function(){ resizeCanvas(); render(); });
  updatePropsPanel();
  setStatus('Ready — drag to place shapes, Space to simulate');
}

window.addEventListener('DOMContentLoaded', init);
