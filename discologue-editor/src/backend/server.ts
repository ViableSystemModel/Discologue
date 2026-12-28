import { env } from "~/env";

/** Where a SpacetimeDB database lives. */
export type Server = { uri: string; database: string };

/** The one this editor is built for. */
export const server: Server = { uri: env.VITE_SPACETIME_URI, database: env.VITE_SPACETIME_DATABASE };
