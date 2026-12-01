
-- =============================================================================
-- OJAS: Secure notification scheduler and history cleanup
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION
public.invoke_notification_worker()
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_secret TEXT;
    v_timestamp TEXT;
    v_signature TEXT;
    v_request_id BIGINT;
BEGIN
    -- Avoid unnecessary HTTP requests when there is no work.

    IF NOT EXISTS (
        SELECT 1
        FROM public.notification_queue q
        WHERE (
            q.status IN ('pending', 'retry')
            AND q.scheduled_at <= NOW()
            AND q.next_attempt_at <= NOW()
            AND q.attempts < q.max_attempts
        )
        OR (
            q.status = 'processing'
            AND q.locked_at < NOW() - INTERVAL '10 minutes'
        )
    ) THEN
        RETURN NULL;
    END IF;

    SELECT decrypted_secret
    INTO STRICT v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'ojas_scheduler_secret';

    IF v_secret IS NULL
       OR LENGTH(v_secret) <> 44 THEN
        RAISE EXCEPTION 'Invalid scheduler configuration';
    END IF;

    v_timestamp :=
        FLOOR(
            EXTRACT(EPOCH FROM clock_timestamp())
        )::bigint::text;

    v_signature := encode(
        extensions.hmac(
            'ojas:process-notification-queue:v1:'
            || v_timestamp,
            v_secret,
            'sha256'
        ),
        'hex'
    );

    SELECT net.http_post(
        url :=
            'https://locsjrjekkyjbeapgreu.supabase.co/functions/v1/process-notification-queue',

        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-ojas-timestamp', v_timestamp,
            'x-ojas-signature', v_signature
        ),

        body := '{}'::jsonb,

        timeout_milliseconds := 120000

    ) INTO v_request_id;

    RETURN v_request_id;
END;
$$;


REVOKE ALL ON FUNCTION
public.invoke_notification_worker()
FROM PUBLIC, anon, authenticated;


-- Schedule the notification worker every minute.

SELECT cron.schedule(
    'ojas-notification-worker',
    '* * * * *',
    'SELECT public.invoke_notification_worker();'
);


-- Keep rate-limit history for 24 hours.
-- Keep completed notification history for 7 days.

SELECT cron.schedule(
    'ojas-notification-cleanup',
    '0 3 * * *',
    $cleanup$
        DELETE FROM public.notification_rate_limits
        WHERE created_at < NOW() - INTERVAL '24 hours';

        DELETE FROM public.notification_queue
        WHERE status IN ('sent', 'skipped', 'failed')
          AND processed_at < NOW() - INTERVAL '7 days';
    $cleanup$
);

-- Keep both schedules inactive until verification.

SELECT cron.alter_job(
    job_id := jobid,
    active := FALSE
)
FROM cron.job
WHERE jobname IN (
    'ojas-notification-worker',
    'ojas-notification-cleanup'
);

COMMIT;

-- =============================================================================
-- End of notification scheduler migration
-- =============================================================================
