
-- =============================================================================
-- OJAS: Harden friendship system security
-- =============================================================================

BEGIN;

-- 1. Secure the existing friend request RPC.
CREATE OR REPLACE FUNCTION public.send_friend_request_by_username(
    p_sender_id UUID,
    p_receiver_username TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_receiver_id UUID;
    v_existing_status TEXT;
    v_new_id UUID;
BEGIN
    -- Verify the authenticated sender.
    IF auth.uid() IS NULL
       OR p_sender_id IS DISTINCT FROM auth.uid() THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Unauthorized friend request.'
        );
    END IF;

    -- Validate the receiver username.
    IF p_receiver_username IS NULL
       OR TRIM(p_receiver_username) = '' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Please enter a valid username.'
        );
    END IF;

    -- Look up the receiver.
    SELECT id INTO v_receiver_id
    FROM public.profiles
    WHERE LOWER(TRIM(username)) =
          LOWER(TRIM(p_receiver_username));

    IF v_receiver_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Athlete with username "' ||
                     p_receiver_username || '" not found.'
        );
    END IF;

    -- Prevent self-friending.
    IF v_receiver_id = p_sender_id THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'You cannot send a friend request to yourself.'
        );
    END IF;

    -- Serialize RPC requests between the same two users.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            LEAST(p_sender_id, v_receiver_id)::text || ':' ||
            GREATEST(p_sender_id, v_receiver_id)::text,
            0
        )
    );

    -- Check existing friendships in both directions.
    SELECT status INTO v_existing_status
    FROM public.friendships
    WHERE (sender_id = p_sender_id
           AND receiver_id = v_receiver_id)
       OR (sender_id = v_receiver_id
           AND receiver_id = p_sender_id)
    ORDER BY CASE status
        WHEN 'blocked' THEN 1
        WHEN 'accepted' THEN 2
        WHEN 'pending' THEN 3
        ELSE 4
    END
    LIMIT 1;

    IF v_existing_status = 'accepted' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'You are already friends with this athlete.'
        );

    ELSIF v_existing_status = 'pending' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'A friend request is already pending between you two.'
        );

    ELSIF v_existing_status = 'blocked' THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Unable to send friend request.'
        );
    END IF;

    -- Insert or reopen a rejected request.
    INSERT INTO public.friendships (
        sender_id,
        receiver_id,
        status,
        updated_at
    )
    VALUES (
        p_sender_id,
        v_receiver_id,
        'pending',
        NOW()
    )
    ON CONFLICT (sender_id, receiver_id)
    DO UPDATE SET
        status = 'pending',
        updated_at = NOW()
    WHERE public.friendships.status = 'rejected'
    RETURNING id INTO v_new_id;

    IF v_new_id IS NULL THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Unable to send friend request.'
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Friend request sent successfully!',
        'friendship_id', v_new_id
    );
END;
$$;

-- 2. Restrict RPC execution.
REVOKE EXECUTE ON FUNCTION
    public.send_friend_request_by_username(UUID, TEXT)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
    public.send_friend_request_by_username(UUID, TEXT)
TO authenticated;

-- 3. Remove broad UPDATE privileges.
REVOKE UPDATE ON TABLE public.friendships
FROM PUBLIC, anon, authenticated;

REVOKE UPDATE (
    id,
    sender_id,
    receiver_id,
    status,
    created_at,
    updated_at
)
ON TABLE public.friendships
FROM PUBLIC, anon, authenticated;

-- Allow only the fields required by the current frontend.
GRANT UPDATE (status, updated_at)
ON TABLE public.friendships
TO authenticated;

-- 4. Only the receiver may accept a pending request.
DROP POLICY IF EXISTS
    "Users can update their friendships"
ON public.friendships;

CREATE POLICY "Users can accept incoming friend requests"
ON public.friendships
FOR UPDATE
TO authenticated
USING (
    (SELECT auth.uid()) = receiver_id
    AND status = 'pending'
)
WITH CHECK (
    (SELECT auth.uid()) = receiver_id
    AND status = 'accepted'
);

-- 5. Prevent direct client insertion of friendships.
-- The inspected frontend creates requests through the secured RPC.
REVOKE INSERT ON TABLE public.friendships
FROM PUBLIC, anon, authenticated;

REVOKE INSERT (
    id,
    sender_id,
    receiver_id,
    status,
    created_at,
    updated_at
)
ON TABLE public.friendships
FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS
    "Users can send friend requests"
ON public.friendships;

COMMIT;

-- =============================================================================
-- End of friendship security migration
-- =============================================================================
