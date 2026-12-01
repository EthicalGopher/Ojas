
import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

// =============================================================================
// OJAS: Notification queue processing worker
// =============================================================================

const BATCH_SIZE = 3;
const MAX_NOTIFICATION_AGE_MS = 30 * 60 * 1000;

const PROJECT_URL =
  "https://locsjrjekkyjbeapgreu.supabase.co";

const SEND_NOTIFICATION_URL =
  `${PROJECT_URL}/functions/v1/send-notification`;

interface NotificationJob {
  id: string;
  user_id: string;
  event_type: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
  lock_token: string;
  created_at: string;
}

interface DeliveryResult {
  success?: boolean;
  sent?: number;
  failed?: number;
  removed?: number;
  message?: string;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(value)
  );
}

const worker = {
  fetch: withSupabase(
    { auth: "secret" },
    async (req, ctx) => {
      if (req.method !== "POST") {
        return Response.json(
          { error: "Method not allowed" },
          { status: 405 },
        );
      }

      const secretKey = req.headers.get("apikey");

      if (!secretKey) {
        return Response.json(
          { error: "Missing backend credentials" },
          { status: 401 },
        );
      }

      const admin = ctx.supabaseAdmin;

      const summary = {
        claimed: 0,
        recovered: 0,
        sent: 0,
        skipped: 0,
        partial: 0,
        failure_handled: 0,
        worker_errors: 0,
      };

      // Complete a job using its current lock token.
      async function completeJob(
        job: NotificationJob,
        status: "sent" | "skipped",
      ): Promise<void> {
        const { data, error } = await admin.rpc(
          "complete_notification_job",
          {
            p_job_id: job.id,
            p_lock_token: job.lock_token,
            p_status: status,
          },
        );

        if (error || data !== true) {
          throw new Error("Job completion failed");
        }
      }

      // Record a sanitized failure.
      async function failJob(
        job: NotificationJob,
        reason: string,
        retryable: boolean,
      ): Promise<void> {
        const { data, error } = await admin.rpc(
          "fail_notification_job",
          {
            p_job_id: job.id,
            p_lock_token: job.lock_token,
            p_error: reason,
            p_retryable: retryable,
          },
        );

        if (error || data !== true) {
          throw new Error("Job failure update failed");
        }

        summary.failure_handled++;
      }

      async function processJob(
        job: NotificationJob,
      ): Promise<void> {
        // 1. Reject expired notifications.
        const createdAt = Date.parse(job.created_at);

        if (
          !Number.isFinite(createdAt) ||
          Date.now() - createdAt > MAX_NOTIFICATION_AGE_MS
        ) {
          await completeJob(job, "skipped");
          summary.skipped++;
          return;
        }

        // 2. Only friend requests are supported initially.
        if (job.event_type !== "friend_request") {
          await failJob(
            job,
            "Unsupported notification event",
            false,
          );
          return;
        }

        // 3. Validate event information.
        const friendshipId = job.payload?.friendship_id;
        const senderId = job.payload?.sender_id;
        const receiverId = job.payload?.receiver_id;

        if (
          !isUuid(friendshipId) ||
          !isUuid(senderId) ||
          !isUuid(receiverId) ||
          receiverId !== job.user_id ||
          senderId === receiverId
        ) {
          await failJob(
            job,
            "Invalid notification payload",
            false,
          );
          return;
        }

        // 4. Check whether the friend request still exists.
        const { data: friendship, error: friendshipError } =
          await admin
            .from("friendships")
            .select(
              "id, sender_id, receiver_id, status, updated_at",
            )
            .eq("id", friendshipId)
            .maybeSingle();

        if (friendshipError) {
          await failJob(
            job,
            "Friendship validation failed",
            true,
          );
          return;
        }

        // Skip cancelled, accepted or otherwise outdated requests.
        if (
          !friendship ||
          friendship.status !== "pending" ||
          friendship.sender_id !== senderId ||
          friendship.receiver_id !== receiverId ||
          Date.parse(friendship.updated_at) > createdAt
        ) {
          await completeJob(job, "skipped");
          summary.skipped++;
          return;
        }

        // 5. Check that the job still belongs to this worker.
        const { data: activeJob, error: lockError } =
          await admin
            .from("notification_queue")
            .select("id")
            .eq("id", job.id)
            .eq("status", "processing")
            .eq("lock_token", job.lock_token)
            .maybeSingle();

        if (lockError || !activeJob) {
          throw new Error("Worker lock validation failed");
        }

        // 6. Invoke our existing notification delivery engine.
        let response: Response;

        try {
          response = await fetch(SEND_NOTIFICATION_URL, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: secretKey!,
            },
            body: JSON.stringify({
              user_id: job.user_id,
              title: job.title,
              body: job.body,
            }),
            signal: AbortSignal.timeout(40000),
          });
        } catch {
          await failJob(
            job,
            "Notification delivery request failed",
            true,
          );
          return;
        }

        const result: DeliveryResult | null =
          await response.json().catch(() => null);

        const validCounts =
          result !== null &&
          typeof result === "object" &&
          Number.isInteger(result.sent) &&
          Number.isInteger(result.failed) &&
          result.sent! >= 0 &&
          result.failed! >= 0;

        // 7. Handle a successful or partially successful delivery.
        if (validCounts && result!.sent! > 0) {
          await completeJob(job, "sent");

          summary.sent++;

          if (result!.failed! > 0) {
            summary.partial++;
          }

          return;
        }

        // 8. No registered recipient devices.
        if (
          response.ok &&
          validCounts &&
          result!.success === true &&
          result!.sent === 0 &&
          result!.failed === 0
        ) {
          await completeJob(job, "skipped");
          summary.skipped++;
          return;
        }

        // 9. Retry temporary delivery failures.
        const retryable =
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500 ||
          response.ok;

        await failJob(
          job,
          `Notification delivery unsuccessful (${response.status})`,
          retryable,
        );
      }

      try {
        // Recover jobs abandoned by interrupted workers.
        const { data: recovered, error: recoveryError } =
          await admin.rpc(
            "recover_stale_notification_jobs",
          );

        if (recoveryError) {
          return Response.json(
            { error: "Queue recovery failed" },
            { status: 500 },
          );
        }

        summary.recovered = recovered ?? 0;

        // Atomically claim a small batch.
        const { data: jobs, error: claimError } =
          await admin.rpc(
            "claim_notification_jobs",
            { p_limit: BATCH_SIZE },
          );

        if (claimError) {
          return Response.json(
            { error: "Queue claiming failed" },
            { status: 500 },
          );
        }

        const claimedJobs =
          (jobs ?? []) as NotificationJob[];

        summary.claimed = claimedJobs.length;

        // Process the batch concurrently.
        await Promise.all(
          claimedJobs.map(async (job) => {
            try {
              await processJob(job);
            } catch {
              // Leave ambiguous jobs for stale-lock recovery.
              // Never print credentials or device tokens.
              summary.worker_errors++;

              console.warn(
                "[NotificationWorker] Job processing error",
              );
            }
          }),
        );

        console.log(
          "[NotificationWorker] Processing completed",
          summary,
        );

        return Response.json(
          {
            success: summary.worker_errors === 0,
            ...summary,
          },
          {
            status: summary.worker_errors > 0 ? 500 : 200,
          },
        );
      } catch {
        console.error(
          "[NotificationWorker] Queue processing failed",
        );

        return Response.json(
          { error: "Queue processing failed" },
          { status: 500 },
        );
      }
    },
  ),
};




