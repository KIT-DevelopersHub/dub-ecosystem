// @dub/ui component showcase — standalone catalog SPA entry (dev-only).
//
// NOTE(contract): this directory adds NOTHING to the public export surface
// (src/index.tsx) or the frozen Props contract (src/types.ts). It only reads the
// existing components + @dub/tokens, so it is safe to add/remove without a
// CONTRACT_VERSION bump. Built with `VITE_DEMO=1 pnpm exec vite build`.
import React from "react";
import { createRoot } from "react-dom/client";
import { Showcase } from "./Showcase";
import "./showcase.css";

const el = document.getElementById("root");
if (!el) throw new Error("#root not found");
createRoot(el).render(
  <React.StrictMode>
    <Showcase />
  </React.StrictMode>,
);
