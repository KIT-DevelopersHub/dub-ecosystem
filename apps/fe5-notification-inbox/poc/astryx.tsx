import { createRoot } from "react-dom/client";
import { cssText } from "@dub/tokens/css";
import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "./astryx-dub-bridge.css";
import { Button } from "@astryxdesign/core/Button";

const s = document.createElement("style");
s.textContent = cssText;
document.head.appendChild(s);

createRoot(document.getElementById("root")!).render(
  <Button label="Astryx on Dub tokens" variant="primary" clickAction={() => {}} />,
);
