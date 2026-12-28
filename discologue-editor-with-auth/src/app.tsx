import { MetaProvider } from "@solidjs/meta";
import { Router } from "@solidjs/router";
import { FileRoutes } from "@solidjs/start/router";
import { createMemo, createSignal, JSX, Suspense, createResource, Show } from "solid-js";

import { StyleRegistry, css } from "solid-styled";

import { SpacetimeDBProvider } from 'spacetimedb/solid';
import { DbConnection } from './spacetime_bindings';

import {
  ClerkLoaded,
  ClerkLoading,
  ClerkProvider,
  SignedIn,
  SignedOut,
  SignInButton,
  useAuth,
  useUser,
  UserButton,
  SignUpButton,
} from 'clerk-solidjs';

import { env } from './env'
import { useSpacetimeDBSignals } from "./helpers";

export default function App() {
  'use client'

  return (
    <Router
      root={(props) => (
        <ClerkProvider publishableKey={env.VITE_CLERK_PUBLISHABLE_KEY}>
          <MetaProvider>
            <StyleRegistry auto>
              <ClerkConsumer>
                <Suspense>
                  {props.children}
                </Suspense>
              </ClerkConsumer>
            </StyleRegistry>
          </MetaProvider>
        </ClerkProvider>
      )}
    >
      <FileRoutes />
    </Router>
  );
}

// TODO: refactor all this logic into dedicated hooks so that it's easier to read
function ClerkConsumer(props: {children?: JSX.Element}) {
  const { isLoaded, isSignedIn, getToken } = useAuth()
  const { user } = useUser()

  // Use createResource for proper async handling
  const [token] = createResource(
    () => {
      // Only fetch when clerk is loaded and user is signed in
      if (!isLoaded() || !isSignedIn()) return null
      return true // trigger the fetcher
    },
    async () => {
      try {
        const t = await getToken()
        return t ?? null
      } catch (err) {
        console.error('Failed to get Clerk token:', err)
        return null
      }
    }
  )

  const username = createMemo(() => user()?.username ?? 'unknown_user')
  const email = createMemo(() => user()?.primaryEmailAddress?.emailAddress ?? 'unknown_email')

  const connectionConfig = createMemo(() => {
    if (!isLoaded()) return null
    if (isSignedIn() && token.loading) return null

    return {
      uri: env.VITE_SPACETIMEDB_HOST,
      dbName: env.VITE_SPACETIMEDB_DB_NAME,
      token: token(), // null for anonymous, string for authenticated
      username: username(),
      email: email(),
    }
  })

  const dbConnectionBuilder = createMemo(() => {
    const config = connectionConfig()
    if (!config) return null

    return DbConnection.builder()
      .withUri(config.uri)
      .withDatabaseName(config.dbName)
      .withToken(config.token ?? undefined)
  })

  return (
    <Show when={dbConnectionBuilder()} fallback={<div>Connecting to SpacetimeDB...</div>}>
      {(builder) => (
        <SpacetimeDBProvider connectionBuilder={builder()}>
          <NavBar username={username()} isConnecting={token.loading} />
          {props.children}
        </SpacetimeDBProvider>
      )}
    </Show>
  )
}

interface NavBarProps {
  username: string;
  isConnecting: boolean;
}

function NavBar(props: NavBarProps) {
  const { isActive } = useSpacetimeDBSignals()

  return (
    <nav>
      <h1>Discologue</h1>
      <ClerkLoading>
        <p>Loading Clerk...</p>
      </ClerkLoading>
      <ClerkLoaded>
        <SignedIn>
          <p>
            Welcome, {props.username}
            {' '}
            <UserButton />
          </p>
        </SignedIn>
        <SignedOut>
          <SignInButton />
          <SignUpButton />
        </SignedOut>
      </ClerkLoaded>
      <p>
        Status:{' '}
        {props.isConnecting ? <strong style={{ color: 'orange' }}>Authenticating...</strong>
          : isActive() ? <strong style={{ color: 'green' }}>Connected</strong>
          : <strong style={{ color: 'red' }}>Disconnected</strong>
        }
      </p>
    </nav>
  )
}