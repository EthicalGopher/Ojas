import React, { useState, useEffect } from 'react';
import { AppState, StyleSheet, View, Text, TouchableOpacity } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as ScreenOrientation from 'expo-screen-orientation';

import { CharacterCreator, creatorDoneKey, useCharacterCreator } from '../features/avatar/components/CharacterCreator';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GetStartedScreen } from '../screens/GetStartedScreen';
import { LoadingScreen } from '../screens/LoadingScreen';
import { FFALoadingScreen } from '../screens/FFALoadingScreen';
import { HomeScreen } from '../components/HomeScreen';
import { AuthModal } from '../features/auth/components/AuthModal';
import { CameraScreen } from '../features/camera/components/CameraScreen';
import { MatchCameraScreen, MatchMode } from '../features/match/components/MatchCameraScreen';
import { StreakSplash } from '../components/StreakSplash';
import { AppSplash } from '../components/AppSplash';
import { PlayScreen } from '../screens/PlayScreen';
import { AppTutorial } from '../components/AppTutorial';
import { CoachMarks } from '../features/tour/CoachMarks';
import { AlertHost } from '../components/alert';
import { requireEnergy } from '../components/game/EnergyMeter';
import { hasEnergyForMatch, useEnergyStore } from '../store/energyStore';
import { showAlert } from '../components/alert';
import { useTourStore } from '../features/tour/tourStore';

import { Swords, Video, Zap, Check, X, Flame } from 'lucide-react-native';
import { Avatar } from '../components/Avatar';
import type { MainTab } from '../components/HomeScreen';
import type { ModelComplexity } from '../utils/deviceSpecs';
import { connectMatchSocket, disconnectMatchSocket } from '../utils/matchmaking';
import { useGameStats } from '../hooks/useGameStats';
import { juice } from '../juice/juice';
import { getNotifications, scheduleStreakReminders } from '../utils/streakReminders';
import {
  registerDeviceToken,
  startPushTokenListener,
} from '../utils/pushNotifications';
import type { SimulatedOpponent } from '../utils/simulatedOpponent';
import { supabase } from '../utils/supabase';
import { SessionOrigin, useUserStore } from '../store/userStore';
import { makeStyles, ThemeColors, useColors } from '../theme';
import {
  initBattleChannel,
  acceptCustomBattleInvite,
  declineCustomBattleInvite,
  BattleInvite,
} from '../utils/customBattleService';

