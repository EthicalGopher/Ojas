
import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import { importPKCS8, SignJWT } from "npm:jose@6";

const PROJECT_ID = "ojas-14526";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FCM_SCOPE =
  "https://www.googleapis.com/auth/firebase.messaging";

interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

interface NotificationRequest {
  user_id: string;
  title: string;
  body: string;
}

let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

// Generate a short-lived Google OAuth access token
async function getFirebaseAccessToken(): Promise<string> {
  if (
    cachedAccessToken &&
    Date.now() < tokenExpiresAt - 60000
  ) {
    return cachedAccessToken;
  }

  const credentials = Deno.env.get(
    "FIREBASE_SERVICE_ACCOUNT"
  );

  if (!credentials) {
    throw new Error("Firebase credentials missing");
  }

  const account: FirebaseServiceAccount =
    JSON.parse(credentials);

  if (
    account.project_id !== PROJECT_ID ||
    !account.client_email ||
    !account.private_key
  ) {
    throw new Error("Invalid Firebase configuration");
  }

  const privateKey = await importPKCS8(
    account.private_key,
    "RS256"
  );

  const assertion = await new SignJWT({
    scope: FCM_SCOPE,
  })
    .setProtectedHeader({
      alg: "RS256",
      typ: "JWT",
    })
    .setIssuer(account.client_email)
    .setAudience(TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type":
        "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type:
        "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error("Firebase authentication failed");
  }

  const result = await response.json();

  if (
    typeof result.access_token !== "string" ||
    typeof result.expires_in !== "number"
  ) {
    throw new Error("Invalid OAuth response");
  }

  cachedAccessToken = result.access_token;
  tokenExpiresAt =
    Date.now() + result.expires_in * 1000;

  return result.access_token;
}

// Send notification to a single device
async function sendFirebaseNotification(
  accessToken: string,
  deviceToken: string,
  title: string,
  body: string
) {
  const response = await fetch(
    `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token: deviceToken,
          notification: {
            title,
            body,
          },
          android: {
            priority: "HIGH",
            ttl: "300s",
            notification: {
              channel_id: "ojas-push",
            },
          },
        },
      }),
      signal: AbortSignal.timeout(15000),
    }
  );

  const result = await response.json().catch(
    () => ({})
  );

  if (response.ok) {
    return {
      success: true,
      invalidToken: false,
    };
  }

  const details = result.error?.details;

  const invalidToken =
    Array.isArray(details) &&
    details.some(
      (detail) =>
        detail["@type"] ===
          "type.googleapis.com/google.firebase.fcm.v1.FcmError" &&
        detail.errorCode === "UNREGISTERED"
    );

  console.warn(
    "[PushServer] FCM request failed:",
    response.status
  );

  return {
    success: false,
    invalidToken,
  };
}

// Server-to-server endpoint only
export default {
  fetch: withSupabase(
    { auth: "secret" },
    async (req, ctx) => {
      if (req.method !== "POST") {
        return Response.json(
          { error: "Method not allowed" },
          { status: 405 }
        );
      }

      try {
        let payload: NotificationRequest;

        try {
          payload = await req.json();
        } catch {
          return Response.json(
            { error: "Invalid JSON" },
            { status: 400 }
          );
        }

        if (
          !payload ||
          typeof payload !== "object"
        ) {
          return Response.json(
            { error: "Invalid request" },
            { status: 400 }
          );
        }

        const { user_id, title, body } = payload;

        const uuidPattern =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        if (
          typeof user_id !== "string" ||
          !uuidPattern.test(user_id) ||
          typeof title !== "string" ||
          typeof body !== "string" ||
          !title.trim() ||
          !body.trim() ||
          title.length > 100 ||
          body.length > 500
        ) {
          return Response.json(
            { error: "Invalid notification fields" },
            { status: 400 }
          );
        }

        // Retrieve registered Android installations
        const { data: devices, error } =
          await ctx.supabaseAdmin
            .from("device_tokens")
            .select("id, fcm_token")
            .eq("user_id", user_id)
            .eq("platform", "android")
            .order("updated_at", {
              ascending: false,
            })
            .limit(20);

        if (error) {
          console.warn(
            "[PushServer] Device lookup failed"
          );

          return Response.json(
            { error: "Device lookup failed" },
            { status: 500 }
          );
        }

        if (!devices?.length) {
          return Response.json({
            success: true,
            sent: 0,
            failed: 0,
            removed: 0,
            message: "No registered Android devices",
          });
        }

        const accessToken =
          await getFirebaseAccessToken();

        let sent = 0;
        let failed = 0;
        let removed = 0;

        const results = await Promise.all(
          devices.map(async (device) => {
            try {
              const result =
                await sendFirebaseNotification(
                  accessToken,
                  device.fcm_token,
                  title.trim(),
                  body.trim()
                );

              if (result.success) {
                sent++;
                return;
              }

              failed++;

              // Delete only confirmed invalid tokens.
              // Match the old token to avoid deleting
              // a registration refreshed concurrently.
              if (result.invalidToken) {
                const { data: deleted, error: deleteError } =
                  await ctx.supabaseAdmin
                    .from("device_tokens")
                    .delete()
                    .eq("id", device.id)
                    .eq("user_id", user_id)
                    .eq("fcm_token", device.fcm_token)
                    .select("id");

                if (!deleteError) {
                  removed += deleted?.length ?? 0;
                } else {
                  console.warn(
                    "[PushServer] Token cleanup failed"
                  );
                }
              }
            } catch {
              failed++;

              console.warn(
                "[PushServer] Device delivery request failed"
              );
            }
          })
        );

        console.log(
          "[PushServer] Send requests completed",
          { sent, failed, removed }
        );

        return Response.json(
          {
            success: failed === 0,
            sent,
            failed,
            removed,
          },
          {
            status: sent === 0 && failed > 0
              ? 502
              : 200,
          }
        );
      } catch {
        console.error(
          "[PushServer] Notification processing failed"
        );

        return Response.json(
          { error: "Notification processing failed" },
          { status: 500 }
        );
      }
    }
  ),
};
