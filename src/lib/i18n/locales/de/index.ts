import { definePack } from "../../index";
import { admin } from "./admin";
import { agentActivity } from "./agent-activity";
import { agentTokens } from "./agent-tokens";
import { analytics } from "./analytics";
import { app } from "./app";
import { approvals } from "./approvals";
import { attachments } from "./attachments";
import { auditLog } from "./audit-log";
import { categories } from "./categories";
import { common } from "./common";
import { contracts } from "./contracts";
import { dashboard } from "./dashboard";
import { enums } from "./enums";
import { invoiceRules } from "./invoice-rules";
import { invoices } from "./invoices";
import { localeSwitch } from "./locale";
import { login } from "./login";
import { nav } from "./nav";
import { poDocument } from "./po-document";
import { purchaseOrders } from "./purchase-orders";
import { qbo } from "./qbo";
import { recurring } from "./recurring";
import { requisitions } from "./requisitions";
import { sourcing } from "./sourcing";
import { suppliers } from "./suppliers";

export const de = definePack("de", {
  ...admin,
  ...agentActivity,
  ...agentTokens,
  ...analytics,
  ...app,
  ...approvals,
  ...attachments,
  ...auditLog,
  ...categories,
  ...common,
  ...contracts,
  ...dashboard,
  ...enums,
  ...invoiceRules,
  ...invoices,
  ...localeSwitch,
  ...login,
  ...nav,
  ...poDocument,
  ...purchaseOrders,
  ...qbo,
  ...recurring,
  ...requisitions,
  ...sourcing,
  ...suppliers,
}, "Deutsch");
