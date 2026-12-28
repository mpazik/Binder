import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { pages } from "./pages.tsx";
import { workbenchPages } from "./registry.ts";
import "./styles.css";

const current = workbenchPages.find(({ path }) => path === location.pathname);
if (!current && ["/", "/ui"].includes(location.pathname))
  location.replace(workbenchPages[0].path);

const Page = current && pages[current.path];

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <div className="min-h-svh md:grid md:grid-cols-[13rem_minmax(0,1fr)]">
      <nav
        aria-label="UI workbench"
        className="flex flex-wrap gap-1 border-line p-4 max-md:border-b md:flex-col md:flex-nowrap md:border-r"
      >
        {workbenchPages.map(({ title, path }) => (
          <a
            key={path}
            href={path}
            aria-current={path === current?.path ? "page" : undefined}
            className="rounded-md px-3 py-1.5 text-muted aria-[current]:bg-surface aria-[current]:text-ink"
          >
            {title}
          </a>
        ))}
      </nav>
      <main className="max-w-4xl px-5 py-6 md:px-8">
        <h1 className="pb-6 text-xl font-semibold">
          {current?.title ?? "Page not found"}
        </h1>
        {Page && <Page />}
      </main>
    </div>
  </StrictMode>,
);
