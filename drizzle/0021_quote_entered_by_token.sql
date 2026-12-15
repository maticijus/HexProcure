ALTER TABLE "quotes" ADD COLUMN "entered_by_token_id" uuid REFERENCES "api_tokens"("id") ON DELETE SET NULL;