const SCHEDULER_MESSAGE = "ojas:process-notification-queue:v1";
const SIGNATURE_MAX_AGE_SECONDS = 60;

async function verifySchedulerSignature(
  timestamp: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  if (!/^\d{10}$/.test(timestamp)) {
    return false;
  }

  if (!/^[0-9a-f]{64}$/.test(signature)) {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);
  const issuedAt = Number(timestamp);

  if (
    issuedAt > now + 5 ||
    now - issuedAt > SIGNATURE_MAX_AGE_SECONDS
  ) {
    return false;
  }

  const encoder = new TextEncoder();

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["verify"],
  );

  const signatureBytes = new Uint8Array(32);

  for (let i = 0; i < 32; i++) {
    signatureBytes[i] = parseInt(
      signature.slice(i * 2, i * 2 + 2),
      16,
    );
  }

  return await crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    encoder.encode(
      `${SCHEDULER_MESSAGE}:${timestamp}`,
    ),
  );
}

export default {
  async fetch(req: Request): Promise<Response> {
    const timestamp =
      req.headers.get("x-ojas-timestamp");

    const signature =
      req.headers.get("x-ojas-signature");

    // Reject the previous raw-secret authentication method.
    if (req.headers.has("x-ojas-scheduler-secret")) {
      return Response.json(
        { error: "Unauthorized scheduler request" },
        { status: 401 },
      );
    }

    // Preserve existing backend API key authentication.
    if (timestamp === null && signature === null) {
      return worker.fetch(req);
    }

    if (req.method !== "POST") {
      return Response.json(
        { error: "Method not allowed" },
        { status: 405 },
      );
    }

    const secret =
      Deno.env.get("OJAS_SCHEDULER_SECRET");

    try {
      if (
        !secret ||
        !timestamp ||
        !signature ||
        !(await verifySchedulerSignature(
          timestamp,
          signature,
          secret,
        ))
      ) {
        return Response.json(
          { error: "Unauthorized scheduler request" },
          { status: 401 },
        );
      }

      const keys = JSON.parse(
        Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}",
      );

      const backendKey = keys.default;

      if (
        typeof backendKey !== "string" ||
        !backendKey.startsWith("sb_secret_")
      ) {
        return Response.json(
          { error: "Backend configuration unavailable" },
          { status: 500 },
        );
      }

      const headers = new Headers(req.headers);

      headers.delete("x-ojas-timestamp");
      headers.delete("x-ojas-signature");
      headers.delete("authorization");

      headers.set("apikey", backendKey);

      return await worker.fetch(
        new Request(req, { headers }),
      );
    } catch {
      return Response.json(
        { error: "Scheduler authentication failed" },
        { status: 500 },
      );
    }
  },
};
