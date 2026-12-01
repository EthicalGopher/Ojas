import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StatusBar, StyleSheet, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Polygon, RadialGradient, Rect, Stop } from 'react-native-svg';
import { MARK_RAYS, MARK_RING } from './ojasMarkPaths';

// Brand splash, after the reference video: on a deep warm-black background the logo warms up,
// the five rays fade in, thin light streaks shoot out of the ray tips while the ring and rays
// heat up to a bright gold, then everything cools down, the streaks fade away completely and
// the animation ends on the plain logo above the word OJAS. The whole timeline always plays to
// the end before the splash fades out, even when the app is ready sooner.

const NATIVE_BG = '#222327'; // colour of the native launch window; the splash starts on it
const GOLD = '#C9A163';
const GOLD_HOT = '#F7D490'; // warm hot gold of the flash
const GLOW_ORANGE = '#E7A84E';

/** Drawn size of the 2048-unit logo canvas. */
const LOGO = 200;
const K = LOGO / 2048;

// Geometry measured from assets/logo-mark.svg (canvas units, y down).
const RING_CX = 974.5;
const RING_CY = 1043.5;
const RING_R_OUT = 492.5;
const MARK_TOP = 304;
const RING_BOTTOM = RING_CY + RING_R_OUT;
/** Centre and half-length of each ray, in MARK_RAYS order. */
const RAYS: { c: [number, number]; half: number }[] = [
  { c: [1088, 400], half: 98 },
  { c: [1279, 417], half: 104 },
  { c: [1463, 485], half: 146 },
  { c: [1574, 644], half: 122 },
  { c: [1622, 818], half: 100 },
];
const RAY_DIRS = RAYS.map(({ c: [x, y] }) => {
  const dx = x - RING_CX;
  const dy = y - RING_CY;
  const len = Math.hypot(dx, dy);
  return [dx / len, dy / len] as const;
});

// Word mark, centred under the ring (not under the canvas, whose centre is off the ring).
const WORD = 'OJAS';
const WORD_SIZE = 22;
const WORD_SPACING = 10; // gap between letters, split evenly on both sides of every letter
const WORD_LINE = 30;
const WORD_GAP = 24; // ring bottom to word top

// The logo and the word are centred on the screen as one group.
const GROUP_TOP = MARK_TOP * K;
const GROUP_BOTTOM = RING_BOTTOM * K + WORD_GAP + WORD_LINE;
const GROUP_MID = (GROUP_TOP + GROUP_BOTTOM) / 2;

/** Length of the timeline. The splash never fades out before it has played. */
const DUR = 3400;
const HOLD_MS = 150;
const FADE_MS = 450;

// The splash unmounts and remounts when auth finishes loading (AppShell renders it in both
// branches), so its timeline is anchored to the first mount and survives the remount.
let firstShownAt: number | null = null;
function elapsed(): number {
  if (firstShownAt === null) firstShownAt = Date.now();
  return Date.now() - firstShownAt;
}

/** Smooth (ease-in-out) interpolation of `t` through [ms, value] keys. Clamped at both ends. */
function curve(t: Animated.Value, keys: [number, number][]) {
  const input: number[] = [0];
  const output: number[] = [keys[0][1]];
  const STEPS = 8;
  for (let k = 1; k < keys.length; k++) {
    const [m0, v0] = keys[k - 1];
    const [m1, v1] = keys[k];
    for (let s = 1; s <= STEPS; s++) {
      const f = s / STEPS;
      const e = f < 0.5 ? 4 * f * f * f : 1 - Math.pow(-2 * f + 2, 3) / 2; // cubic in-out
      input.push((m0 + (m1 - m0) * f) / DUR);
      output.push(v0 + (v1 - v0) * e);
    }
  }
  // hold the first value until the first key
  input.splice(1, 0, keys[0][0] / DUR);
  output.splice(1, 0, keys[0][1]);
  if (input[input.length - 1] < 1) {
    input.push(1);
    output.push(output[output.length - 1]);
  }
  // inputRange must be strictly increasing
  const ri: number[] = [];
  const ro: number[] = [];
  input.forEach((x, i) => {
    if (ri.length === 0 || x > ri[ri.length - 1]) {
      ri.push(x);
      ro.push(output[i]);
    }
  });
  return t.interpolate({ inputRange: ri, outputRange: ro, extrapolate: 'clamp' });
}

