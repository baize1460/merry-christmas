const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
const limit = value => Math.max(0, Math.min(1, value));
function jointAngle(a, b, c) {
  const ab = [a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0)];
  const cb = [c.x - b.x, c.y - b.y, (c.z || 0) - (b.z || 0)];
  const denominator = Math.hypot(...ab) * Math.hypot(...cb);
  return denominator ? Math.acos(Math.max(-1, Math.min(1, ab.reduce((sum, v, i) => sum + v * cb[i], 0) / denominator))) * 180 / Math.PI : 0;
}
export function readHand(points, wasPinching = false) {
  if (!points || points.length !== 21 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const palm = (distance(points[5], points[17]) + distance(points[0], points[9])) / 2;
  if (palm < .025) return null;
  let extended = 0, folded = 0;
  for (const base of [5, 9, 13, 17]) {
    const tip = points[base + 3], pip = points[base + 1];
    const angle = jointAngle(points[base], pip, tip);
    if (angle > 150 && distance(tip, points[0]) > distance(pip, points[0]) * 1.12) extended++;
    if (distance(tip, points[0]) < distance(pip, points[0]) * 1.14 || angle < 115) folded++;
  }
  const fist = folded >= 3 && extended === 0;
  const pinchRatio = distance(points[4], points[8]) / palm;
  const pinching = !fist && pinchRatio < (wasPinching ? .43 : .28);
  const pose = fist ? 'fist' : pinching ? 'pinch' : extended === 4 ? 'open' : 'point';
  // Mirror the camera horizontally; amplify the central reachable area to span the screen.
  const tip = pinching ? { x: (points[4].x + points[8].x) / 2, y: (points[4].y + points[8].y) / 2 } : points[8];
  return { pose, pinching, pinchRatio, x: limit((1 - tip.x - .14) / .72), y: limit((tip.y - .1) / .76) };
}
export class GestureGate {
  constructor() { this.sensitivity = 50; this.reset(); }
  reset() { this.candidate = ''; this.since = 0; this.latched = ''; this.lastAction = -Infinity; this.pinchArmed = true; this.lastHand = 0; }
  update(hand, time, busy = false) {
    if (!hand) {
      if (time - this.lastHand > 250) { this.candidate = ''; this.latched = ''; this.pinchArmed = true; }
      return null;
    }
    this.lastHand = time;
    if (!hand.pinching && hand.pinchRatio > .43) this.pinchArmed = true;
    if (hand.pose !== this.candidate) { this.candidate = hand.pose; this.since = time; this.latched = ''; }
    if (busy) { this.since = time; return null; }
    const factor = 1.5 - Math.max(0, Math.min(100, this.sensitivity)) / 100;
    const hold = { open: 300, fist: 360, pinch: 120 }[hand.pose] * factor;
    if (!hold || time - this.since < hold || time - this.lastAction < 850 * (.75 + factor * .25) || this.latched === hand.pose) return null;
    if (hand.pose === 'pinch' && !this.pinchArmed) return null;
    this.latched = hand.pose; this.lastAction = time;
    if (hand.pose === 'pinch') this.pinchArmed = false;
    return hand.pose;
  }
}
