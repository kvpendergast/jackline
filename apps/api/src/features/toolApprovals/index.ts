import { featureRoutes, type AppSlice } from "../../lib/feature.js";
import { toolApprovalHandlers } from "./handler.js";
import { toolApprovalRoutes } from "./route.js";

export { toolApprovalServices } from "./service.js";

export const toolApprovalsFeature: AppSlice = {
  name: "toolApprovals",
  routes: featureRoutes(toolApprovalRoutes, toolApprovalHandlers, [
    "list",
    "get",
    "decide",
  ] as const),
};
