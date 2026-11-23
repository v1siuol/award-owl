// A clock for tests of code that waits: setTimeout and Date.now() run on virtual time, and whenever
// everything that can run has run (promises settled, one setImmediate turn), the clock jumps to
// the next timer. A read that waits for a page to settle, or a run that gives a tab 5 seconds to
// move on, then takes milliseconds while seeing the same times. Node 20's mock.timers can't move
// Date.now(), which every wait here measures itself by.
//
// setInterval stays real: an interval would keep the clock jumping forever. Install it only for a
// test whose waits are all the code's own: a test that waits on real turns of its own
// (setImmediate loops) while a long timer is pending would see that timer fire at once.

export function useInstantClock(t) {
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now };
  let now = real.now();
  let seq = 0;
  const timers = new Map(); // id -> { due, seq, fn, args }
  let driving = false;

  const step = () => {
    if (!timers.size) {
      driving = false;
      return;
    }
    const [id, timer] = [...timers].reduce((a, b) => (b[1].due < a[1].due || (b[1].due === a[1].due && b[1].seq < a[1].seq) ? b : a));
    timers.delete(id);
    now = Math.max(now, timer.due);
    timer.fn(...timer.args);
    setImmediate(step);
  };
  const drive = () => {
    if (driving) return;
    driving = true;
    setImmediate(step);
  };

  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    const id = ++seq;
    timers.set(id, { due: now + Math.max(0, Number(ms) || 0), seq: id, fn, args });
    drive();
    return id;
  };
  globalThis.clearTimeout = (id) => {
    if (typeof id === 'number') timers.delete(id);
    else real.clearTimeout(id);
  };
  Date.now = () => now;

  t.after(() => {
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
    Date.now = real.now;
    timers.clear();
  });
}
