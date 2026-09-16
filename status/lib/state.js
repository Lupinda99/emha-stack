// Pure state-machine logic for a monitor's up/down/flapping status — kept free of I/O so it can
// be unit-tested directly (see test/state.test.js) without a database or a network call.
//
// Rules:
// - "down" only fires after `retriesBeforeDown` consecutive failures in a row, so one dropped
//   packet doesn't open an incident and page someone.
// - Recovery ("up" again) fires on the very next success — nobody wants to wait through retries
//   to find out something that already came back is back.
// - "flapping" overrides both when the monitor has changed state too many times in a short
//   window: still worth showing distinctly, but must not keep re-triggering alerts on every flip.

const FLAP_WINDOW_MS = 15 * 60 * 1000;
const FLAP_THRESHOLD = 4;

function pruneFlapWindow(transitions, now) {
  return transitions.filter((t) => now - t <= FLAP_WINDOW_MS);
}

/**
 * @param {{state:string, consecutiveFail:number, consecutiveOk:number, flapTransitions:number[]}} prev
 * @param {boolean} up
 * @param {number} retriesBeforeDown
 * @param {number} now epoch ms
 * @returns {{next:object, changed:boolean, transition:'up'|'down'|null}}
 */
function advance(prev, up, retriesBeforeDown, now) {
  const consecutiveFail = up ? 0 : prev.consecutiveFail + 1;
  const consecutiveOk = up ? prev.consecutiveOk + 1 : 0;
  let flapTransitions = pruneFlapWindow(prev.flapTransitions || [], now);

  let rawState = prev.state;
  if (prev.state === "unknown") {
    rawState = up ? "up" : consecutiveFail >= retriesBeforeDown ? "down" : "unknown";
  } else if (up && (prev.state === "down" || prev.state === "flapping")) {
    rawState = "up";
  } else if (!up && (prev.state === "up" || prev.state === "flapping") && consecutiveFail >= retriesBeforeDown) {
    rawState = "down";
  }

  let transition = null;
  const wasDown = prev.state === "down" || prev.state === "flapping";
  if (rawState === "down" && !wasDown) transition = "down";
  if (rawState === "up" && prev.state !== "up" && prev.state !== "unknown") transition = "up";

  if (transition) flapTransitions = [...flapTransitions, now];

  const isFlapping = flapTransitions.length >= FLAP_THRESHOLD;
  const finalState = rawState === "unknown" ? "unknown" : isFlapping ? "flapping" : rawState;

  return {
    next: {
      state: finalState,
      consecutiveFail,
      consecutiveOk,
      flapTransitions,
      lastChangeAt: finalState !== prev.state ? now : prev.lastChangeAt,
    },
    changed: finalState !== prev.state,
    transition,
  };
}

module.exports = { advance, FLAP_WINDOW_MS, FLAP_THRESHOLD };
