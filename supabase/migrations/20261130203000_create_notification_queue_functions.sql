
-- =============================================================================
-- OJAS: Notification queue management functions
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. Atomically claim available notification jobs
-- =============================================================================

CREATE OR REPLACE FUNCTION public.claim_notification_jobs(
    p_limit INTEGER DEFAULT 10
)
RETURNS SETOF public.notification_queue
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    RETURN QUERY
    WITH candidates AS (
        SELECT q.id
        FROM public.notification_queue q
        WHERE q.status IN ('pending', 'retry')
          AND q.scheduled_at <= NOW()
          AND q.next_attempt_at <= NOW()
          AND q.attempts < q.max_attempts
        ORDER BY q.next_attempt_at, q.created_at, q.id
        LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50)
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.notification_queue q
    SET
        status = 'processing',
        attempts = q.attempts + 1,
        locked_at = NOW(),
        lock_token = gen_random_uuid(),
        processed_at = NULL
    FROM candidates c
    WHERE q.id = c.id
    RETURNING q.*;
END;
$$;


-- =============================================================================
-- 2. Complete a claimed notification job
-- =============================================================================

CREATE OR REPLACE FUNCTION public.complete_notification_job(
    p_job_id UUID,
    p_lock_token UUID,
    p_status TEXT DEFAULT 'sent'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    IF p_status IS NULL
       OR p_status NOT IN ('sent', 'skipped') THEN
        RAISE EXCEPTION 'Invalid completion status';
    END IF;

    UPDATE public.notification_queue
    SET
        status = p_status,
        processed_at = NOW(),
        locked_at = NULL,
        lock_token = NULL,
        last_error = NULL
    WHERE id = p_job_id
      AND lock_token = p_lock_token
      AND status = 'processing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN v_updated = 1;
END;
$$;


-- =============================================================================
-- 3. Retry or permanently fail a notification job
-- =============================================================================

CREATE OR REPLACE FUNCTION public.fail_notification_job(
    p_job_id UUID,
    p_lock_token UUID,
    p_error TEXT DEFAULT 'Delivery failed',
    p_retryable BOOLEAN DEFAULT TRUE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE public.notification_queue q
    SET
        status = CASE
            WHEN COALESCE(p_retryable, FALSE)
                 AND q.attempts < q.max_attempts
            THEN 'retry'
            ELSE 'failed'
        END,

        next_attempt_at = CASE
            WHEN COALESCE(p_retryable, FALSE)
                 AND q.attempts < q.max_attempts
            THEN NOW() + make_interval(
                secs => LEAST(
                    3600,
                    60 * power(
                        2,
                        GREATEST(q.attempts - 1, 0)
                    )
                )::double precision
            )
            ELSE q.next_attempt_at
        END,

        processed_at = CASE
            WHEN COALESCE(p_retryable, FALSE)
                 AND q.attempts < q.max_attempts
            THEN NULL
            ELSE NOW()
        END,

        last_error = LEFT(
            COALESCE(p_error, 'Delivery failed'),
            500
        ),

        locked_at = NULL,
        lock_token = NULL

    WHERE q.id = p_job_id
      AND q.lock_token = p_lock_token
      AND q.status = 'processing';

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN v_updated = 1;
END;
$$;


-- =============================================================================
-- 4. Recover abandoned notification jobs
-- =============================================================================

CREATE OR REPLACE FUNCTION public.recover_stale_notification_jobs()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_recovered INTEGER;
BEGIN
    UPDATE public.notification_queue q
    SET
        status = CASE
            WHEN q.attempts >= q.max_attempts
            THEN 'failed'
            ELSE 'retry'
        END,

        next_attempt_at = NOW(),

        processed_at = CASE
            WHEN q.attempts >= q.max_attempts
            THEN NOW()
            ELSE NULL
        END,

        last_error = 'Worker processing lock expired',
        locked_at = NULL,
        lock_token = NULL

    WHERE q.status = 'processing'
      AND q.locked_at < NOW() - INTERVAL '10 minutes';

    GET DIAGNOSTICS v_recovered = ROW_COUNT;

    RETURN v_recovered;
END;
$$;


-- =============================================================================
-- 5. Restrict execution to trusted backend processes
-- =============================================================================

REVOKE ALL ON FUNCTION
public.claim_notification_jobs(INTEGER)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.complete_notification_job(UUID, UUID, TEXT)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.fail_notification_job(UUID, UUID, TEXT, BOOLEAN)
FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
public.recover_stale_notification_jobs()
FROM PUBLIC, anon, authenticated;


GRANT EXECUTE ON FUNCTION
public.claim_notification_jobs(INTEGER)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.complete_notification_job(UUID, UUID, TEXT)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.fail_notification_job(UUID, UUID, TEXT, BOOLEAN)
TO service_role;

GRANT EXECUTE ON FUNCTION
public.recover_stale_notification_jobs()
TO service_role;

COMMIT;

-- =============================================================================
-- End of notification queue management functions
-- =============================================================================
