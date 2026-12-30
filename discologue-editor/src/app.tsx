import { createRouter } from "@solidjs/router";
import LandingPage from "./routes/home";
import EditorPage from "./routes/index";
import LoginPage from "./routes/login";
import SignUpPage from "./routes/signup";
import NewGamePage from "./routes/games-new";
import GameDetailPage from "./routes/game-detail";
import AcceptInvitePage from "./routes/invite-accept";
import NewTeamPage from "./routes/teams-new";
import TeamDetailPage from "./routes/team-detail";
import NewConversationPage from "./routes/conversations-new";
import "./app.css";
import { ClerkProvider, useAuth } from "clerk-solidjs";
import { configureClientErrors, createContext, createEffect, createSignal, onCleanup, useContext } from "solid-js";
import { configureServerErrors, isServer } from "@solidjs/web";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { env } from "./env";
import { alsoLogTo, report, reportUncaught } from "./errors/errors";
import { createPostHogLogger } from "./errors/posthog";

// What goes wrong while drawing, which an ErrorBoundary would otherwise keep to itself.
if (isServer) {
  configureServerErrors({ onError: report });
} else {
  if (env.VITE_POSTHOG_KEY && env.VITE_POSTHOG_HOST) {
    alsoLogTo(createPostHogLogger({ key: env.VITE_POSTHOG_KEY, host: env.VITE_POSTHOG_HOST }));
  }
  configureClientErrors({ onError: report });
  reportUncaught(window);
}

const AuthTokenContext = createContext<() => string | null | undefined>(() => undefined);
export function useAuthToken() {
  return useContext(AuthTokenContext);
}

const Router = createRouter({
  routes: [
    { path: "/", component: LandingPage },
    { path: "/editor", component: EditorPage },
    { path: "/login", component: LoginPage },
    { path: "/signup", component: SignUpPage },
    { path: "/games/new", component: NewGamePage },
    { path: "/games/:gameId", component: GameDetailPage },
    { path: "/invites/:token", component: AcceptInvitePage },
    { path: "/teams/new", component: NewTeamPage },
    { path: "/teams/:teamId", component: TeamDetailPage },
    { path: "/conversations/new", component: NewConversationPage },
  ],
});

export default function App() {
  return (
    <ErrorBoundary>
      <ClerkProvider publishableKey={env.VITE_CLERK_PUBLISHABLE_KEY}>
        <Router>{(props) => <AuthContext>{props.children}</AuthContext>}</Router>
      </ClerkProvider>
    </ErrorBoundary>
  );
}

function AuthContext(props: { children?: import("@solidjs/web").JSX.Element }) {
  const auth = useAuth();
  const [token, setToken] = createSignal<string | null | undefined>(undefined);
  let request = 0;
  const refreshToken = async (loaded: boolean, signedIn: boolean | undefined, sessionId: string | null | undefined) => {
    const currentRequest = ++request;
    if (!loaded) {
      setToken(undefined);
      return;
    }
    if (!signedIn) {
      setToken(null);
      return;
    }
    setToken(undefined);
    try {
      const nextToken = await auth.getToken();
      if (currentRequest === request) setToken(nextToken);
    } catch (error) {
      if (currentRequest === request) {
        report(error);
        setToken(null);
      }
    }
  };
  createEffect(
    () => [auth.isLoaded(), auth.isSignedIn(), auth.sessionId()] as const,
    ([loaded, signedIn, sessionId]) => { void refreshToken(loaded, signedIn, sessionId); },
  );
  onCleanup(() => { request++; });
  return <AuthTokenContext value={token}>{props.children}</AuthTokenContext>;
}
