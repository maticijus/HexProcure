CREATE TABLE "agent_refusals" (
	"token_id" uuid NOT NULL,
	"day" date NOT NULL,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"status" integer NOT NULL,
	"code" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_entity_id" uuid,
	CONSTRAINT "agent_refusals_token_id_day_method_route_status_code_pk" PRIMARY KEY("token_id","day","method","route","status","code")
);
--> statement-breakpoint
ALTER TABLE "agent_refusals" ADD CONSTRAINT "agent_refusals_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE cascade ON UPDATE no action;