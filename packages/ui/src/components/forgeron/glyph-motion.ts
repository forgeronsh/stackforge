import { useEffect, useRef, useState } from "react";

export interface GlyphMotionSpec<K, F> {
  /** The state at rest. */
  rest(state: K): F;
  /** The frames from `a` to `b`, the last one being `rest(b)`. */
  pair(a: K, b: K): readonly F[];
  /** The next state on the way from `from` to `target` (`from` itself when they are equal). */
  next(from: K, target: K): K;
}

/** Where the player is: at rest on `at` (`to` null), or on frame `i` of the pair `at` to `to`. */
export interface GlyphMotion<K> {
  at: K;
  to: K | null;
  i: number;
  back: boolean;
}

export const restingAt = <K>(state: K): GlyphMotion<K> => ({
  at: state,
  to: null,
  i: -1,
  back: false,
});

/** The frame a position shows. */
export function motionFrame<K, F>(m: GlyphMotion<K>, spec: GlyphMotionSpec<K, F>): F {
  if (m.to === null) return spec.rest(m.at);
  const frames = spec.pair(m.at, m.to);
  return frames[m.i] ?? spec.rest(m.at);
}

/** Whether the player has nothing left to do for this target. */
export const motionSettled = <K>(m: GlyphMotion<K>, target: K) =>
  m.to === null && Object.is(m.at, target);

/** One tick of the player towards `target`. */
export function stepMotion<K, F>(
  m: GlyphMotion<K>,
  target: K,
  spec: GlyphMotionSpec<K, F>,
): GlyphMotion<K> {
  if (m.to === null) {
    if (Object.is(m.at, target)) return m;
    const to = spec.next(m.at, target);
    if (Object.is(to, m.at)) return m;
    return { at: m.at, to, i: 0, back: false };
  }
  const onTheWay = Object.is(spec.next(m.at, target), m.to);
  const last = spec.pair(m.at, m.to).length - 1;
  if (onTheWay) {
    const i = m.i + 1;
    // the last frame is the next state itself: land on it, at rest
    if (i >= last) return restingAt(m.to);
    return { ...m, i, back: false };
  }
  const i = m.i - 1;
  if (i < 0) return restingAt(m.at);
  return { ...m, i, back: true };
}

/** All the frames shown, at rest included, on the way from `from` to `to` with nothing in between. */
export function motionPath<K, F>(from: K, to: K, spec: GlyphMotionSpec<K, F>): F[] {
  let m = restingAt(from);
  const out = [motionFrame(m, spec)];
  for (let n = 0; n < 1000 && !motionSettled(m, to); n++) {
    m = stepMotion(m, to, spec);
    out.push(motionFrame(m, spec));
  }
  return out;
}

/** The frame to show for `target`: plays the motion one frame every `ms`, at rest otherwise. */
export function useGlyphMotion<K, F>(target: K, spec: GlyphMotionSpec<K, F>, ms: number): F {
  const motion = useRef<GlyphMotion<K>>(restingAt(target));
  const goal = useRef(target);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const [frame, setFrame] = useState<F>(() => spec.rest(target));

  useEffect(() => {
    goal.current = target;
    const reduce =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      motion.current = restingAt(target);
      setFrame(spec.rest(target));
      return;
    }
    if (timer.current !== null || motionSettled(motion.current, target)) return;
    const tick = () => {
      const next = stepMotion(motion.current, goal.current, spec);
      motion.current = next;
      setFrame(motionFrame(next, spec));
      if (motionSettled(next, goal.current) && timer.current !== null) {
        clearInterval(timer.current);
        timer.current = null;
      }
    };
    tick();
    timer.current = setInterval(tick, ms);
    // the spec is a fixed table: only the target starts a change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearInterval(timer.current);
      timer.current = null;
    },
    [],
  );

  return frame;
}
