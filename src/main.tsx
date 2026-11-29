import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ContactPage from "./components/ContactPage";
import "./styles.css";

const { pathname } = window.location;

/**
 * The MEST Network app lives under /network (the server answers index.html
 * for any /network/* path). It is split into its own chunk so the landing
 * page's bundle is unchanged.
 */
const isNetwork = pathname === "/network" || pathname.startsWith("/network/");
const NetworkApp = lazy(() => import("./network/main"));
/** A public RSVP page (/rsvp/<slug>), its own small chunk with no network app. */
const isRsvp = /^\/rsvp\/[^/]+\/?$/.test(pathname);
const RsvpPage = lazy(() => import("./rsvp/RsvpPage"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isNetwork ? (
      <Suspense fallback={null}>
        <NetworkApp />
      </Suspense>
    ) : pathname === "/contact" || pathname === "/contact/" ? (
      <ContactPage />
    ) : isRsvp ? (
      <Suspense fallback={null}>
        <RsvpPage />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
