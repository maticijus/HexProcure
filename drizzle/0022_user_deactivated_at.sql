SET LOCAL lock_timeout = '5s';
ALTER TABLE "users" ADD COLUMN "deactivated_at" timestamp with time zone;
