import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ApiClient } from "./api.js";
import { INSTRUCTIONS } from "./instructions.js";
import { registerCategoryTools } from "./tools/categories.js";
import { registerContractTools } from "./tools/contracts.js";
import { registerDraftTool } from "./tools/draft.js";
import { registerReadTools, registerResources } from "./tools/reads.js";
import { registerReceiptTools } from "./tools/receipts.js";
import { registerRequisitionTools } from "./tools/requisitions.js";
import { registerSourcingTools } from "./tools/sourcing.js";

export function createServer(client: ApiClient): McpServer {
  const server = new McpServer({ name: "hexprocure", version: "0.3.0" }, { instructions: INSTRUCTIONS });
  registerReadTools(server, client);
  registerDraftTool(server, client);
  registerRequisitionTools(server, client);
  registerReceiptTools(server, client);
  registerSourcingTools(server, client);
  registerContractTools(server, client);
  registerCategoryTools(server, client);
  registerResources(server, client);
  return server;
}
