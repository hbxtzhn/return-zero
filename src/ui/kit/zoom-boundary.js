export const MIN_SCALE = 0.15;
export const MAX_SCALE = 2.5;
export const PINCH_MARGIN = 0.1;
export const WHEEL_IDLE_MS = 180;

// Normalize line/page wheel events and cap a coarse notch at 10%. Small
// continuous pinch deltas retain their magnitude and pointer anchor.
export function wheelFactor(event) {
  const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1);
  return 1.1 ** -Math.max(-1, Math.min(1, pixels / 32));
}

// Once a gesture reaches the limit, require a fresh gesture before crossing.
export function zoomBoundary() {
  let last = -Infinity;
  let excess = 0;
  return function crossed(event, atLimit) {
    if (!atLimit || event.timeStamp - last > WHEEL_IDLE_MS) excess = atLimit ? 0 : -Infinity;
    last = event.timeStamp;
    excess += Math.abs(event.deltaY) * (event.deltaMode ? 16 : 1);
    if (excess < 12) return false;
    excess = -Infinity;
    return true;
  };
}
