-- Audit events are append-only. This trigger rejects UPDATE and DELETE for every role,
-- including the table owner; TRUNCATE is blocked by a statement-level trigger.
-- Removing these triggers needs a migration (reviewed) or superuser access, and the
-- hash-chain verifier detects any change made while they were off.
CREATE FUNCTION "audit"."reject_audit_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit.audit_events is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_update_delete"
  BEFORE UPDATE OR DELETE ON "audit"."audit_events"
  FOR EACH ROW EXECUTE FUNCTION "audit"."reject_audit_mutation"();
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_truncate"
  BEFORE TRUNCATE ON "audit"."audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit"."reject_audit_mutation"();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "audit"."audit_events" FROM PUBLIC;
