
-- =============================================================================
-- OJAS: Notification rate limiting
-- =============================================================================

BEGIN;

-- 1. Store notification generation history.

CREATE TABLE IF NOT EXISTS public.notification_rate_limits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    sender_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE CASCADE,

    receiver_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE CASCADE,

    event_type TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_rate_limits_no_self
        CHECK (sender_id <> receiver_id),

    CONSTRAINT notification_rate_limits_event_check
        CHECK (
            CHAR_LENGTH(TRIM(event_type))
            BETWEEN 1 AND 100
        )
);

-- 2. Indexes for efficient rate-limit checks.

CREATE INDEX IF NOT EXISTS notification_rate_limits_pair_idx
ON public.notification_rate_limits (
    sender_id,
    receiver_id,
    event_type,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS notification_rate_limits_sender_idx
ON public.notification_rate_limits (
    sender_id,
    event_type,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS notification_rate_limits_created_idx
ON public.notification_rate_limits (created_at);

-- 3. Secure the rate-limit history.

ALTER TABLE public.notification_rate_limits
ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES
ON TABLE public.notification_rate_limits
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, DELETE
ON TABLE public.notification_rate_limits
TO service_role;

-- 4. Atomically check and reserve a notification allowance.

CREATE OR REPLACE FUNCTION
public.reserve_notification_allowance(
    p_sender_id UUID,
    p_receiver_id UUID,
    p_event_type TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_recent_count BIGINT;
    v_now TIMESTAMPTZ;
BEGIN
    -- Validate arguments.
    IF p_sender_id IS NULL
       OR p_receiver_id IS NULL
       OR p_sender_id = p_receiver_id
       OR p_event_type IS NULL
       OR p_event_type <> 'friend_request' THEN

        RETURN FALSE;
    END IF;

    -- Serialize notification reservations for each sender.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'ojas:notification:' ||
            p_sender_id::text || ':' ||
            p_event_type,
            0
        )
    );

    v_now := clock_timestamp();

    -- Rule 1:
    -- Maximum one notification to the same recipient
    -- within a rolling 30-minute period.

    IF EXISTS (
        SELECT 1
        FROM public.notification_rate_limits r
        WHERE r.sender_id = p_sender_id
          AND r.receiver_id = p_receiver_id
          AND r.event_type = p_event_type
          AND r.created_at >
              v_now - INTERVAL '30 minutes'
    ) THEN
        RETURN FALSE;
    END IF;

    -- Rule 2:
    -- Maximum ten notifications from the same sender
    -- within a rolling one-hour period.

    SELECT COUNT(*)
    INTO v_recent_count
    FROM public.notification_rate_limits r
    WHERE r.sender_id = p_sender_id
      AND r.event_type = p_event_type
      AND r.created_at >
          v_now - INTERVAL '1 hour';

    IF v_recent_count >= 10 THEN
        RETURN FALSE;
    END IF;

    -- Reserve the notification allowance.

    INSERT INTO public.notification_rate_limits (
        sender_id,
        receiver_id,
        event_type,
        created_at
    )
    VALUES (
        p_sender_id,
        p_receiver_id,
        p_event_type,
        v_now
    );

    RETURN TRUE;
END;
$$;

-- 5. Restrict function execution.

REVOKE ALL ON FUNCTION
public.reserve_notification_allowance(UUID, UUID, TEXT)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
public.reserve_notification_allowance(UUID, UUID, TEXT)
TO service_role;

COMMIT;

-- =============================================================================
-- End of notification rate-limiting migration
-- =============================================================================
