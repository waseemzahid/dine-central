/**
 * Alert chimes made with Web Audio, so there is no sound file to ship or cache.
 * Browsers only allow sound after someone has tapped the page: call unlockSound() from a tap.
 */
let ctx: AudioContext | null = null;

export function unlockSound() {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx.state !== 'closed';
}

export const soundReady = () => ctx?.state === 'running';

function tone(at: number, freq: number, length: number, volume: number) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(volume, at + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

/** New ticket in the kitchen: three rising notes, loud enough over a busy line. */
export function chimeNewTicket() {
  if (!soundReady() || !ctx) return;
  const t = ctx.currentTime;
  tone(t, 784, 0.35, 0.5);
  tone(t + 0.16, 988, 0.35, 0.5);
  tone(t + 0.32, 1319, 0.6, 0.55);
}

/** Food is ready (on the till): a soft two-note ding. */
export function chimeReady() {
  if (!soundReady() || !ctx) return;
  const t = ctx.currentTime;
  tone(t, 1047, 0.4, 0.35);
  tone(t + 0.18, 1568, 0.7, 0.3);
}
