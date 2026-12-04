import { memberRoutes } from "./route.js";
import { memberServices } from "./service.js";

export const Member = {
  routes: memberRoutes,
  services: memberServices,
} as const;
