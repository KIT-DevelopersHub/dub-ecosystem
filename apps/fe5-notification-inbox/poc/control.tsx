import { createRoot } from "react-dom/client";
import { cssText } from "@dub/tokens/css";
const s = document.createElement("style");
s.textContent = cssText;
document.head.appendChild(s);
createRoot(document.getElementById("root")!).render(<button>control</button>);
