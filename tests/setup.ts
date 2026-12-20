// free signals: https://194-242-56-10.sslip.io/m/gh
import React from "react";

// Vitest setup: the app's required env var, mirroring the committed .env.
process.env.NEXT_PUBLIC_STELLAR_NETWORK =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet";

// Component tests render with react-dom/server; the classic JSX transform
// used outside Next expects React in scope.
(globalThis as { React?: typeof React }).React = React;
