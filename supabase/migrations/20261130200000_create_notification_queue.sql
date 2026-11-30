
-- =============================================================================
-- OJAS: Reusable backend notification queue
-- =============================================================================

BEGIN;

-- 1. Create the notification queue.
CREATE TABLE IF NOT EXISTS public.notification_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE CASCADE,

    event_type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,

    payload JSONB NOT NULL DEFAULT '{}'::jsonb,

    deduplication_key TEXT NOT NULL UNIQUE,

    status TEXT NOT NULL DEFAULT 'pending',

    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 3,

    scheduled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    locked_at TIMESTAMPTZ,
    lock_token UUID,

    processed_at TIMESTAMPTZ,
    last_error TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT notification_queue_status_check
        CHECK (
            status IN (
                'pending',
                'processing',
                'retry',
                'sent',
                'skipped',
                'failed'
            )
        ),

    CONSTRAINT notification_queue_attempts_check
        CHECK (
            attempts >= 0
            AND max_attempts BETWEEN 1 AND 10
            AND attempts <= max_attempts
        ),

    CONSTRAINT notification_queue_title_check
        CHECK (CHAR_LENGTH(TRIM(title)) BETWEEN 1 AND 100),

    CONSTRAINT notification_queue_body_check
        CHECK (CHAR_LENGTH(TRIM(body)) BETWEEN 1 AND 500),

    CONSTRAINT notification_queue_event_type_check
        CHECK (CHAR_LENGTH(TRIM(event_type)) BETWEEN 1 AND 100),

    CONSTRAINT notification_queue_deduplication_check
        CHECK (
            CHAR_LENGTH(TRIM(deduplication_key))
            BETWEEN 1 AND 300
        ),

    CONSTRAINT notification_queue_payload_check
        CHECK (jsonb_typeof(payload) = 'object'),

    CONSTRAINT notification_queue_lock_check
        CHECK (
            (
                status = 'processing'
                AND locked_at IS NOT NULL
                AND lock_token IS NOT NULL
            )
            OR
            (
                status <> 'processing'
                AND locked_at IS NULL
                AND lock_token IS NULL
            )
        )
);

-- 2. Create indexes for efficient job processing.

CREATE INDEX IF NOT EXISTS notification_queue_pending_idx
ON public.notification_queue (
    next_attempt_at,
    scheduled_at,
    created_at
)
WHERE status IN ('pending', 'retry');

CREATE INDEX IF NOT EXISTS notification_queue_user_idx
ON public.notification_queue (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notification_queue_event_idx
ON public.notification_queue (event_type, created_at DESC);

CREATE INDEX IF NOT EXISTS notification_queue_processing_idx
ON public.notification_queue (locked_at)
WHERE status = 'processing';

-- 3. Enable Row Level Security.

ALTER TABLE public.notification_queue
ENABLE ROW LEVEL SECURITY;

-- 4. Restrict direct access to trusted backend processes.

REVOKE ALL PRIVILEGES
ON TABLE public.notification_queue
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.notification_queue
TO service_role;

-- No client-facing RLS policies are created.
-- Ordinary application users must not access this queue.

-- 5. Automatically maintain updated_at.

CREATE OR REPLACE FUNCTION
public.set_notification_queue_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION
public.set_notification_queue_updated_at()
FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS
notification_queue_updated_at
ON public.notification_queue;

CREATE TRIGGER notification_queue_updated_at
BEFORE UPDATE ON public.notification_queue
FOR EACH ROW
EXECUTE FUNCTION
public.set_notification_queue_updated_at();

COMMIT;

-- =============================================================================
-- End of notification queue migration
-- =============================================================================
