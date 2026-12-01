-- OJAS Firebase push notification device registration
-- Stores FCM tokens for authenticated user installations.

BEGIN;

-- 1. Create device tokens table
CREATE TABLE IF NOT EXISTS public.device_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    user_id UUID NOT NULL
        REFERENCES auth.users(id) ON DELETE CASCADE,

    fcm_token TEXT NOT NULL UNIQUE,

    installation_id UUID,

    platform TEXT NOT NULL DEFAULT 'android'
        CHECK (platform IN ('android', 'ios')),

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Support existing installations
ALTER TABLE public.device_tokens
ADD COLUMN IF NOT EXISTS installation_id UUID;

-- 3. Create indexes
CREATE INDEX IF NOT EXISTS device_tokens_user_id_idx
ON public.device_tokens (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS
device_tokens_user_installation_idx
ON public.device_tokens (user_id, installation_id);

-- 4. Enable Row Level Security
ALTER TABLE public.device_tokens
ENABLE ROW LEVEL SECURITY;

-- 5. Create ownership policies

DROP POLICY IF EXISTS
"Users can view their own device tokens"
ON public.device_tokens;

CREATE POLICY "Users can view their own device tokens"
ON public.device_tokens
FOR SELECT
TO authenticated
USING (auth.uid() = user_id);


DROP POLICY IF EXISTS
"Users can insert their own device tokens"
ON public.device_tokens;

CREATE POLICY "Users can insert their own device tokens"
ON public.device_tokens
FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = user_id);


DROP POLICY IF EXISTS
"Users can update their own device tokens"
ON public.device_tokens;

CREATE POLICY "Users can update their own device tokens"
ON public.device_tokens
FOR UPDATE
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);


DROP POLICY IF EXISTS
"Users can delete their own device tokens"
ON public.device_tokens;

CREATE POLICY "Users can delete their own device tokens"
ON public.device_tokens
FOR DELETE
TO authenticated
USING (auth.uid() = user_id);

-- 6. Automatic server-side timestamps
CREATE OR REPLACE FUNCTION
public.set_device_token_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

-- 7. Create timestamp trigger
DROP TRIGGER IF EXISTS device_tokens_set_updated_at
ON public.device_tokens;

CREATE TRIGGER device_tokens_set_updated_at
BEFORE INSERT OR UPDATE
ON public.device_tokens
FOR EACH ROW
EXECUTE FUNCTION public.set_device_token_updated_at();

COMMIT;