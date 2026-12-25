import { admin } from "./en/admin";
import { agentActivity } from "./en/agent-activity";
import { agentTokens } from "./en/agent-tokens";
import { auditLog } from "./en/audit-log";
import { analytics } from "./en/analytics";
import { app } from "./en/app";
import { approvals } from "./en/approvals";
import { attachments } from "./en/attachments";
import { categories } from "./en/categories";
import { common } from "./en/common";
import { contracts } from "./en/contracts";
import { dashboard } from "./en/dashboard";
import { enums } from "./en/enums";
import { invoices } from "./en/invoices";
import { invoiceRules } from "./en/invoice-rules";
import { localeSwitch } from "./en/locale";
import { login } from "./en/login";
import { nav } from "./en/nav";
import { poDocument } from "./en/po-document";
import { purchaseOrders } from "./en/purchase-orders";
import { qbo } from "./en/qbo";
import { recurring } from "./en/recurring";
import { requisitions } from "./en/requisitions";
import { sourcing } from "./en/sourcing";
import { suppliers } from "./en/suppliers";

// One import and one spread per area file; add new areas here.
export const en = {
  ...admin,
  ...agentActivity,
  ...agentTokens,
  ...auditLog,
  ...analytics,
  ...app,
  ...approvals,
  ...attachments,
  ...categories,
  ...common,
  ...contracts,
  ...dashboard,
  ...enums,
  ...invoices,
  ...invoiceRules,
  ...login,
  ...nav,
  ...localeSwitch,
  ...poDocument,
  ...purchaseOrders,
  ...qbo,
  ...recurring,
  ...requisitions,
  ...sourcing,
  ...suppliers,
} as const;

export type MessageKey = keyof typeof en;
