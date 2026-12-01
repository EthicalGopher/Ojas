
-- =============================================================================
-- OJAS: Automatic friend request notification trigger
-- =============================================================================

BEGIN;

-- 1. Create the notification enqueue function.

CREATE OR REPLACE FUNCTION
public.enqueue_friend_request_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_deduplication_key TEXT;
    v_event_id UUID;
BEGIN
    -- Only pending friend requests generate notifications.

    IF NEW.status IS DISTINCT FROM 'pending' THEN
        RETURN NEW;
    END IF;

    -- For updates, only notify when a rejected request
    -- is legitimately reopened.

    IF TG_OP = 'UPDATE' THEN
        IF OLD.status IS DISTINCT FROM 'rejected' THEN
            RETURN NEW;
        END IF;
    END IF;

    -- Verify that the sender matches the authenticated user.

    IF auth.uid() IS NULL
       OR auth.uid() IS DISTINCT FROM NEW.sender_id THEN
        RETURN NEW;
    END IF;

    -- Additional protection against self-notifications.

    IF NEW.sender_id = NEW.receiver_id THEN
        RETURN NEW;
    END IF;

    -- Apply notification rate limiting.
    -- Suppressed notifications do not block friend requests.

    IF public.reserve_notification_allowance(
        NEW.sender_id,
        NEW.receiver_id,
        'friend_request'
    ) IS DISTINCT FROM TRUE THEN
        RETURN NEW;
    END IF;

    -- Generate a distinct event identifier for each valid
    -- request creation or reopening.

    v_event_id := gen_random_uuid();

    v_deduplication_key :=
        'friend_request:' ||
        NEW.id::text || ':' ||
        v_event_id::text;

    -- Add the notification to the backend queue.

    INSERT INTO public.notification_queue (
        user_id,
        event_type,
        title,
        body,
        payload,
        deduplication_key,
        status,
        scheduled_at,
        next_attempt_at
    )
    VALUES (
        NEW.receiver_id,
        'friend_request',
        'New Friend Request',
        'You have a new friend request! Open OJAS to respond.',
        jsonb_build_object(
            'friendship_id', NEW.id,
            'sender_id', NEW.sender_id,
            'receiver_id', NEW.receiver_id,
            'event_id', v_event_id
        ),
        v_deduplication_key,
        'pending',
        NOW(),
        NOW()
    )
    ON CONFLICT (deduplication_key) DO NOTHING;

    RETURN NEW;
END;
$$;


-- 2. Prevent direct execution by ordinary application users.

REVOKE ALL ON FUNCTION
public.enqueue_friend_request_notification()
FROM PUBLIC, anon, authenticated;


-- 3. Attach the trigger to the friendships table.

DROP TRIGGER IF EXISTS
friend_request_notification_trigger
ON public.friendships;

CREATE TRIGGER friend_request_notification_trigger
AFTER INSERT OR UPDATE OF status
ON public.friendships
FOR EACH ROW
EXECUTE FUNCTION
public.enqueue_friend_request_notification();

COMMIT;

-- =============================================================================
-- End of automatic friend request notification migration
-- =============================================================================
