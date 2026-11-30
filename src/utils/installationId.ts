import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';

const INSTALLATION_ID_KEY = 'ojas.push.installationId';

let installationIdPromise: Promise<string> | null = null;

// Retrieve or generate a persistent installation ID
export function getInstallationId(): Promise<string> {
  if (!installationIdPromise) {
    installationIdPromise = (async () => {
      const existingId = await AsyncStorage.getItem(
        INSTALLATION_ID_KEY
      );

      if (existingId) {
        return existingId;
      }

      const newId = Crypto.randomUUID();

      await AsyncStorage.setItem(
        INSTALLATION_ID_KEY,
        newId
      );

      return newId;
    })().catch((error) => {
      installationIdPromise = null;
      throw error;
    });
  }

  return installationIdPromise;
}