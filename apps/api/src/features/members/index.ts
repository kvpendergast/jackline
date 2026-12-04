import { featureRoutes, type AppSlice } from "../../lib/feature.js";
import { memberHandlers } from "./handler.js";
import { Member as MemberCore } from "./resource.js";

export const Member = {
  routes: MemberCore.routes,
  services: MemberCore.services,
  handlers: memberHandlers,
} as const;

const routeOrder = ["updateRole", "remove"] as const;

export const membersFeature: AppSlice = {
  name: "members",
  routes: featureRoutes(Member.routes, Member.handlers, routeOrder),
};
