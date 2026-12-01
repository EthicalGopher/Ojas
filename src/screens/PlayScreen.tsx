import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StatusBar, StyleSheet, Text, View } from 'react-native';
import { Play } from 'lucide-react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import LogoMark from '../../assets/logo-mark.svg';
import { GameButton } from '../components/game';
import { LoopVideo } from '../features/avatar/components/HeroScreen';

// The title screen after the brand splash: the heroes' film (Veera, Meera, Arjun and the default hero,
// made with Google Flow by scripts/play_film/make_clips.py and cut by scripts/play_film/assemble.py) loops muted behind the logo
// while the background music plays, and a PLAY button leads on. The splash fades out over this screen,
// so it is mounted underneath the splash and fades its own controls in a moment later.

const GOLD = '#C9A163';
const FILM = require('../../assets/video/play_film.mp4');
const POSTER = require('../../assets/video/play_film_poster.jpg');

interface PlayScreenProps {
  onPlay: () => void;
}

export const PlayScreen: React.FC<PlayScreenProps> = ({ onPlay }) => {
  const enter = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 900, delay: 350, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 1100, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 1100, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [enter, pulse]);

  return (
    <View style={styles.container}>
      <StatusBar hidden />
      <LoopVideo source={FILM} poster={POSTER} />

      {/* Shade: darker at the bottom (button) and the top-left (logo) so both read over any shot */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="shadeBottom" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0.45" stopColor="#000" stopOpacity="0" />
              <Stop offset="1" stopColor="#000" stopOpacity="0.7" />
            </LinearGradient>
            <LinearGradient id="shadeLeft" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor="#000" stopOpacity="0.45" />
              <Stop offset="0.4" stopColor="#000" stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#shadeBottom)" />
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#shadeLeft)" />
        </Svg>
      </View>

      <Animated.View
        style={[
          styles.brand,
          { opacity: enter, transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) }] },
        ]}
        pointerEvents="none"
      >
        <LogoMark width={64} height={64} />
        <Text style={styles.word}>OJAS</Text>
      </Animated.View>

      <Animated.View
        style={[
          styles.playWrap,
          {
            opacity: enter,
            transform: [
              { translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) },
              { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.04] }) },
            ],
          },
        ]}
      >
        <GameButton label="PLAY" icon={Play} size="xl" onPress={onPlay} accessibilityLabel="Play" testID="play-button" />
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#0A0909',
    zIndex: 90000,
    elevation: 90,
  },
  brand: {
    position: 'absolute',
    top: 20,
    left: 28,
    flexDirection: 'row',
    alignItems: 'center',
  },
  word: {
    color: GOLD,
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: 8,
    marginLeft: 4,
  },
  playWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 36,
    alignItems: 'center',
  },
});
