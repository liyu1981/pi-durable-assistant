import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { App } from "./App";

const rootRoute = createRootRoute();

/** Workspace without an open conversation; App redirects to the latest one. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: App,
});

/** The workspace page with a conversation open at /c/<id>. */
const conversationRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/c/$conversationId",
  component: App,
  parseParams: (params) => {
    const raw = params.conversationId ?? "";
    return { conversationId: /^\d+$/.test(raw) ? Number(raw) : null };
  },
  stringifyParams: (params) => ({ conversationId: String(params.conversationId) }),
});

const routeTree = rootRoute.addChildren([indexRoute, conversationRoute]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
