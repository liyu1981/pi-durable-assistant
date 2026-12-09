import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { App } from "./App";

const rootRoute = createRootRoute();

/** The single workspace page; the open conversation is the ?c=<id> search param. */
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: App,
  validateSearch: (search: Record<string, unknown>) => {
    const raw = typeof search.c === "string" ? search.c.trim() : "";
    return { c: /^\d+$/.test(raw) ? Number(raw) : undefined };
  },
});

const routeTree = rootRoute.addChildren([indexRoute]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