const markTransform = 'translate(0,2048) scale(0.1,-0.1)';

// Light streaks: thin, starting at each ray's outer tip and continuing in its direction.
const STREAK_LEN = 2600; // about 2.5 ring widths, as in the reference
const STREAK_ALPHA = [0.75, 0.85, 1, 0.85, 0.7];
function streak(i: number, w0: number, w1: number) {
  const { c, half } = RAYS[i];
  const [dx, dy] = RAY_DIRS[i];
  const sx = c[0] + dx * (half - 10);
  const sy = c[1] + dy * (half - 10);
  const ex = sx + dx * STREAK_LEN;
  const ey = sy + dy * STREAK_LEN;
  const px = -dy;
  const py = dx;
  const pts = [
    [sx + px * w0, sy + py * w0],
    [ex + px * w1, ey + py * w1],
    [ex - px * w1, ey - py * w1],
    [sx - px * w0, sy - py * w0],
  ]
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');
  return { pts, x1: sx, y1: sy, x2: ex, y2: ey };
}
/** Two soft hazes of falling strength and a thin bright core per ray, so the edges blend. */
const STREAKS = [
  ...RAYS.map((_, i) => ({ ...streak(i, 30, 300), alpha: STREAK_ALPHA[i] * 0.12, core: false })),
  ...RAYS.map((_, i) => ({ ...streak(i, 24, 150), alpha: STREAK_ALPHA[i] * 0.22, core: false })),
  ...RAYS.map((_, i) => ({ ...streak(i, 18, 34), alpha: STREAK_ALPHA[i] * 0.75, core: true })),
];

/** Faint specks around the logo: [x, y] relative to the ring centre in dp, size, phase (ms). */
const SPECKS: [number, number, number, number][] = [
  [-150, -70, 2, 0],
  [-120, 40, 1.5, 500],
  [-95, -115, 1.5, 900],
  [-60, 95, 2, 300],
  [-185, 10, 1.5, 1200],
  [70, 105, 1.5, 700],
  [125, 60, 2, 150],
  [160, -20, 1.5, 1000],
  [110, -120, 1.5, 450],
  [40, -150, 2, 1300],
  [-30, -160, 1.5, 650],
  [195, 85, 1.5, 1100],
  [-215, -95, 2, 250],
  [-70, 140, 1.5, 850],
];

interface AppSplashProps {
  /** The app underneath is ready: fade out once the animation has finished. */
  ready?: boolean;
  onDone?: () => void;
}