export default function AppShell() {
  const colors = useColors();
  const styles = useStyles();
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isMatchCamera, setIsMatchCamera] = useState<boolean>(false);
  const [matchWaiting, setMatchWaiting] = useState<boolean>(false);
  const [isFFALobby, setIsFFALobby] = useState<boolean>(false);
  const [ffaLobbyCountdown, setFfaLobbyCountdown] = useState<number>(30);
  const [ffaLobbyPlayerCount, setFfaLobbyPlayerCount] = useState<number>(1);
  const [waitingTitle, setWaitingTitle] = useState<string>('FINDING OPPONENT');
  const [waitingMessage, setWaitingMessage] = useState<string>('Searching for a worthy rival in the queue...');
  const [waitingBadge, setWaitingBadge] = useState<string | undefined>(undefined);
  const [waitingSubInfo, setWaitingSubInfo] = useState<string | undefined>(undefined);
  const [opponentUsername, setOpponentUsername] = useState<string>('');
  const [matchMode, setMatchMode] = useState<MatchMode>('faceoff');
  const [matchExerciseId, setMatchExerciseId] = useState<string>('1');
  const [simulatedOpponent, setSimulatedOpponent] = useState<SimulatedOpponent | null>(null);
  // Sessions started from the lobby return to the lobby instead of Exercise Detail.
  const [sessionOrigin, setSessionOrigin] = useState<SessionOrigin>('other');
  const [selectedModel, setSelectedModel] = useState<ModelComplexity>('medium');
  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);
  const [brandDone, setBrandDone] = useState<boolean>(false); // the brand splash has played
  const [splashDone, setSplashDone] = useState<boolean>(false); // ...and PLAY was pressed on the title screen
  const [incomingInvite, setIncomingInvite] = useState<BattleInvite | null>(null);

  const [soloExerciseId, setSoloExerciseId] = useState<string>('1');
  const [soloExerciseName, setSoloExerciseName] = useState<string>('Squats');
  const [isAiTutorMode, setIsAiTutorMode] = useState<boolean>(false);
  const { activeTab, setActiveTab, setUser } = useUserStore();
  const profile = useUserStore((s) => s.profile);
  const isGuest = useUserStore((s) => s.isGuest);
  const guestTutorialDone = useUserStore((s) => s.guestTutorialDone);
  const tutorialReplay = useUserStore((s) => s.tutorialReplay);
  const completeTutorial = useUserStore((s) => s.completeTutorial);
  const tourRunning = useTourStore((s) => s.running);
  const { streak } = useGameStats();

  // Match energy for this player (server for accounts, device for guests); re-read when the app comes back.
  useEffect(() => {
    const load = () => useEnergyStore.getState().load(currentUser?.id ?? null, !!currentUser?.isGuest);
    load();
    if (!currentUser) return;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') load();
    });
    return () => sub.remove();
  }, [currentUser?.id, currentUser?.isGuest]);

  // Keep tomorrow's streak reminders in step with today's activity.
  useEffect(() => {
    if (!currentUser) return;
    scheduleStreakReminders(streak).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.id, streak.current, streak.activeToday]);




  // Register Firebase device token and monitor token changes.
  useEffect(() => {
    if (!currentUser?.id || isGuest || currentUser.isGuest) return;
    if (isAuthLoading || !splashDone) return;

    const userId = currentUser.id;
    const stopTokenListener = startPushTokenListener(userId);

    registerDeviceToken(undefined, userId).catch((error) => {
      console.warn('[Push] Initialization failed:', error);
    });

    return () => {
      stopTokenListener();
    };
  }, [
    currentUser?.id,
    currentUser?.isGuest,
    isGuest,
    isAuthLoading,
    splashDone,
  ]);

  // Tapping a reminder opens the Train tab.
  useEffect(() => {
    const Notifications = getNotifications();
    if (!Notifications) return;
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      if (response.notification.request.content.data?.screen === 'workouts') setActiveTab('workouts');
    });
    return () => sub.remove();
  }, [setActiveTab]);

  // Listen for incoming 1v1 battle invites from friends
  useEffect(() => {
    if (!currentUser?.id) return;

    const cleanup = initBattleChannel(currentUser.id, (invite) => {
      setIncomingInvite(invite);
    });

    return () => {
      cleanup();
    };
  }, [currentUser?.id]);

  // Auth initialization
  useEffect(() => {
    const initAuth = async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.user) {
          setCurrentUser(session.user);
          setUser(session.user);
        }
      } catch (e) {
        console.warn('Auth session check failed:', e);
      } finally {
        setIsAuthLoading(false);
      }
    };

    initAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (session?.user) {
        setCurrentUser(session.user);
        setUser(session.user);
      } else {
        setCurrentUser(null);
        setUser(null);
      }
      setIsAuthLoading(false);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [setUser]);


  // The whole app is landscape (game layout). Re-assert the lock whenever the screen changes, because
  // camera screens used to change it.
  useEffect(() => {
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE).catch(() => {});
  }, [isFullscreen, isMatchCamera]);

  const handleAcceptIncomingInvite = async () => {
    if (!incomingInvite) return;
    // Out of energy: the challenge is declined (the sender is not left waiting) and the player sees why.
    if (!hasEnergyForMatch()) {
      declineCustomBattleInvite(incomingInvite).catch(() => {});
      setIncomingInvite(null);
      requireEnergy();
      return;
    }
    const currentUsername =
      currentUser?.user_metadata?.username ||
      currentUser?.email?.split('@')[0] ||
      'Player';

    const matchRoomId = await acceptCustomBattleInvite(incomingInvite, currentUsername);
    const opponent = incomingInvite.senderUsername;
    const mode: MatchMode = 'quickjoin'; // faceoff invites from older versions open the same duel
    const exerciseId = incomingInvite.exerciseId;

    setIncomingInvite(null);

    // Connect to the room and open match camera
    connectMatchSocket(currentUsername, matchRoomId);
    setSessionOrigin('other');
    setSimulatedOpponent(null);
    setOpponentUsername(opponent);
    setMatchMode(mode);
    setMatchExerciseId(exerciseId);
    setIsMatchCamera(true);
    setIsFullscreen(true);
  };

  const handleDeclineIncomingInvite = async () => {
    if (!incomingInvite) return;
    await declineCustomBattleInvite(incomingInvite);
    setIncomingInvite(null);
  };

  // A friend's 1v1 challenge opens in the alert box.
  useEffect(() => {
    if (!incomingInvite) return;
    const invite = incomingInvite;
    showAlert(
      '1v1 challenge',
      `@${invite.senderUsername} has challenged you to a 1v1 ${invite.exerciseName} duel! Accepting uses 1 energy.`,
      [
        { text: 'Decline', style: 'cancel', onPress: handleDeclineIncomingInvite },
        { text: 'Accept battle', onPress: handleAcceptIncomingInvite },
      ],
      {
        tone: 'info',
        body: () => (
          <View style={styles.inviteAvatarRow}>
            <View style={styles.avatarGlowRing}>
              <Avatar username={invite.senderUsername} size={56} config={invite.senderAvatar} />
            </View>
            <Swords size={22} color={colors.accent} />
            <Text style={styles.inviteSenderName}>@{invite.senderUsername}</Text>
          </View>
        ),
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingInvite]);

  // New users see the tutorial once: profiles.is_tutorial is false until they finish or skip it.
  // Only an explicit false counts, so a missing column or an unloaded profile never shows it.
  const needsTutorial = isGuest ? guestTutorialDone === false : profile?.is_tutorial === false;
  const creatorOpen = useCharacterCreator((s) => s.open);
  const showTutorial =
    splashDone && !!currentUser && !isFullscreen && !isMatchCamera && !creatorOpen && (needsTutorial || tutorialReplay);

  // New accounts create their character first (once), then get the tutorial.
  useEffect(() => {
    const id = currentUser?.id;
    if (!splashDone || !id || isGuest || profile?.is_tutorial !== false) return;
    AsyncStorage.getItem(creatorDoneKey(id))
      .then((done) => {
        if (!done) useCharacterCreator.getState().show();
      })
      .catch(() => {});
  }, [splashDone, currentUser?.id, isGuest, profile?.is_tutorial]);

  if (isAuthLoading) {
    return (
      <SafeAreaProvider>
        <AppSplash />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      {/* The first touch anywhere allows music to start (design 3.4: no music before the first tap). */}
      <View style={styles.container} onTouchStart={juice.unlock}>
        {!currentUser ? (
          <GetStartedScreen
            onGetStarted={() => {
              setAuthMode('signup');
              setShowAuthModal(true);
            }}
            onLogIn={() => {
              setAuthMode('signin');
              setShowAuthModal(true);
            }}
            onContinueAsGuest={() => {
              const guestUser = {
                id: 'guest_athlete_local',
                email: 'guest@offline.local',
                isGuest: true,
                user_metadata: {
                  username: 'Guest Athlete',
                  fitness_goal: 'Offline Training',
                },
              };
              setCurrentUser(guestUser);
              setUser(guestUser);
              setActiveTab('home');
            }}
          />
        ) : isMatchCamera ? (
          <MatchCameraScreen
            key={`match-${matchMode}-${opponentUsername}-${matchExerciseId}`}
            selectedModel={selectedModel}
            mode={matchMode}
            opponentUsername={opponentUsername}
            selfUsername={currentUser?.user_metadata?.username || currentUser?.email || 'user'}
            exerciseId={matchExerciseId}
            simulatedOpponent={simulatedOpponent}
            onClose={() => {
              setTimeout(() => {
                setSimulatedOpponent(null);
                setIsMatchCamera(false);
                setIsFullscreen(false);
                setActiveTab(sessionOrigin === 'train' ? 'workouts' : 'home');
                if (sessionOrigin === 'lobby') {
                  useUserStore.getState().setHomeSubTab('lobby');
                } else if (sessionOrigin !== 'train' && matchExerciseId) {
                  useUserStore.getState().setSelectedExerciseId(matchExerciseId);
                }
              }, 0);
            }}
            onOpenHistory={() => {
              setTimeout(() => {
                setSimulatedOpponent(null);
                setIsMatchCamera(false);
                setIsFullscreen(false);
                useUserStore.getState().openProfileTab('history');
              }, 0);
            }}
          />
        ) : isFullscreen ? (
          <CameraScreen
            selectedModel={selectedModel}
            exerciseId={soloExerciseId}
            exerciseName={soloExerciseName}
            isAiTutor={isAiTutorMode}
            onClose={() => {
              setIsFullscreen(false);
              setIsAiTutorMode(false);
              setActiveTab(sessionOrigin === 'train' ? 'workouts' : 'home');
              if (sessionOrigin === 'lobby') {
                useUserStore.getState().setHomeSubTab('lobby');
              } else if (sessionOrigin !== 'train' && soloExerciseId) {
                useUserStore.getState().setSelectedExerciseId(soloExerciseId);
              }
            }}
          />
        ) : (
          <View style={{ flex: 1 }}>
            <HomeScreen
              activeTab={activeTab as MainTab}
              onTabChange={setActiveTab}
              onOpenCamera={(exerciseId?: string, exerciseName?: string, isTutor?: boolean, origin?: SessionOrigin) => {
                setSessionOrigin(origin ?? 'other');
                if (exerciseId) setSoloExerciseId(exerciseId);
                if (exerciseName) setSoloExerciseName(exerciseName);
                setIsAiTutorMode(!!isTutor);
                setIsFullscreen(true);
              }}
              onOpenMatchCamera={(opponent: string, mode: MatchMode, exerciseId?: string, simulated?: SimulatedOpponent, origin?: SessionOrigin) => {
                setSessionOrigin(origin ?? 'other');
                setSimulatedOpponent(simulated ?? null);
                setMatchWaiting(false);
                setIsFFALobby(false);
                setOpponentUsername(opponent);
                setMatchMode(mode);
                if (exerciseId) setMatchExerciseId(exerciseId);
                setIsMatchCamera(true);
                setIsFullscreen(true);
              }}
              onEnterQueue={(title?: string, message?: string, badge?: string, subInfo?: string, isFFA?: boolean) => {
                setWaitingTitle(title || 'FINDING OPPONENT');
                setWaitingMessage(message || 'Searching for a worthy rival in the queue...');
                setWaitingBadge(badge);
                setWaitingSubInfo(subInfo);
                setIsFFALobby(!!isFFA);
                if (isFFA) {
                  setFfaLobbyCountdown(30);
                  setFfaLobbyPlayerCount(1);
                }
                setMatchWaiting(true);
              }}
              onUpdateQueueStatus={(title?: string, message?: string, badge?: string, subInfo?: string, countdown?: number, playerCount?: number) => {
                if (title) setWaitingTitle(title);
                if (message) setWaitingMessage(message);
                if (badge !== undefined) setWaitingBadge(badge);
                if (subInfo !== undefined) setWaitingSubInfo(subInfo);
                if (typeof countdown === 'number') setFfaLobbyCountdown(countdown);
                if (typeof playerCount === 'number') setFfaLobbyPlayerCount(playerCount);
              }}
              onCancelQueue={() => {
                disconnectMatchSocket();
                setMatchWaiting(false);
                setIsFFALobby(false);
              }}
              onShowAuthModal={() => {
                setAuthMode('signin');
                setShowAuthModal(true);
              }}
              currentUser={currentUser}
              selectedModel={selectedModel}
              onSelectModel={setSelectedModel}
              onLogout={() => {
                setCurrentUser(null);
                // Guests have no Supabase session, so onAuthStateChange never clears the store for them.
                setUser(null);
                setActiveTab('home');
              }}
            />

          </View>
        )}

        <AuthModal
          visible={showAuthModal}
          initialMode={authMode}
          onClose={() => setShowAuthModal(false)}
          onUserChange={(user) => {
            setCurrentUser(user);
            if (user) setShowAuthModal(false);
          }}
        />

        {matchWaiting && isFFALobby ? (
          <FFALoadingScreen
            serverSeconds={ffaLobbyCountdown}
            playerCount={ffaLobbyPlayerCount}
            maxPlayers={10}
            title={waitingTitle}
            message={waitingMessage}
            fullScreen={false}
            onCancel={() => {
              disconnectMatchSocket();
              setMatchWaiting(false);
              setIsFFALobby(false);
            }}
          />
        ) : matchWaiting ? (
          <LoadingScreen
            title={waitingTitle}
            message={waitingMessage}
            badgeText={waitingBadge}
            subInfo={waitingSubInfo}
            fullScreen={false}
            onCancel={() => {
              disconnectMatchSocket();
              setMatchWaiting(false);
              setIsFFALobby(false);
            }}
          />
        ) : null}

        {/* Daily streak moment, over everything including the tab bar */}
        {splashDone && currentUser && !isFullscreen && !isMatchCamera && !showTutorial && !tourRunning && <StreakSplash />}

        {/* First-run tutorial (while profiles.is_tutorial is false): a welcome screen, then an
            interactive tour that spotlights each real button. Finishing or skipping either one
            sets is_tutorial = true. */}
        <AppTutorial
          visible={showTutorial && !tourRunning}
          onStart={() => {
            const u = useUserStore.getState();
            u.setActiveTab('home');
            u.setHomeSubTab('lobby');
            useTourStore.getState().start();
          }}
          onSkip={() => completeTutorial()}
        />
        {tourRunning && !isFullscreen && !isMatchCamera && (
          <CoachMarks
            onFinish={() => {
              useTourStore.getState().stop();
              completeTutorial();
            }}
          />
        )}

        <CharacterCreator />

        {/* Title screen: the heroes' film behind a PLAY button. Mounted under the brand splash, which
            fades out over it. PLAY goes into the app, or to sign-in for someone not logged in. */}
        {!splashDone && (
          <PlayScreen
            onPlay={() => {
              setSplashDone(true);
              if (!currentUser) {
                setAuthMode('signin');
                setShowAuthModal(true);
              }
            }}
          />
        )}

        {/* Brand splash: stays over the app until auth is done, then fades out */}
        {!brandDone && (
          <AppSplash
            ready
            onDone={() => {
              setBrandDone(true);
              // Background music starts as the splash ends, without waiting for a first tap.
              juice.music.play('menu');
              juice.unlock();
            }}
          />
        )}

        {/* Ojas's own alert box (showAlert), over everything */}
        <AlertHost />
      </View>
    </SafeAreaProvider>
  );
}

const useStyles = makeStyles((colors: ThemeColors) =>
  StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  matchWaitingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.88)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100,
  },
  matchWaitingCard: {
    backgroundColor: colors.surface,
    borderRadius: 28,
    padding: 32,
    alignItems: 'center',
    width: '80%',
    maxWidth: 320,
    borderWidth: 1,
    borderColor: colors.border,
  },
  matchWaitingTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
    marginTop: 20,
    marginBottom: 8,
  },
  matchWaitingDesc: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 24,
  },
  cancelQueueButton: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    borderWidth: 1,
    borderColor: '#EF4444',
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 20,
  },
  cancelQueueButtonText: {
    color: '#EF4444',
    fontSize: 14,
    fontWeight: '700',
  },
  centerLoading: {
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: colors.surfaceSunken,
  },
  loadingText: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 14,
  },
  inviteAvatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  inviteSenderName: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '900',
    flexShrink: 1,
  },
  avatarGlowRing: {
    padding: 3,
    borderRadius: 44,
    borderWidth: 2,
    borderColor: '#C8B6FF',
  },
})
);
