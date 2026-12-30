-- G4-A2.3: durable revocation and monotonic authentication generations.
-- Existing sessions have no verifiable state history. Require fresh login on upgrade.
ALTER TABLE app_users ADD COLUMN auth_epoch BIGINT NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
ALTER TABLE tenant_memberships ADD COLUMN auth_epoch BIGINT NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
ALTER TABLE tenants ADD COLUMN auth_epoch BIGINT NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
ALTER TABLE user_password_credentials ADD COLUMN auth_epoch BIGINT NOT NULL DEFAULT 0 CHECK (auth_epoch >= 0);
ALTER TABLE auth_sessions ADD COLUMN user_epoch BIGINT NOT NULL DEFAULT 0 CHECK (user_epoch >= 0);
ALTER TABLE auth_sessions ADD COLUMN membership_epoch BIGINT NOT NULL DEFAULT 0 CHECK (membership_epoch >= 0);
ALTER TABLE auth_sessions ADD COLUMN tenant_epoch BIGINT NOT NULL DEFAULT 0 CHECK (tenant_epoch >= 0);
ALTER TABLE auth_sessions ADD COLUMN credential_epoch BIGINT NOT NULL DEFAULT 0 CHECK (credential_epoch >= 0);
UPDATE auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at) WHERE revoked_at IS NULL;
CREATE INDEX idx_auth_sessions_tenant_live ON auth_sessions (tenant_id) WHERE revoked_at IS NULL;

-- Invoker rights; no privilege escalation. The epoch is controlled by the trigger, not the caller.
CREATE FUNCTION bump_auth_epoch_app_users() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.auth_epoch := OLD.auth_epoch;
  IF NEW.account_state IS DISTINCT FROM OLD.account_state OR NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.auth_epoch := OLD.auth_epoch + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_epoch_app_users BEFORE UPDATE ON app_users
FOR EACH ROW EXECUTE FUNCTION bump_auth_epoch_app_users();
CREATE FUNCTION revoke_auth_app_users() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  EXECUTE format('UPDATE %I.auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at) WHERE revoked_at IS NULL AND user_id = $1', TG_TABLE_SCHEMA)
    USING OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_revoke_app_users AFTER UPDATE ON app_users
FOR EACH ROW WHEN (OLD.auth_epoch IS DISTINCT FROM NEW.auth_epoch)
EXECUTE FUNCTION revoke_auth_app_users();

CREATE FUNCTION bump_auth_epoch_tenant_memberships() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.auth_epoch := OLD.auth_epoch;
  IF NEW.membership_state IS DISTINCT FROM OLD.membership_state THEN
    NEW.auth_epoch := OLD.auth_epoch + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_epoch_tenant_memberships BEFORE UPDATE ON tenant_memberships
FOR EACH ROW EXECUTE FUNCTION bump_auth_epoch_tenant_memberships();
CREATE FUNCTION revoke_auth_tenant_memberships() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  EXECUTE format('UPDATE %I.auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at) WHERE revoked_at IS NULL AND tenant_id = $1 AND user_id = $2', TG_TABLE_SCHEMA)
    USING OLD.tenant_id, OLD.user_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_revoke_tenant_memberships AFTER UPDATE ON tenant_memberships
FOR EACH ROW WHEN (OLD.auth_epoch IS DISTINCT FROM NEW.auth_epoch)
EXECUTE FUNCTION revoke_auth_tenant_memberships();

CREATE FUNCTION bump_auth_epoch_tenants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.auth_epoch := OLD.auth_epoch;
  IF NEW.lifecycle_state IS DISTINCT FROM OLD.lifecycle_state THEN
    NEW.auth_epoch := OLD.auth_epoch + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_epoch_tenants BEFORE UPDATE ON tenants
FOR EACH ROW EXECUTE FUNCTION bump_auth_epoch_tenants();
CREATE FUNCTION revoke_auth_tenants() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  EXECUTE format('UPDATE %I.auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at) WHERE revoked_at IS NULL AND tenant_id = $1', TG_TABLE_SCHEMA)
    USING OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_revoke_tenants AFTER UPDATE ON tenants
FOR EACH ROW WHEN (OLD.auth_epoch IS DISTINCT FROM NEW.auth_epoch)
EXECUTE FUNCTION revoke_auth_tenants();

CREATE FUNCTION bump_auth_epoch_user_password_credentials() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.auth_epoch := OLD.auth_epoch;
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash OR NEW.changed_at IS DISTINCT FROM OLD.changed_at THEN
    NEW.auth_epoch := OLD.auth_epoch + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_epoch_user_password_credentials BEFORE UPDATE ON user_password_credentials
FOR EACH ROW EXECUTE FUNCTION bump_auth_epoch_user_password_credentials();
CREATE FUNCTION revoke_auth_user_password_credentials() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  EXECUTE format('UPDATE %I.auth_sessions SET revoked_at = GREATEST(clock_timestamp(), issued_at) WHERE revoked_at IS NULL AND user_id = $1', TG_TABLE_SCHEMA)
    USING OLD.user_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_revoke_user_password_credentials AFTER UPDATE ON user_password_credentials
FOR EACH ROW WHEN (OLD.auth_epoch IS DISTINCT FROM NEW.auth_epoch)
EXECUTE FUNCTION revoke_auth_user_password_credentials();

-- A revoked token cannot be restored by a normal UPDATE; session identity and lifetime are immutable.
CREATE FUNCTION protect_auth_session_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF ROW(NEW.token_digest, NEW.tenant_id, NEW.user_id, NEW.issued_at, NEW.expires_at,
         NEW.user_epoch, NEW.membership_epoch, NEW.tenant_epoch, NEW.credential_epoch)
    IS DISTINCT FROM ROW(OLD.token_digest, OLD.tenant_id, OLD.user_id, OLD.issued_at, OLD.expires_at,
         OLD.user_epoch, OLD.membership_epoch, OLD.tenant_epoch, OLD.credential_epoch)
    OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'Session identity, lifetime and final revocation are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_auth_session_update BEFORE UPDATE ON auth_sessions
FOR EACH ROW EXECUTE FUNCTION protect_auth_session_update();