/** Brand splash shown while the app starts. */
export const AppSplash: React.FC<AppSplashProps> = ({ ready = false, onDone }) => {
  const { width: W, height: H } = useWindowDimensions();
  const startAt = Math.min(1, elapsed() / DUR);
  const t = useRef(new Animated.Value(startAt)).current;
  const fade = useRef(new Animated.Value(1)).current;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (startAt >= 1) return;
    const anim = Animated.timing(t, {
      toValue: 1,
      duration: (1 - startAt) * DUR,
      easing: Easing.linear,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready) return;
    const wait = Math.max(0, DUR + HOLD_MS - elapsed());
    const timer = setTimeout(() => {
      Animated.timing(fade, { toValue: 0, duration: FADE_MS, easing: Easing.inOut(Easing.quad), useNativeDriver: true }).start(
        () => onDoneRef.current?.(),
      );
    }, wait);
    return () => clearTimeout(timer);
  }, [ready, fade]);

  // Stage = the 200 dp logo canvas, placed so the ring centre sits on the screen's vertical
  // centre line (the word is centred on the same line) and the logo + word group is centred.
  const stageLeft = W / 2 - RING_CX * K;
  const stageTop = H / 2 - GROUP_MID;
  const ringX = stageLeft + RING_CX * K;
  const ringY = stageTop + RING_CY * K;
  const wordTop = stageTop + RING_BOTTOM * K + WORD_GAP;
  const hubX = stageLeft + 1350 * K; // where the streaks fan out from
  const hubY = stageTop + 620 * K;

  // ---- Timeline (ms) ----
  const bgIn = curve(t, [[0, 0], [500, 1]]);
  const ringIn = curve(t, [[80, 0], [900, 1]]);
  const ringScale = curve(t, [[80, 0.95], [1000, 1]]);
  // heat: 0 = plain gold, 1 = glowing hot gold
  const heat = curve(t, [[650, 0], [1400, 0.9], [1900, 0.5], [2900, 0]]);
  const halo = curve(t, [[200, 0], [900, 0.35], [1400, 1], [1900, 0.6], [2900, 0.22]]);
  const haloScale = curve(t, [[200, 0.7], [1400, 1.08], [2900, 1]]);
  const streakIn = curve(t, [[650, 0], [1400, 1], [1900, 0.75], [2800, 0]]);
  const streakScale = curve(t, [[650, 0.35], [1450, 1], [1900, 1], [2800, 0.7]]);
  const specksIn = curve(t, [[400, 0], [1300, 1], [2900, 0.35]]);
  const exit = fade.interpolate({ inputRange: [0, 1], outputRange: [1.03, 1] });

  const HALO = RING_R_OUT * K * 4;
  const HALO_PEAK = 0.5; // the ring's outer edge, as a fraction of the halo radius (box = 2 ring radii)

  const markSvg = (paths: string[], fill: string) => (
    <Svg width={LOGO} height={LOGO} viewBox="0 0 2048 2048">
      <G transform={markTransform} fill={fill}>
        {paths.map((d, i) => (
          <Path key={i} d={d} />
        ))}
      </G>
    </Svg>
  );

  return (
    <Animated.View style={[styles.container, { opacity: fade }]} pointerEvents={ready ? 'none' : 'auto'}>
      <StatusBar barStyle="light-content" backgroundColor={NATIVE_BG} />

      {/* Deep warm background with a soft vignette, faded in over the native launch colour */}
      <Animated.View style={[StyleSheet.absoluteFill, { opacity: bgIn }]}>
        <Svg width={W} height={H}>
          <Defs>
            <RadialGradient id="bg" cx={ringX} cy={ringY} r={Math.max(W, H) * 0.75} gradientUnits="userSpaceOnUse">
              <Stop offset="0" stopColor="#221C15" />
              <Stop offset="0.45" stopColor="#15120F" />
              <Stop offset="1" stopColor="#0A0909" />
            </RadialGradient>
          </Defs>
          <Rect x={0} y={0} width={W} height={H} fill="url(#bg)" />
        </Svg>
      </Animated.View>

      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale: exit }] }]}>
        {/* Twinkling specks */}
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: specksIn }]}>
          {SPECKS.map(([x, y, size, phase], i) => (
            <Animated.View
              key={i}
              style={{
                position: 'absolute',
                left: ringX + x - size / 2,
                top: ringY + y - size / 2,
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: GOLD_HOT,
                opacity: curve(t, [
                  [phase, 0.15],
                  [phase + 600, 0.9],
                  [phase + 1300, 0.2],
                  [phase + 1900, 0.7],
                ]),
              }}
            />
          ))}
        </Animated.View>

        {/* Warm halo around the ring */}
        <Animated.View
          style={{
            position: 'absolute',
            left: ringX - HALO / 2,
            top: ringY - HALO / 2,
            width: HALO,
            height: HALO,
            opacity: halo,
            transform: [{ scale: haloScale }],
          }}
        >
          <Svg width={HALO} height={HALO}>
            <Defs>
              <RadialGradient id="halo" cx="50%" cy="50%" r="50%">
                <Stop offset="0" stopColor={GOLD} stopOpacity="0.1" />
                <Stop offset={String(HALO_PEAK * 0.8)} stopColor={GOLD} stopOpacity="0.2" />
                <Stop offset={String(HALO_PEAK)} stopColor={GLOW_ORANGE} stopOpacity="0.45" />
                <Stop offset={String(HALO_PEAK + 0.15)} stopColor={GLOW_ORANGE} stopOpacity="0.18" />
                <Stop offset="0.8" stopColor={GOLD} stopOpacity="0.04" />
                <Stop offset="1" stopColor={GOLD} stopOpacity="0" />
              </RadialGradient>
            </Defs>
            <Circle cx={HALO / 2} cy={HALO / 2} r={HALO / 2} fill="url(#halo)" />
          </Svg>
        </Animated.View>

        {/* Light streaks out of the ray tips */}
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { opacity: streakIn, transformOrigin: [hubX, hubY, 0], transform: [{ scale: streakScale }] },
          ]}
        >
          <Svg width={W} height={H}>
            <Defs>
              {STREAKS.map((b, i) => (
                <LinearGradient key={i} id={`streak${i}`} gradientUnits="userSpaceOnUse" x1={b.x1} y1={b.y1} x2={b.x2} y2={b.y2}>
                  <Stop offset="0" stopColor={b.core ? GOLD_HOT : GOLD} stopOpacity={b.alpha} />
                  <Stop offset="0.15" stopColor={GOLD} stopOpacity={b.alpha * 0.6} />
                  <Stop offset="0.5" stopColor={GOLD} stopOpacity={b.alpha * 0.22} />
                  <Stop offset="1" stopColor={GOLD} stopOpacity="0" />
                </LinearGradient>
              ))}
            </Defs>
            <G transform={`translate(${stageLeft},${stageTop}) scale(${K})`}>
              {STREAKS.map((b, i) => (
                <Polygon key={i} points={b.pts} fill={`url(#streak${i})`} />
              ))}
            </G>
          </Svg>
        </Animated.View>

        {/* Ring, with a hot copy on top that carries the flash */}
        <Animated.View
          style={[
            styles.stage,
            {
              left: stageLeft,
              top: stageTop,
              opacity: ringIn,
              transformOrigin: [RING_CX * K, RING_CY * K, 0],
              transform: [{ scale: ringScale }],
            },
          ]}
        >
          {markSvg(MARK_RING, GOLD)}
          <Animated.View style={[StyleSheet.absoluteFill, { opacity: heat }]}>{markSvg(MARK_RING, GOLD_HOT)}</Animated.View>
        </Animated.View>

        {/* Rays, fading in one after another */}
        {MARK_RAYS.map((d, i) => {
          const s = 380 + i * 70;
          const [dx, dy] = RAY_DIRS[i];
          const slide = curve(t, [[s, -8], [s + 450, 0]]);
          return (
            <Animated.View
              key={i}
              style={[
                styles.stage,
                {
                  left: stageLeft,
                  top: stageTop,
                  opacity: curve(t, [[s, 0], [s + 400, 1]]),
                  transform: [{ translateX: Animated.multiply(slide, dx) }, { translateY: Animated.multiply(slide, dy) }],
                },
              ]}
            >
              {markSvg([d], GOLD)}
              <Animated.View style={[StyleSheet.absoluteFill, { opacity: heat }]}>{markSvg([d], GOLD_HOT)}</Animated.View>
            </Animated.View>
          );
        })}

        {/* Word mark, centred on the ring */}
        <View style={[styles.wordRow, { top: wordTop }]}>
          {WORD.split('').map((ch, j) => {
            const s = 1000 + j * 110;
            return (
              <Animated.View
                key={j}
                style={{
                  marginHorizontal: WORD_SPACING / 2,
                  opacity: curve(t, [[s, 0], [s + 500, 1]]),
                  transform: [{ translateY: curve(t, [[s, 8], [s + 500, 0]]) }],
                }}
              >
                <Animated.Text style={styles.letter}>{ch}</Animated.Text>
              </Animated.View>
            );
          })}
        </View>
      </Animated.View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: NATIVE_BG,
    zIndex: 100000,
    elevation: 100,
  },
  stage: {
    position: 'absolute',
    width: LOGO,
    height: LOGO,
  },
  wordRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: WORD_LINE,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  letter: {
    color: GOLD,
    fontSize: WORD_SIZE,
    lineHeight: WORD_LINE,
    fontWeight: '800',
    textAlign: 'center',
    includeFontPadding: false,
  },
});
