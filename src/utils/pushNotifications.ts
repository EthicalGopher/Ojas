import { Platform } from 'react-native';
import { getNotifications } from './streakReminders';
import { supabase } from './supabase';
import { getInstallationId } from './installationId';

// Serialize device registration and removal operations
let operationQueue: Promise<void> = Promise.resolve();

// Prevent registration while logout is in progress
let logoutInProgress = false;

// Execute device operations sequentially
function enqueueOperation<T>(
  operation: () => Promise<T>
): Promise<T> {
  const result = operationQueue.then(operation);

  operationQueue = result.then(
    () => undefined,
    () => undefined
  );

  return result;
}

// Generate Firebase Cloud Messaging token
export async function getFCMToken(): Promise<string | null> {
  if (Platform.OS !== 'android') return null;

  const Notifications = getNotifications();

  if (!Notifications) {
    console.warn('[Push] Notifications unavailable');
    return null;
  }

  try {
    await Notifications.setNotificationChannelAsync('ojas-push', {
      name: 'OJAS Notifications',
      importance: Notifications.AndroidImportance.HIGH,
    });

    const permission = await Notifications.getPermissionsAsync();

    if (!permission.granted) {
      console.log('[Push] Permission not granted');
      return null;
    }

    const token = await Notifications.getDevicePushTokenAsync();

    if (typeof token.data !== 'string') {
      return null;
    }

    console.log('[Push] FCM token generated successfully');

    return token.data;
  } catch {
    console.warn('[Push] FCM registration failed');
    return null;
  }
}

// Register or update the current installation
export async function registerDeviceToken(
  refreshedToken?: string,
  expectedUserId?: string
): Promise<void> {
  if (Platform.OS !== 'android' || logoutInProgress) return;

  return enqueueOperation(async () => {
    if (logoutInProgress) return;

    try {
      const {
        data: { user },
        error: authError,
      } = await supabase.auth.getUser();

      if (authError || !user) {
        console.warn('[Push] No authenticated user');
        return;
      }

      if (expectedUserId && user.id !== expectedUserId) {
        return;
      }

      const Notifications = getNotifications();

      if (!Notifications) return;

      const permission = await Notifications.getPermissionsAsync();

      if (!permission.granted) return;

      const token = refreshedToken ?? (await getFCMToken());

      if (!token || logoutInProgress) return;

      const installationId = await getInstallationId();

      // Verify that the authenticated account has not changed
      const {
        data: { user: activeUser },
        error: activeUserError,
      } = await supabase.auth.getUser();

      if (
        activeUserError ||
        !activeUser ||
        activeUser.id !== user.id ||
        logoutInProgress
      ) {
        return;
      }

      // Migrate a matching legacy registration
      const { error: migrationError } = await supabase
        .from('device_tokens')
        .update({
          installation_id: installationId,
        })
        .eq('user_id', user.id)
        .eq('fcm_token', token)
        .is('installation_id', null);

      if (migrationError) {
        console.warn(
          '[Push] Migration failed:',
          migrationError.code
        );
        return;
      }

      if (logoutInProgress) return;

      // Register or update the current installation
      const { error } = await supabase
        .from('device_tokens')
        .upsert(
          {
            user_id: user.id,
            installation_id: installationId,
            fcm_token: token,
            platform: Platform.OS,
          },
          {
            onConflict: 'user_id,installation_id',
          }
        );

      if (error) {
        console.warn(
          '[Push] Token registration failed:',
          error.code
        );
        return;
      }

      console.log('[Push] Device token registered successfully');
    } catch {
      console.warn('[Push] Device registration failed');
    }
  });
}

// Remove the current installation's registration
export async function unregisterDeviceToken(): Promise<void> {
  if (Platform.OS !== 'android') return;

  return enqueueOperation(async () => {
    const installationId = await getInstallationId();

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      throw new Error('Unable to verify authenticated user');
    }

    // Remove the installation-based registration
    const { error } = await supabase
      .from('device_tokens')
      .delete()
      .eq('user_id', user.id)
      .eq('installation_id', installationId);

    if (error) {
      console.warn('[Push] Token removal failed:', error.code);
      throw new Error('Unable to remove device registration');
    }

    // Check whether legacy registrations still exist
    const { data: legacyRows, error: legacyCheckError } =
      await supabase
        .from('device_tokens')
        .select('id')
        .eq('user_id', user.id)
        .is('installation_id', null)
        .limit(1);

    if (legacyCheckError) {
      throw new Error('Unable to verify legacy registrations');
    }

    // Remove only a legacy record matching this device's token
    if (legacyRows && legacyRows.length > 0) {
      const Notifications = getNotifications();

      if (!Notifications) {
        throw new Error('Notifications unavailable');
      }

      const token = await Notifications.getDevicePushTokenAsync();

      if (typeof token.data !== 'string') {
        throw new Error('Invalid device token');
      }

      const { error: legacyError } = await supabase
        .from('device_tokens')
        .delete()
        .eq('user_id', user.id)
        .eq('fcm_token', token.data)
        .is('installation_id', null);

      if (legacyError) {
        console.warn('[Push] Legacy cleanup failed:', legacyError.code);
        throw new Error('Unable to remove legacy registration');
      }
    }

    console.log('[Push] Device token removal request successful');
  });
}

// Perform device cleanup and authentication logout together
export async function signOutWithDeviceCleanup(): Promise<void> {
  if (logoutInProgress) {
    throw new Error('Logout already in progress');
  }

  logoutInProgress = true;

  try {
    await unregisterDeviceToken();

    const { error } = await supabase.auth.signOut();

    if (error) throw error;
  } finally {
    logoutInProgress = false;
  }
}

// Listen for Firebase token changes
export function startPushTokenListener(
  expectedUserId?: string
): () => void {
  if (Platform.OS !== 'android') {
    return () => {};
  }

  const Notifications = getNotifications();

  if (!Notifications) {
    return () => {};
  }

  let active = true;

  const subscription = Notifications.addPushTokenListener(
    async (token) => {
      if (!active || logoutInProgress) return;

      if (typeof token.data !== 'string') return;

      try {
        const permission =
          await Notifications.getPermissionsAsync();

        if (!permission.granted) return;

        if (!active || logoutInProgress) return;

        console.log('[Push] FCM token refresh event received');

        await registerDeviceToken(
          token.data,
          expectedUserId
        );
      } catch {
        console.warn('[Push] Token refresh handling failed');
      }
    }
  );

  return () => {
    active = false;
    subscription.remove();
  };
}
